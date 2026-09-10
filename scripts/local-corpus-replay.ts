#!/usr/bin/env tsx
import { createServer } from 'node:net'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import type { ChildProcess } from 'node:child_process'
import { config } from '../src/main/config'
import { LocalWhisperStt } from '../src/main/pipeline/stt/localWhisper'
import {
  managedServerProcess,
  managedServerPid,
  stopAllServers,
  type WhisperPoolConfig
} from '../src/main/pipeline/stt/serverPool'
import { AppleTranslator, type AppleMtAttemptTiming } from '../src/main/pipeline/translate/appleMt'
import type { Lang } from '../src/shared/types'
import type { SttSession } from '../src/main/pipeline/stt/SttProvider'
import {
  CorpusContractError,
  classifyFinals,
  evaluateScenario,
  existingRegularExecutable,
  existingRegularFile,
  fileForScenario,
  framePcmExact,
  framingIsExact,
  loadAndValidateCorpus,
  runAecReplay,
  sha256,
  transcriptDigest,
  translationDigest,
  type AcceptedFinal,
  type CorpusFileEntry,
  type CorpusScenario,
  type ReplayFinal,
  type ReplayProfile,
  type ReplayStatus,
  type ScenarioMetrics,
  type TranslationDigestRecord
} from './local-corpus-replay-lib'

interface Cli {
  profile: ReplayProfile
  workspaceRoot?: string
  corpusRoot?: string
  manifestPath?: string
  aecBin?: string
  whisperBin?: string
  whisperModel?: string
  translateBin?: string
  scenarioId?: string
}

interface ScenarioReport {
  readonly scenarioId: string
  readonly status: 'PASS' | 'RED'
  readonly failures: readonly string[]
  readonly metrics: ScenarioMetrics
}

interface ReplayReport {
  readonly schemaVersion: 1
  readonly status: ReplayStatus
  readonly tier: 'public-synthetic' | 'owner-local'
  readonly profile: ReplayProfile
  readonly reasonCode: string | null
  readonly manifestSha256: string | null
  readonly scenarios: readonly ScenarioReport[]
  readonly contentFieldsEmitted: 0
  readonly externalTransmissions: 0
}

class ReplayRuntimeError extends Error {
  constructor(readonly code: string) {
    super(code)
    this.name = 'ReplayRuntimeError'
  }
}

const optionNames = new Set([
  'profile', 'workspace-root', 'corpus-root', 'manifest', 'whisper-bin', 'whisper-model',
  'translate-bin', 'aec-bin', 'scenario'
])

function parseCli(argv: readonly string[]): Cli {
  const values = new Map<string, string>()
  for (let index = 0; index < argv.length; index++) {
    const raw = argv[index]
    if (!raw.startsWith('--')) throw new ReplayRuntimeError('cli_argument')
    const equals = raw.indexOf('=')
    const key = raw.slice(2, equals === -1 ? undefined : equals)
    if (!optionNames.has(key) || values.has(key)) throw new ReplayRuntimeError('cli_argument')
    const value = equals === -1 ? argv[++index] : raw.slice(equals + 1)
    if (!value || value.startsWith('--')) throw new ReplayRuntimeError('cli_argument')
    values.set(key, value)
  }
  const profile = values.get('profile')
  if (profile !== 'synthetic' && profile !== 'local-probe' && profile !== 'owner-release') {
    throw new ReplayRuntimeError('cli_profile')
  }
  if (profile === 'owner-release' && values.has('scenario')) {
    throw new ReplayRuntimeError('owner_release_partial_run_forbidden')
  }
  return {
    profile,
    workspaceRoot: values.get('workspace-root'),
    corpusRoot: values.get('corpus-root'),
    manifestPath: values.get('manifest'),
    aecBin: values.get('aec-bin'),
    whisperBin: values.get('whisper-bin'),
    whisperModel: values.get('whisper-model'),
    translateBin: values.get('translate-bin'),
    scenarioId: values.get('scenario')
  }
}

