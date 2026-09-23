#!/usr/bin/env tsx
/**
 * S63-6: OWNER同意済みローカルコーパスを、現行の製品Apple経路
 * (実AEC → 実Apple SpeechAnalyzer → 実Apple Translation)で回帰する。
 * 旧Whisper runnerのmanifest契約・AEC protocol・lane裁定・cadence検査は
 * `local-corpus-replay-lib.ts`をそのまま再利用し、認識器だけを製品の実体へ替える。
 *
 * 出力は件数・時間・SHA-256だけで、転写本文と訳文はメモリ内の判定にしか使わない。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { spawnSync, type ChildProcess } from 'node:child_process'
import { config } from '../src/main/config'
import { AppleSpeechStt, probeAppleSpeechReadiness } from '../src/main/pipeline/stt/appleSpeech'
import { AppleTranslator } from '../src/main/pipeline/translate/appleMt'
import type { SttSession } from '../src/main/pipeline/stt/SttProvider'
import { CrossLanePcmEvidence } from '../src/shared/crossLanePcm'
import type { Lang } from '../src/shared/types'
import {
  CorpusContractError,
  classifyFinals,
  evaluateScenario,
  fileForScenario,
  framingIsExact,
  loadAndValidateCorpus,
  playPair,
  runAecReplay,
  sha256File,
  transcriptDigest,
  translationDigest,
  type AcceptedFinal,
  type CorpusScenario,
  type ReplayFinal,
  type TranslationDigestRecord
} from './local-corpus-replay-lib'
import {
  decideAppleGate,
  evaluateAppleScenario,
  matchBaselineScenarios,
  missingApplePrerequisite,
  parseAppleBaseline,
  percentile,
  type AppleBaseline,
  type AppleGateReport,
  type AppleGateScenarioReport,
  type AppleHelperEvidence,
  type AppleScenarioBaseline,
  type AppleScenarioMetrics
} from './apple-corpus-replay-lib'

class ReplayRuntimeError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'ReplayRuntimeError'
  }
}

interface Cli {
  readonly workspaceRoot?: string
  readonly corpusRoot?: string
  readonly manifestPath?: string
  readonly aecBin?: string
  readonly appleSttBin?: string
  readonly translateBin?: string
  readonly evidenceOut?: string
  /** 初回だけ: 実測digestをbaseline候補として書き出す(合否判定はしない)。 */
  readonly recordBaseline: boolean
}

const optionNames = new Set([
  'workspace-root', 'corpus-root', 'manifest', 'aec-bin', 'apple-stt-bin', 'translate-bin',
  'evidence-out'
])

function parseCli(argv: readonly string[]): Cli {
  const values = new Map<string, string>()
  let recordBaseline = false
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index]
    if (raw === '--record-baseline') {
      recordBaseline = true
      continue
    }
    if (!raw.startsWith('--')) throw new ReplayRuntimeError('cli_argument')
    const equals = raw.indexOf('=')
    const key = raw.slice(2, equals === -1 ? undefined : equals)
    if (!optionNames.has(key) || values.has(key)) throw new ReplayRuntimeError('cli_argument')
    const value = equals === -1 ? argv[++index] : raw.slice(equals + 1)
    if (!value || value.startsWith('--')) throw new ReplayRuntimeError('cli_argument')
    values.set(key, value)
  }
  return {
    workspaceRoot: values.get('workspace-root'),
    corpusRoot: values.get('corpus-root'),
    manifestPath: values.get('manifest'),
    aecBin: values.get('aec-bin'),
    appleSttBin: values.get('apple-stt-bin'),
    translateBin: values.get('translate-bin'),
    evidenceOut: values.get('evidence-out'),
    recordBaseline
  }
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(0, ms)))

function emptyReport(reasonCode: string): AppleGateReport {
  return {
    schemaVersion: 2,
    status: 'RED',
    tier: 'owner-local',
    profile: 'owner-release',
    engine: 'apple-speechanalyzer-on-device',
    reasonCode,
    manifestSha256: null,
    apple: null,
    baselineRecordedAt: null,
    scenarios: [],
    contentFieldsEmitted: 0,
    externalTransmissions: 0
  }
}