function output(report: ReplayReport): void {
  process.stdout.write(`${JSON.stringify(report)}\n`)
  if (report.status === 'RED') process.exitCode = 1
}

const delay = (ms: number): Promise<void> =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, Math.max(0, ms)))

async function freeLoopbackPort(): Promise<number> {
  return new Promise<number>((resolvePort, reject) => {
    const server = createServer()
    server.unref()
    server.once('error', () => reject(new ReplayRuntimeError('private_port_allocation')))
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new ReplayRuntimeError('private_port_allocation'))
        return
      }
      const port = address.port
      server.close((error) => error
        ? reject(new ReplayRuntimeError('private_port_allocation'))
        : resolvePort(port))
    })
  })
}

function sine(sampleRate: number, durationMs: number, frequency: number, gain = 4_000): Buffer {
  const samples = new Int16Array((sampleRate * durationMs) / 1_000)
  for (let index = 0; index < samples.length; index++) {
    samples[index] = Math.round(Math.sin((2 * Math.PI * frequency * index) / sampleRate) * gain)
  }
  return Buffer.from(samples.buffer)
}

function productClassification(input: {
  finals: readonly ReplayFinal[]
  remotePcm: Buffer
  mePcm: Buffer
  myLanguage: Lang
}): ReturnType<typeof classifyFinals> {
  return classifyFinals({
    ...input,
    sampleRate: 16_000,
    meetingLanguage: 'auto',
    arbiter: config.listen.logArbiter,
    echo: {
      containmentThreshold: config.listen.logArbiter.containmentThreshold,
      alignmentToleranceMs: config.listen.crossLaneEcho.alignmentToleranceMs,
      maxAcousticChecks: config.listen.crossLaneEcho.maxAcousticChecks
    },
    correlation: {
      sampleRate: 16_000,
      threshold: config.listen.crossLaneEcho.pcmCorrelationThreshold,
      maxLagMs: config.listen.crossLaneEcho.maxCorrelationLagMs,
      lagStepMs: config.listen.crossLaneEcho.correlationLagStepMs,
      downsampleFactor: config.listen.crossLaneEcho.correlationDownsampleFactor,
      minEvidenceMs: config.listen.crossLaneEcho.minCorrelationEvidenceMs,
      maxEvidenceMs: config.listen.crossLaneEcho.maxCorrelationEvidenceMs
    }
  })
}

function syntheticMetrics(): readonly ScenarioReport[] {
  const remote = sine(16_000, 2_000, 440)
  const meIndependent = sine(16_000, 1_000, 660)
  const me = Buffer.concat([remote.subarray(0, remote.byteLength / 2), meIndependent])
  const silentFinals: ReplayFinal[] = [
    { track: 'remote', id: 'remote-u0', text: 'synthetic alpha', lang: 'en', startMs: 0, endMs: 1_000, observedAtMs: 1_050 },
    { track: 'me', id: 'me-u0', text: 'synthetic alpha', lang: 'en', startMs: 0, endMs: 1_000, observedAtMs: 1_100 }
  ]
  const doubleFinals: ReplayFinal[] = [
    ...silentFinals,
    { track: 'me', id: 'me-u1', text: '合成 ベータ', lang: 'ja', startMs: 1_000, endMs: 2_000, observedAtMs: 2_080 }
  ]
  const cases = [
    { id: 'synthetic-silent-near-end', finals: silentFinals, expectedMe: 0, expectedMeTranslations: 0 },
    { id: 'synthetic-double-talk', finals: doubleFinals, expectedMe: 1, expectedMeTranslations: 1 }
  ]
  return cases.map((entry): ScenarioReport => {
    const classified = productClassification({
      finals: entry.finals,
      remotePcm: remote,
      mePcm: me,
      myLanguage: 'ja'
    })
    const remoteTranslations: TranslationDigestRecord[] = classified.remoteAccepted.map((event) => ({
      track: 'remote', id: event.id, target: 'ja', text: 'synthetic remote translation'
    }))
    const meTranslations: TranslationDigestRecord[] = classified.meAccepted.map((event) => ({
      track: 'me', id: event.id, target: 'en', text: 'synthetic me translation'
    }))
    const metrics: ScenarioMetrics = {
      scenarioId: entry.id,
      durationMs: 2_000,
      remoteFrames: framePcmExact(remote, 16_000, 50).length,
      meFrames: framePcmExact(me, 16_000, 50).length,
      remoteAccepted: classified.remoteAccepted.length,
      meAccepted: classified.meAccepted.length,
      meEchoDropped: classified.meEchoDropped,
      remoteTranslations: remoteTranslations.length,
      meTranslations: meTranslations.length,
      maxSttFinalLatencyMs: 100,
      maxTranslationRequestLatencyMs: 1,
      aecInputFrames: framePcmExact(remote, 16_000, 50).length,
      aecOutputFrames: framePcmExact(remote, 16_000, 50).length,
      aecDroppedFrames: 0,
      aecProcessingLatencyMs: 0,
      legacySaturatedSamples: 0,
      meVadAbsMinRms: config.localWhisper.vad.absMinRms,
      maxCadenceDriftMs: 0,
      clockSkewMs: 0,
      droppedFrames: 0,
      processLeaks: 0,
      translationFailures: 0,
      reframe20Exact: framingIsExact(remote, 16_000, 20) && framingIsExact(me, 16_000, 20),
      reframe50Exact: framingIsExact(remote, 16_000, 50) && framingIsExact(me, 16_000, 50),
      digests: {
        remoteTranscriptSha256: transcriptDigest(classified.remoteAccepted),
        meTranscriptSha256: transcriptDigest(classified.meAccepted),
        remoteTranslationSha256: translationDigest(remoteTranslations),
        meTranslationSha256: translationDigest(meTranslations),
        aecInputSha256: sha256(Buffer.concat([remote, me])),
        meSttInputSha256: sha256(me)
      }
    }
    const failures = [
      ...(metrics.remoteAccepted !== 1 ? ['remote_accepted'] : []),
      ...(metrics.meAccepted !== entry.expectedMe ? ['me_accepted'] : []),
      ...(metrics.meEchoDropped !== 1 ? ['me_echo_dropped'] : []),
      ...(metrics.remoteTranslations !== 1 ? ['remote_translations'] : []),
      ...(metrics.meTranslations !== entry.expectedMeTranslations ? ['me_translations'] : []),
      ...(!metrics.reframe20Exact ? ['reframe_20'] : []),
      ...(!metrics.reframe50Exact ? ['reframe_50'] : [])
    ]
    return { scenarioId: entry.id, status: failures.length === 0 ? 'PASS' : 'RED', failures, metrics }
  })
}