function output(report: AppleGateReport, evidenceOut?: string): void {
  process.stdout.write(`${JSON.stringify(report)}\n`)
  if (evidenceOut) {
    mkdirSync(dirname(evidenceOut), { recursive: true })
    writeFileSync(evidenceOut, `${JSON.stringify(report, null, 2)}\n`)
  }
  if (report.status === 'RED') process.exitCode = 1
}

function productClassification(input: {
  finals: readonly ReplayFinal[]
  remotePcm: Buffer
  mePcm: Buffer
  myLanguage: Lang
  meetingLanguage: Lang
}): ReturnType<typeof classifyFinals> {
  return classifyFinals({
    ...input,
    sampleRate: 16_000,
    arbiter: config.listen.logArbiter,
    echo: {
      containmentThreshold: config.listen.logArbiter.containmentThreshold,
      alignmentToleranceMs: config.listen.crossLaneEcho.alignmentToleranceMs,
      maxAcousticChecks: config.listen.crossLaneEcho.maxAcousticChecks
    },
    correlation: correlationConfig()
  })
}

function correlationConfig(): Parameters<typeof classifyFinals>[0]['correlation'] {
  return {
    sampleRate: 16_000,
    threshold: config.listen.crossLaneEcho.pcmCorrelationThreshold,
    maxLagMs: config.listen.crossLaneEcho.maxCorrelationLagMs,
    lagStepMs: config.listen.crossLaneEcho.correlationLagStepMs,
    downsampleFactor: config.listen.crossLaneEcho.correlationDownsampleFactor,
    minEvidenceMs: config.listen.crossLaneEcho.minCorrelationEvidenceMs,
    maxEvidenceMs: config.listen.crossLaneEcho.maxCorrelationEvidenceMs
  }
}

/**
 * lane裁定を通過した後にも残る自分レーンの回り込みを独立に数える。
 * 本文一致を条件にせず、時間整合と音響相関(製品と同じ閾値)だけで判定するので、
 * 「相手の英語を自分レーンが日本語として書き起こした」型の漏れも捕まえる。
 */
function countMeLeakWindows(input: {
  readonly meAccepted: readonly AcceptedFinal[]
  readonly remoteAccepted: readonly AcceptedFinal[]
  readonly remotePcm: Buffer
  readonly mePcm: Buffer
}): number {
  if (input.meAccepted.length === 0 || input.remoteAccepted.length === 0) return 0
  const evidence = new CrossLanePcmEvidence(
    Math.max(input.remotePcm.byteLength, input.mePcm.byteLength) / 2 / 16_000 * 1_000 + 1,
    correlationConfig()
  )
  evidence.push('remote', 0, input.remotePcm)
  evidence.push('me', 0, input.mePcm)
  const tolerance = config.listen.crossLaneEcho.alignmentToleranceMs
  let leaks = 0
  for (const me of input.meAccepted) {
    const overlapping = input.remoteAccepted.filter((remote) =>
      me.startMs - tolerance < remote.endMs && remote.startMs - tolerance < me.endMs)
    if (overlapping.some((remote) => evidence.correlated(me, remote))) leaks++
  }
  return leaks
}

async function translateAccepted(
  accepted: readonly AcceptedFinal[],
  target: Lang,
  translator: AppleTranslator
): Promise<{ records: TranslationDigestRecord[]; maxLatencyMs: number; failures: number }> {
  const records: TranslationDigestRecord[] = []
  let maxLatencyMs = 0
  let failures = 0
  for (const event of accepted) {
    const source = event.normalizedLang
    if (!source) {
      failures++
      continue
    }
    if (source === target) continue
    const startedAt = performance.now()
    let translated = ''
    try {
      for await (const chunk of translator.translateStream({
        text: event.text,
        sourceLang: source,
        targetLang: target,
        mode: 'subtitle',
        context: ''
      })) translated += chunk
    } catch {
      failures++
      continue
    } finally {
      // 失敗・再試行も利用者を待たせた時間なので同じ上限で測る。
      maxLatencyMs = Math.max(maxLatencyMs, performance.now() - startedAt)
    }
    if (translated.trim().length === 0) {
      failures++
      continue
    }
    records.push({ track: event.track, id: event.id, target, text: translated })
  }
  return { records, maxLatencyMs, failures }
}