async function playPair(
  scenario: CorpusScenario,
  remoteSession: SttSession,
  meSession: SttSession,
  remotePcm: Buffer,
  mePcm: Buffer
): Promise<{
  remoteFrames: number
  meFrames: number
  maxCadenceDriftMs: number
  maxClockSkewMs: number
  durationMs: number
  droppedFrames: number
}> {
  const remoteFrames = framePcmExact(remotePcm, 16_000, scenario.frameCadenceMs.remote)
  const meFrames = framePcmExact(mePcm, 16_000, scenario.frameCadenceMs.me)
  const remoteDurationMs = remotePcm.byteLength / 2 / 16_000 * 1_000
  const meDurationMs = mePcm.byteLength / 2 / 16_000 * 1_000
  const durationMs = Math.max(remoteDurationMs, meDurationMs)
  let remoteIndex = 0
  let meIndex = 0
  let nextRemoteMs = 0
  let nextMeMs = 0
  let previousRemoteAt: number | null = null
  let previousMeAt: number | null = null
  let maxCadenceDriftMs = 0
  let maxClockSkewMs = 0
  const startedAt = performance.now()

  while (remoteIndex < remoteFrames.length || meIndex < meFrames.length) {
    const nextAt = Math.min(
      remoteIndex < remoteFrames.length ? nextRemoteMs : Number.POSITIVE_INFINITY,
      meIndex < meFrames.length ? nextMeMs : Number.POSITIVE_INFINITY
    )
    await delay(startedAt + nextAt - performance.now())
    let remoteSentAt: number | null = null
    let meSentAt: number | null = null
    if (remoteIndex < remoteFrames.length && nextRemoteMs === nextAt) {
      const actualAt = performance.now() - startedAt
      if (previousRemoteAt !== null) {
        maxCadenceDriftMs = Math.max(
          maxCadenceDriftMs,
          Math.abs(actualAt - previousRemoteAt - scenario.frameCadenceMs.remote)
        )
      }
      remoteSession.sendAudio(remoteFrames[remoteIndex++])
      remoteSentAt = performance.now() - startedAt
      previousRemoteAt = actualAt
      nextRemoteMs += scenario.frameCadenceMs.remote
    }
    if (meIndex < meFrames.length && nextMeMs === nextAt) {
      const actualAt = performance.now() - startedAt
      if (previousMeAt !== null) {
        maxCadenceDriftMs = Math.max(
          maxCadenceDriftMs,
          Math.abs(actualAt - previousMeAt - scenario.frameCadenceMs.me)
        )
      }
      meSession.sendAudio(meFrames[meIndex++])
      meSentAt = performance.now() - startedAt
      previousMeAt = actualAt
      nextMeMs += scenario.frameCadenceMs.me
    }
    if (remoteSentAt !== null && meSentAt !== null) {
      maxClockSkewMs = Math.max(maxClockSkewMs, Math.abs(remoteSentAt - meSentAt))
    }
  }
  await delay(startedAt + durationMs - performance.now())
  return {
    remoteFrames: remoteFrames.length,
    meFrames: meFrames.length,
    maxCadenceDriftMs,
    maxClockSkewMs,
    durationMs,
    droppedFrames:
      (Buffer.concat(remoteFrames).equals(remotePcm) ? 0 : 1) +
      (Buffer.concat(meFrames).equals(mePcm) ? 0 : 1)
  }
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
      // Failed and retried requests also made the user wait.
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

async function runActualScenario(input: {
  scenario: CorpusScenario
  remotePcm: Buffer
  capturedMicPcm: Buffer
  micEntry: CorpusFileEntry
  aecBin: string
  meVadAbsMinRms: number
  sttConfig: WhisperPoolConfig & typeof config.localWhisper
  remoteTranslator: AppleTranslator
  meTranslator: AppleTranslator
  ownedProcesses: Set<ChildProcess>
}): Promise<ScenarioMetrics> {
  const aec = runAecReplay({
    aecBin: input.aecBin,
    remotePcm: input.remotePcm,
    capturedMicPcm: input.capturedMicPcm,
    micEntry: input.micEntry,
    timeoutMs: input.scenario.expected.maxAecProcessingLatencyMs
  })
  const finals: ReplayFinal[] = []
  const errors: string[] = []
  let playbackStartedAt = 0
  const remoteProvider = new LocalWhisperStt(input.sttConfig)
  const meProvider = new LocalWhisperStt({
    ...input.sttConfig,
    vad: { ...input.sttConfig.vad, absMinRms: input.meVadAbsMinRms }
  })
  const [remoteSession, meSession] = await Promise.all([
    remoteProvider.start({
      language: input.scenario.languages.remote,
      sampleRate: 16_000,
      channel: 'remote',
      onEvent: (event) => {
        if (!event.isFinal) return
        finals.push({
          track: 'remote',
          id: `remote-${event.utteranceId}`,
          text: event.text,
          lang: event.lang,
          startMs: event.startMs,
          endMs: event.endMs ?? event.startMs,
          observedAtMs: performance.now() - playbackStartedAt
        })
      },
      onError: () => errors.push('remote')
    }),
    meProvider.start({
      language: input.scenario.languages.me,
      sampleRate: 16_000,
      channel: 'my',
      onEvent: (event) => {
        if (!event.isFinal) return
        finals.push({
          track: 'me',
          id: `me-${event.utteranceId}`,
          text: event.text,
          lang: event.lang,
          startMs: event.startMs,
          endMs: event.endMs ?? event.startMs,
          observedAtMs: performance.now() - playbackStartedAt
        })
      },
      onError: () => errors.push('me')
    })
  ])
  for (const channel of ['remote', 'my'] as const) {
    const child = managedServerProcess(input.sttConfig, channel)
    if (child) input.ownedProcesses.add(child)
    const pid = managedServerPid(input.sttConfig, channel)
    if (!child && pid) throw new ReplayRuntimeError('owned_process_identity_missing')
  }
  playbackStartedAt = performance.now()
  const playback = await playPair(
    input.scenario,
    remoteSession,
    meSession,
    input.remotePcm,
    aec.meSttPcm
  )
  await Promise.all([remoteSession.flush?.(), meSession.flush?.()])
  await Promise.all([remoteSession.close(), meSession.close()])
  if (errors.length > 0) throw new ReplayRuntimeError('stt_session_error')

  const classified = productClassification({
    finals,
    remotePcm: input.remotePcm,
    mePcm: aec.meSttPcm,
    myLanguage: input.scenario.languages.me
  })
  const [remoteTranslations, meTranslations] = await Promise.all([
    translateAccepted(
      classified.remoteAccepted,
      input.scenario.languages.remoteTranslationTarget,
      input.remoteTranslator
    ),
    translateAccepted(
      classified.meAccepted,
      input.scenario.languages.meTranslationTarget,
      input.meTranslator
    )
  ])
  for (const translator of [input.remoteTranslator, input.meTranslator]) {
    const child = translator.ownedProcess()
    if (child) input.ownedProcesses.add(child)
  }
  const allTranslations = [...remoteTranslations.records, ...meTranslations.records]
  const maximumSttLatency = finals.reduce(
    (maximum, event) => Math.max(maximum, event.observedAtMs - event.endMs),
    0
  )
  const remoteDurationMs = input.remotePcm.byteLength / 2 / 16_000 * 1_000
  const meDurationMs = input.capturedMicPcm.byteLength / 2 / 16_000 * 1_000
  return {
    scenarioId: input.scenario.id,
    durationMs: playback.durationMs,
    remoteFrames: playback.remoteFrames,
    meFrames: playback.meFrames,
    remoteAccepted: classified.remoteAccepted.length,
    meAccepted: classified.meAccepted.length,
    meEchoDropped: classified.meEchoDropped,
    remoteTranslations: remoteTranslations.records.length,
    meTranslations: meTranslations.records.length,
    maxSttFinalLatencyMs: Math.max(0, maximumSttLatency),
    maxTranslationRequestLatencyMs: Math.max(
      remoteTranslations.maxLatencyMs,
      meTranslations.maxLatencyMs
    ),
    aecInputFrames: aec.inputFrames,
    aecOutputFrames: aec.outputFrames,
    aecDroppedFrames: aec.droppedFrames,
    aecProcessingLatencyMs: aec.processingLatencyMs,
    legacySaturatedSamples: aec.legacySaturatedSamples,
    meVadAbsMinRms: input.meVadAbsMinRms,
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
      remoteTranslationSha256: translationDigest(
        allTranslations.filter((record) => record.track === 'remote')
      ),
      meTranslationSha256: translationDigest(
        allTranslations.filter((record) => record.track === 'me')
      ),
      aecInputSha256: aec.aecInputSha256,
      meSttInputSha256: aec.meSttInputSha256
    }
  }
}

const processAlive = (child: ChildProcess): boolean =>
  child.exitCode === null && child.signalCode === null

async function cleanupOwnedProcesses(children: ReadonlySet<ChildProcess>): Promise<number> {
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline && [...children].some(processAlive)) await delay(50)
  const leaked = [...children].filter(processAlive)
  for (const child of leaked) {
    // ChildProcessはwaitpid済みの同一子にbindされる。裸のPIDを再解決しない。
    child.kill('SIGKILL')
  }
  return leaked.length
}

function missingCode(cli: Cli): string | null {
  if (!cli.workspaceRoot) return 'missing_workspace_root'
  if (!cli.corpusRoot || !existsSync(cli.corpusRoot)) return 'missing_local_corpus'
  if (!cli.manifestPath || !existingRegularFile(cli.manifestPath)) return 'missing_corpus_manifest'
  if (!cli.aecBin || !existingRegularExecutable(cli.aecBin)) return 'missing_aec_binary'
  if (!cli.whisperBin || !existingRegularExecutable(cli.whisperBin)) return 'missing_whisper_binary'
  if (!cli.whisperModel || !existingRegularFile(cli.whisperModel)) return 'missing_whisper_model'
  if (!cli.translateBin || !existingRegularExecutable(cli.translateBin)) {
    return 'missing_translation_helper'
  }
  return null
}