interface TrackObservation {
  readonly finals: ReplayFinal[]
  maxVolatileEndMs: number
  maxFinalEndMs: number
}

function observeSession(input: {
  readonly track: 'remote' | 'me'
  readonly observation: TrackObservation
  readonly startedAt: () => number
}): Parameters<AppleSpeechStt['start']>[0]['onEvent'] {
  return (event) => {
    const endMs = event.endMs ?? event.startMs
    if (!event.isFinal) {
      input.observation.maxVolatileEndMs = Math.max(input.observation.maxVolatileEndMs, endMs)
      return
    }
    // S62-5: 空の確定は速報の行の取り消し(Listenは行を消すだけ)で、書き起こしの確定文ではない
    if (!event.text.trim()) return
    input.observation.maxFinalEndMs = Math.max(input.observation.maxFinalEndMs, endMs)
    input.observation.finals.push({
      track: input.track,
      id: `${input.track}-${event.utteranceId}`,
      text: event.text,
      lang: event.lang,
      startMs: event.startMs,
      endMs,
      observedAtMs: performance.now() - input.startedAt()
    })
  }
}

async function runScenario(input: {
  readonly scenario: CorpusScenario
  readonly baseline: AppleScenarioBaseline
  readonly remotePcm: Buffer
  readonly capturedMicPcm: Buffer
  readonly micEntry: Parameters<typeof runAecReplay>[0]['micEntry']
  readonly aecBin: string
  readonly stt: AppleSpeechStt
  readonly remoteTranslator: AppleTranslator
  readonly meTranslator: AppleTranslator
  readonly ownedProcesses: Set<ChildProcess>
}): Promise<AppleScenarioMetrics> {
  const aec = runAecReplay({
    aecBin: input.aecBin,
    remotePcm: input.remotePcm,
    capturedMicPcm: input.capturedMicPcm,
    micEntry: input.micEntry,
    timeoutMs: input.scenario.expected.maxAecProcessingLatencyMs
  })
  const errors: string[] = []
  let playbackStartedAt = 0
  const startedAt = (): number => playbackStartedAt
  const remote: TrackObservation = { finals: [], maxVolatileEndMs: 0, maxFinalEndMs: 0 }
  const me: TrackObservation = { finals: [], maxVolatileEndMs: 0, maxFinalEndMs: 0 }
  const sessions: SttSession[] = []
  let playback: Awaited<ReturnType<typeof playPair>> | null = null
  try {
    const [remoteSession, meSession] = await Promise.all([
      input.stt.start({
        language: input.baseline.languages.remote,
        // S62-5: 製品のListenと同じく、各レーンは相手側の言語を並走認識する
        secondaryLanguage: input.baseline.languages.me,
        showSecondaryDrafts: true,
        sampleRate: 16_000,
        channel: 'remote',
        onEvent: observeSession({ track: 'remote', observation: remote, startedAt }),
        onError: () => errors.push('remote')
      }),
      input.stt.start({
        language: input.baseline.languages.me,
        secondaryLanguage: input.baseline.languages.remote,
        sampleRate: 16_000,
        channel: 'my',
        onEvent: observeSession({ track: 'me', observation: me, startedAt }),
        onError: () => errors.push('me')
      })
    ])
    sessions.push(remoteSession, meSession)
    playbackStartedAt = performance.now()
    playback = await playPair(
      input.scenario,
      remoteSession,
      meSession,
      input.remotePcm,
      aec.meSttPcm
    )
    await Promise.all([remoteSession.flush?.(), meSession.flush?.()])
    // Appleは自前endpointingなので、最後のfinalが出るまでの短い猶予を与える。
    await delay(2_000)
  } finally {
    await Promise.all(sessions.map((session) => session.close()))
  }
  if (errors.length > 0) throw new ReplayRuntimeError('apple_stt_session_error')
  if (!playback) throw new ReplayRuntimeError('apple_playback_missing')

  const finals = [...remote.finals, ...me.finals]
  const classified = productClassification({
    finals,
    remotePcm: input.remotePcm,
    mePcm: aec.meSttPcm,
    myLanguage: input.baseline.languages.me,
    meetingLanguage: input.baseline.languages.remote
  })
  const [remoteTranslations, meTranslations] = await Promise.all([
    translateAccepted(
      classified.remoteAccepted,
      input.baseline.languages.remoteTranslationTarget,
      input.remoteTranslator
    ),
    translateAccepted(
      classified.meAccepted,
      input.baseline.languages.meTranslationTarget,
      input.meTranslator
    )
  ])
  for (const translator of [input.remoteTranslator, input.meTranslator]) {
    const child = translator.ownedProcess()
    if (child) input.ownedProcesses.add(child)
  }
  const latencies = finals.map((event) => Math.max(0, event.observedAtMs - event.endMs))
  const remoteDurationMs = input.remotePcm.byteLength / 2 / 16_000 * 1_000
  const meDurationMs = input.capturedMicPcm.byteLength / 2 / 16_000 * 1_000
  return {
    scenarioId: input.scenario.id,
    remoteLocale: config.appleStt.locales[input.baseline.languages.remote],
    meLocale: config.appleStt.locales[input.baseline.languages.me],
    durationMs: playback.durationMs,
    remoteFrames: playback.remoteFrames,
    meFrames: playback.meFrames,
    remoteAccepted: classified.remoteAccepted.length,
    meAccepted: classified.meAccepted.length,
    meEchoDropped: classified.meEchoDropped,
    remoteTranslations: remoteTranslations.records.length,
    meTranslations: meTranslations.records.length,
    maxSttFinalLatencyMs: latencies.reduce((maximum, value) => Math.max(maximum, value), 0),
    sttFinalLatencyP50Ms: percentile(latencies, 0.5),
    sttFinalLatencyP95Ms: percentile(latencies, 0.95),
    maxTranslationRequestLatencyMs: Math.max(
      remoteTranslations.maxLatencyMs,
      meTranslations.maxLatencyMs
    ),
    remoteFinalizationLagMs: Math.max(0, remote.maxVolatileEndMs - remote.maxFinalEndMs),
    meFinalizationLagMs: Math.max(0, me.maxVolatileEndMs - me.maxFinalEndMs),
    meLeakWindows: countMeLeakWindows({
      meAccepted: classified.meAccepted,
      remoteAccepted: classified.remoteAccepted,
      remotePcm: input.remotePcm,
      mePcm: aec.meSttPcm
    }),
    aecInputFrames: aec.inputFrames,
    aecOutputFrames: aec.outputFrames,
    aecDroppedFrames: aec.droppedFrames,
    aecProcessingLatencyMs: aec.processingLatencyMs,
    legacySaturatedSamples: aec.legacySaturatedSamples,
    maxCadenceDriftMs: playback.maxCadenceDriftMs,
    clockSkewMs: Math.max(playback.maxClockSkewMs, Math.abs(remoteDurationMs - meDurationMs)),
    droppedFrames: playback.droppedFrames + aec.droppedFrames,
    processLeaks: 0,
    translationFailures: remoteTranslations.failures + meTranslations.failures,
    reframe20Exact:
      framingIsExact(input.remotePcm, 16_000, 20) &&
      framingIsExact(input.capturedMicPcm, 16_000, 20) &&
      framingIsExact(aec.meSttPcm, 16_000, 20),
    reframe50Exact:
      framingIsExact(input.remotePcm, 16_000, 50) &&
      framingIsExact(input.capturedMicPcm, 16_000, 50) &&
      framingIsExact(aec.meSttPcm, 16_000, 50),
    digests: {
      remoteTranscriptSha256: transcriptDigest(classified.remoteAccepted),
      meTranscriptSha256: transcriptDigest(classified.meAccepted),
      remoteTranslationSha256: translationDigest(remoteTranslations.records),
      meTranslationSha256: translationDigest(meTranslations.records),
      aecInputSha256: aec.aecInputSha256,
      meSttInputSha256: aec.meSttInputSha256
    }
  }
}