async function runLocal(cli: Cli): Promise<ReplayReport> {
  const missing = missingCode(cli)
  if (missing) {
    return {
      schemaVersion: 1,
      status: cli.profile === 'local-probe' ? 'SKIP' : 'RED',
      tier: 'owner-local',
      profile: cli.profile,
      reasonCode: missing,
      manifestSha256: null,
      scenarios: [],
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    }
  }
  const loaded = loadAndValidateCorpus(
    resolve(cli.workspaceRoot!),
    resolve(cli.corpusRoot!),
    resolve(cli.manifestPath!)
  )
  const productAec = (config.listen as typeof config.listen & {
    acousticEcho?: { meVadAbsMinRms?: number }
  }).acousticEcho
  if (
    productAec?.meVadAbsMinRms !== undefined &&
    productAec.meVadAbsMinRms !== loaded.manifest.pipeline.meVadAbsMinRms
  ) throw new ReplayRuntimeError('product_me_vad_manifest_mismatch')
  const scenarios = cli.scenarioId
    ? loaded.manifest.scenarios.filter((scenario) => scenario.id === cli.scenarioId)
    : [...loaded.manifest.scenarios]
  if (scenarios.length === 0) throw new ReplayRuntimeError('scenario_not_found')

  const [remotePort, myPort] = await Promise.all([freeLoopbackPort(), freeLoopbackPort()])
  if (remotePort === myPort) throw new ReplayRuntimeError('private_port_collision')
  const sttConfig = {
    ...config.localWhisper,
    serverBin: resolve(cli.whisperBin!),
    modelPath: resolve(cli.whisperModel!),
    ports: { remote: remotePort, my: myPort },
    allowPortTakeover: false
  }
  const remoteTranslator = new AppleTranslator({
    ...config.appleMt,
    helperSrc: resolve('scripts/translate-apple.swift'),
    helperBin: resolve(cli.translateBin!),
    lane: 'corpus-remote',
    ...(process.env.JIDO_LOCAL_CORPUS_DIAGNOSTICS === '1' ? { onAttemptTiming: (timing: AppleMtAttemptTiming) => {
      process.stderr.write(JSON.stringify({ kind: 'translation-attempt', lane: 'remote', ...timing }) + '\n')
    } } : {}),
    isPackaged: true
  })
  const meTranslator = new AppleTranslator({
    ...config.appleMt,
    helperSrc: resolve('scripts/translate-apple.swift'),
    helperBin: resolve(cli.translateBin!),
    lane: 'corpus-me',
    ...(process.env.JIDO_LOCAL_CORPUS_DIAGNOSTICS === '1' ? { onAttemptTiming: (timing: AppleMtAttemptTiming) => {
      process.stderr.write(JSON.stringify({ kind: 'translation-attempt', lane: 'me', ...timing }) + '\n')
    } } : {}),
    isPackaged: true
  })
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((request: RequestInfo | URL, init?: RequestInit) => {
    const value = typeof request === 'string' || request instanceof URL
      ? request.toString()
      : request.url
    const target = new URL(value)
    if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1') {
      throw new ReplayRuntimeError('external_network_forbidden')
    }
    return originalFetch(request, init)
  }) as typeof fetch
  const ownedProcesses = new Set<ChildProcess>()
  const metrics: ScenarioMetrics[] = []
  let processLeaks = 0
  try {
    for (const scenario of scenarios) {
      const remote = fileForScenario(scenario, loaded.audio, 'remote')
      const me = fileForScenario(scenario, loaded.audio, 'me')
      metrics.push(await runActualScenario({
        scenario,
        remotePcm: remote.pcm,
        capturedMicPcm: me.pcm,
        micEntry: me.entry,
        aecBin: resolve(cli.aecBin!),
        meVadAbsMinRms: loaded.manifest.pipeline.meVadAbsMinRms,
        sttConfig,
        remoteTranslator,
        meTranslator,
        ownedProcesses
      }))
    }
  } finally {
    globalThis.fetch = originalFetch
    for (const channel of ['remote', 'my'] as const) {
      const child = managedServerProcess(sttConfig, channel)
      if (child) ownedProcesses.add(child)
    }
    for (const translator of [remoteTranslator, meTranslator]) {
      const child = translator.ownedProcess()
      if (child) ownedProcesses.add(child)
    }
    remoteTranslator.dispose()
    meTranslator.dispose()
    stopAllServers()
    processLeaks = await cleanupOwnedProcesses(ownedProcesses)
  }
  const reports = metrics.map((measured): ScenarioReport => {
    const scenario = scenarios.find((candidate) => candidate.id === measured.scenarioId)!
    const withCleanup = { ...measured, processLeaks }
    const failures = evaluateScenario(
      withCleanup,
      scenario.expected,
      cli.profile === 'owner-release'
    )
    return {
      scenarioId: scenario.id,
      status: failures.length === 0 ? 'PASS' : 'RED',
      failures,
      metrics: withCleanup
    }
  })
  return {
    schemaVersion: 1,
    status: reports.every((report) => report.status === 'PASS') ? 'PASS' : 'RED',
    tier: 'owner-local',
    profile: cli.profile,
    reasonCode: null,
    manifestSha256: loaded.manifestSha256,
    scenarios: reports,
    contentFieldsEmitted: 0,
    externalTransmissions: 0
  }
}

async function main(): Promise<void> {
  let cli: Cli
  try {
    cli = parseCli(process.argv.slice(2))
  } catch (error) {
    const reasonCode = error instanceof ReplayRuntimeError ? error.code : 'cli_error'
    output({
      schemaVersion: 1,
      status: 'RED',
      tier: 'owner-local',
      profile: 'owner-release',
      reasonCode,
      manifestSha256: null,
      scenarios: [],
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    })
    return
  }
  if (cli.profile === 'synthetic') {
    const scenarios = syntheticMetrics()
    output({
      schemaVersion: 1,
      status: scenarios.every((scenario) => scenario.status === 'PASS') ? 'PASS' : 'RED',
      tier: 'public-synthetic',
      profile: cli.profile,
      reasonCode: null,
      manifestSha256: null,
      scenarios,
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    })
    return
  }
  try {
    output(await runLocal(cli))
  } catch (error) {
    const reasonCode = error instanceof CorpusContractError || error instanceof ReplayRuntimeError
      ? error.code
      : 'unclassified_runtime_error'
    output({
      schemaVersion: 1,
      status: 'RED',
      tier: 'owner-local',
      profile: cli.profile,
      reasonCode,
      manifestSha256: null,
      scenarios: [],
      contentFieldsEmitted: 0,
      externalTransmissions: 0
    })
  }
}

void main()