/**
 * S63-4: 自分が起動した直下の子だけを数える。STT helperは`AppleSpeechStt`が
 * 所有してhandleを外へ出さないので、ppidが自分であるprocessに限って残留を計数する。
 * 裸のPIDへkillは送らない(PID再利用で無関係なprocessを止めないため)。
 */
function countOwnChildHelperLeaks(): number {
  const listed = spawnSync('/bin/ps', ['-axo', 'ppid=,comm='], { encoding: 'utf8' })
  if (listed.status !== 0 || typeof listed.stdout !== 'string') return 0
  return listed.stdout.split('\n').filter((line) => {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line)
    return match !== null &&
      Number(match[1]) === process.pid &&
      /stt-apple$|translate-apple$|audio-aec$/u.test(match[2].trim())
  }).length
}

const processAlive = (child: ChildProcess): boolean =>
  child.exitCode === null && child.signalCode === null

async function cleanupOwnedProcesses(children: ReadonlySet<ChildProcess>): Promise<number> {
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline && [...children].some(processAlive)) await delay(50)
  const leaked = [...children].filter(processAlive)
  // ChildProcessはwaitpid済みの同一子にbindされる。裸のPIDを再解決しない。
  for (const child of leaked) child.kill('SIGKILL')
  return leaked.length
}

async function appleEvidence(cli: Cli, locales: readonly string[]): Promise<AppleHelperEvidence> {
  const assets: Record<string, string> = {}
  for (const language of locales) {
    const locale = config.appleStt.locales[language as keyof typeof config.appleStt.locales]
    if (!locale) throw new ReplayRuntimeError('apple_locale_unmapped')
    assets[locale] = await probeAppleSpeechReadiness(
      { ...config.appleStt, helperBin: resolve(cli.appleSttBin!), isPackaged: true },
      language,
      { force: true }
    )
  }
  return {
    sttHelperSha256: sha256File(resolve(cli.appleSttBin!)),
    translateHelperSha256: sha256File(resolve(cli.translateBin!)),
    aecHelperSha256: sha256File(resolve(cli.aecBin!)),
    assets
  }
}

async function run(cli: Cli): Promise<AppleGateReport> {
  const loaded = loadAndValidateCorpus(
    resolve(cli.workspaceRoot!),
    resolve(cli.corpusRoot!),
    resolve(cli.manifestPath!)
  )
  if (loaded.manifest.appleBaseline === undefined && !cli.recordBaseline) {
    return { ...emptyReport('apple_baseline_missing'), manifestSha256: loaded.manifestSha256 }
  }
  const baseline: AppleBaseline | null = loaded.manifest.appleBaseline === undefined
    ? null
    : parseAppleBaseline(loaded.manifest.appleBaseline)
  if (baseline) {
    const missing = matchBaselineScenarios(
      loaded.manifest.scenarios.map((scenario) => scenario.id),
      baseline
    )
    if (missing) return { ...emptyReport(missing), manifestSha256: loaded.manifestSha256 }
  }
  // baseline未記録の初回だけ、製品の既定でscenarioを走らせて実測を採る。
  const scenarioBaseline = (scenario: CorpusScenario): AppleScenarioBaseline =>
    baseline?.scenarios.find((entry) => entry.id === scenario.id) ?? {
      id: scenario.id,
      languages: {
        remote: (process.env.JIDO_APPLE_CORPUS_REMOTE_LANG ?? 'en') as Lang,
        me: scenario.languages.me,
        remoteTranslationTarget: scenario.languages.remoteTranslationTarget,
        meTranslationTarget: scenario.languages.meTranslationTarget
      },
      expected: {
        core: scenario.expected,
        recognizerDigestPolicy: 'record-only',
        maxRemoteAccepted: Number.POSITIVE_INFINITY,
        maxMeAccepted: Number.POSITIVE_INFINITY,
        maxRemoteFinalizationLagMs: Number.POSITIVE_INFINITY,
        maxMeFinalizationLagMs: Number.POSITIVE_INFINITY,
        maxMeLeakWindows: Number.POSITIVE_INFINITY
      }
    }

  const languages = new Set<string>()
  for (const scenario of loaded.manifest.scenarios) {
    const entry = scenarioBaseline(scenario)
    languages.add(entry.languages.remote)
    languages.add(entry.languages.me)
  }
  const apple = await appleEvidence(cli, [...languages])
  if (Object.values(apple.assets).some((readiness) => readiness !== 'installed')) {
    return {
      ...emptyReport('apple_asset_not_installed'),
      manifestSha256: loaded.manifestSha256,
      apple
    }
  }

  const remoteTranslator = new AppleTranslator({
    ...config.appleMt,
    helperSrc: resolve('scripts/translate-apple.swift'),
    helperBin: resolve(cli.translateBin!),
    lane: 'apple-corpus-remote',
    isPackaged: true
  })
  const meTranslator = new AppleTranslator({
    ...config.appleMt,
    helperSrc: resolve('scripts/translate-apple.swift'),
    helperBin: resolve(cli.translateBin!),
    lane: 'apple-corpus-me',
    isPackaged: true
  })
  const stt = new AppleSpeechStt({
    ...config.appleStt,
    helperBin: resolve(cli.appleSttBin!),
    isPackaged: true
  })
  const originalFetch = globalThis.fetch
  // このrunnerはどの外部へも出ない。誤って足された経路を実行時に落とす。
  globalThis.fetch = (() => {
    throw new ReplayRuntimeError('external_network_forbidden')
  }) as typeof fetch
  const ownedProcesses = new Set<ChildProcess>()
  const measured: AppleScenarioMetrics[] = []
  let processLeaks = 0
  try {
    for (const scenario of loaded.manifest.scenarios) {
      const remote = fileForScenario(scenario, loaded.audio, 'remote')
      const me = fileForScenario(scenario, loaded.audio, 'me')
      measured.push(await runScenario({
        scenario,
        baseline: scenarioBaseline(scenario),
        remotePcm: remote.pcm,
        capturedMicPcm: me.pcm,
        micEntry: me.entry,
        aecBin: resolve(cli.aecBin!),
        stt,
        remoteTranslator,
        meTranslator,
        ownedProcesses
      }))
    }
  } finally {
    globalThis.fetch = originalFetch
    for (const translator of [remoteTranslator, meTranslator]) {
      const child = translator.ownedProcess()
      if (child) ownedProcesses.add(child)
    }
    remoteTranslator.dispose()
    meTranslator.dispose()
    processLeaks = await cleanupOwnedProcesses(ownedProcesses) + countOwnChildHelperLeaks()
  }

  const scenarios = measured.map((metrics): AppleGateScenarioReport => {
    const withCleanup = { ...metrics, processLeaks }
    const expectation = baseline?.scenarios.find((entry) => entry.id === metrics.scenarioId)
    const failures = expectation
      ? evaluateAppleScenario(withCleanup, expectation.expected, evaluateScenario)
      : ['apple_baseline_not_recorded']
    return {
      scenarioId: metrics.scenarioId,
      status: failures.length === 0 ? 'PASS' : 'RED',
      failures,
      metrics: withCleanup
    }
  })
  const decision = decideAppleGate({ reasonCode: null, scenarios })
  return {
    schemaVersion: 2,
    status: decision.status,
    tier: 'owner-local',
    profile: 'owner-release',
    engine: 'apple-speechanalyzer-on-device',
    reasonCode: decision.reasonCode,
    manifestSha256: loaded.manifestSha256,
    apple,
    baselineRecordedAt: baseline?.recordedAt ?? null,
    scenarios,
    contentFieldsEmitted: 0,
    externalTransmissions: 0
  }
}

async function main(): Promise<void> {
  let cli: Cli
  try {
    cli = parseCli(process.argv.slice(2))
  } catch (error) {
    output(emptyReport(error instanceof ReplayRuntimeError ? error.code : 'cli_error'))
    return
  }
  const missing = missingApplePrerequisite({
    workspaceRoot: cli.workspaceRoot,
    corpusRoot: cli.corpusRoot,
    manifestPath: cli.manifestPath,
    aecBin: cli.aecBin,
    appleSttBin: cli.appleSttBin,
    translateBin: cli.translateBin
  })
  if (missing) {
    output(emptyReport(missing), cli.evidenceOut)
    return
  }
  try {
    output(await run(cli), cli.evidenceOut)
  } catch (error) {
    const reasonCode = error instanceof CorpusContractError || error instanceof ReplayRuntimeError
      ? error.code
      : 'unclassified_runtime_error'
    output(emptyReport(reasonCode), cli.evidenceOut)
  }
}

void main().finally(() => {
  // helperのstdio handleが残っても、証跡出力後にprocessを閉じる。
  setTimeout(() => process.exit(process.exitCode ?? 0), 500).unref()
})
