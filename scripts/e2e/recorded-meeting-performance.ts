/** OWNER recordings -> production-settings app, real tap/mic/AEC -> captions/translation/minutes.
 * Run with the parent process TMPDIR on a disposable RAM volume; never emit content.
 * The existing OWNER release gate separately covers exact two-lane PCM and digests.
 */
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import type { ElectronApplication } from 'playwright'
import { IPC } from '../../src/shared/ipc'
import { minutesUnavailableText } from '../../src/shared/minutesLanguage'
import { loadAndValidateCorpus } from '../local-corpus-replay-lib'
import { assertCaptureFlow, assertDebugPortOwner, contentFreeCaptureState, RuntimePerformanceObserver } from './runtime-performance-observer'

const root = resolve(__dirname, '../..')
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const run = promisify(execFile)
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const recordedTranslationBudgetMs = 30_000
export function recordedAppArtifact(receipt: any) {
  let binary = '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん'
  const diagnosticOnly = Object.prototype.hasOwnProperty.call(receipt, 'diagnosticAppPath')
  if (diagnosticOnly || receipt.artifactPurpose === 'diagnostic-only') {
    try {
      if (receipt.releaseGate !== 'RED' || receipt.artifactPurpose !== 'diagnostic-only' ||
          typeof receipt.diagnosticAppPath !== 'string' || !isAbsolute(receipt.diagnosticAppPath) ||
          !receipt.diagnosticAppPath.endsWith('.app')) throw new Error()
      const app = realpathSync(receipt.diagnosticAppPath)
      if (!app.startsWith('/private/tmp/') || !app.endsWith('.app') || !statSync(app).isDirectory()) throw new Error()
      binary = join(app, 'Contents/MacOS/自動通訳くん')
      if (realpathSync(binary) !== binary || !statSync(binary).isFile()) throw new Error()
    } catch { throw new Error('diagnostic-artifact-invalid') }
  }
  return { binary, asar: resolve(binary, '../../Resources/app.asar'), diagnosticOnly }
}

// Watchdogs for this 179-second, mostly continuous recorded speech, not latency targets.
export function assertRecordedProgress(ui: { playbackStartedAt: number; firstRemoteCaptionAt: number;
  lastRemoteFinalAt: number; maxRemoteFinalGapMs: number; maxPaintDelayMs: number }, now: number): void {
  const elapsed = now - ui.playbackStartedAt
  if (elapsed > 10_000 && (ui.firstRemoteCaptionAt < ui.playbackStartedAt ||
      ui.firstRemoteCaptionAt - ui.playbackStartedAt > 10_000)) throw new Error('recorded-caption-stalled')
  if (Math.max(ui.maxRemoteFinalGapMs, now - (ui.lastRemoteFinalAt || ui.playbackStartedAt)) > 30_000) {
    throw new Error('natural-final-stalled')
  }
  if (ui.maxPaintDelayMs > 1_000) throw new Error('caption-paint-stalled')
}

/** A diagnostic translation budget, separate from the natural STT-final watchdog. */
export function assertRecordedTranslationProgress(progress: { oldestPendingAgeMs: number }): void {
  if (progress.oldestPendingAgeMs > recordedTranslationBudgetMs) throw new Error('recorded-translation-stalled')
}

/** Runs in the renderer. Text stays in memory; only ages/counts leave this observer. */
export function installRecordedTranslationObservation(channels: { transcript: string; remove: string; translation: string }): void {
  const state = (window as any).__recordedPerf
  type Revision = { text: string; target: string; startedAt: number; firstPaintAt: number; finalPaintAt: number; freshTranslation: boolean }
  const revisions = new Map<string, Revision>()
  let firstPaintedCount = 0, finalPaintedCount = 0, maxFirstPaintAgeMs = 0, maxFinalPaintAgeMs = 0
  // An object method stays self-contained when tsx serializes this function for Playwright.
  const observation = { paint(id: string, revision: Revision): void {
    if (revision.finalPaintAt || !revision.freshTranslation) return
    const segment = state.segments.get(id)
    const text = segment?.translations?.[revision.target]
    if (typeof text !== 'string' || !text.trim()) return
    const done = segment.translationStates?.[revision.target] === 'done' &&
      segment.translationOutcomes?.[revision.target]?.kind === 'translated'
    requestAnimationFrame(() => {
      if (revisions.get(id) !== revision) return
      const row = document.querySelector(`.segment[data-seg-id="${CSS.escape(id)}"]`)
      if (!Array.from(row?.querySelectorAll('.seg-body > div') ?? []).some(line => line.textContent === text)) return
      requestAnimationFrame(() => {
        if (revisions.get(id) !== revision) return
        const now = Date.now()
        if (!revision.firstPaintAt) {
          revision.firstPaintAt = now; firstPaintedCount++
          maxFirstPaintAgeMs = Math.max(maxFirstPaintAgeMs, now - revision.startedAt)
        }
        if (done && !revision.finalPaintAt) {
          revision.finalPaintAt = now; finalPaintedCount++
          maxFinalPaintAgeMs = Math.max(maxFinalPaintAgeMs, now - revision.startedAt)
        }
      })
    })
  } }
  ;(window as any).cockpit.on(channels.transcript, (segment: any) => {
    if (!segment.isFinal) return
    const target = segment.speaker === 'me' ? 'en' : 'ja'
    let revision = revisions.get(segment.id)
    if (!revision || revision.text !== segment.text || revision.target !== target) {
      // A correction may inherit old done text in the merged observer state.
      revision = { text: segment.text, target, startedAt: Date.now(), firstPaintAt: 0, finalPaintAt: 0,
        freshTranslation: revision === undefined }
      revisions.set(segment.id, revision)
    }
    observation.paint(segment.id, revision)
  })
  ;(window as any).cockpit.on(channels.translation, (event: any) => {
    const revision = revisions.get(event.segmentId)
    if (revision && revision.target === event.lang) {
      if (typeof event.text === 'string' && event.text.trim()) revision.freshTranslation = true
      observation.paint(event.segmentId, revision)
    }
  })
  ;(window as any).cockpit.on(channels.remove, (event: any) => revisions.delete(event.id))
  state.translationProgress = () => {
    const pending = [...revisions.values()].filter(revision => !revision.finalPaintAt)
    return { trackedFinals: revisions.size, pendingFinals: pending.length, firstPaintedCount, finalPaintedCount,
      maxFirstPaintAgeMs, maxFinalPaintAgeMs,
      oldestPendingAgeMs: pending.reduce((age, revision) => Math.max(age, Date.now() - revision.startedAt), 0) }
  }
}

interface RecordedMinutesUpdate {
  receivedAt: number; generatedAt: number; unavailableSourceCount: number
  pointCount: number; sourceCount: number; invalidSourceCount: number
}
export function assertRecordedLiveMinutes(updates: RecordedMinutesUpdate[], start: number, end: number): void {
  if (end - start < 600_000) return // First scheduled generation starts at five minutes.
  const fresh = updates.filter(update => update.generatedAt >= start && update.receivedAt <= end)
    .filter((update, index, all) => all.findIndex(other => other.generatedAt === update.generatedAt) === index)
    .sort((a, b) => a.receivedAt - b.receivedAt)
  const times = [start, ...fresh.map(update => update.receivedAt), end]
  if (!fresh.length || times.some((time, index) => index > 0 && time - times[index - 1] > 600_000) ||
      (end - start >= 3_600_000 && !fresh.some(update => update.generatedAt >= start + 2_400_000))) {
    throw new Error('live-minutes-stalled')
  }
  if (fresh.some(update => update.unavailableSourceCount !== 0 || update.pointCount <= 0 ||
      update.sourceCount <= 0 || update.invalidSourceCount !== 0)) throw new Error('live-minutes-incomplete')
}

export function assertRecordedSampling(failure: unknown, samples: readonly { wallMs: number }[], now: number): void {
  if (failure || samples.length < 2 || now - samples.at(-1)!.wallMs > 2_500 ||
      samples.some((sample, index) => index > 0 && sample.wallMs - samples[index - 1].wallMs > 2_500)) {
    throw new Error('resource-sampling-failed')
  }
}

export function assertRecordedDrain(snapshot: ReturnType<typeof contentFreeCaptureState>) {
  assertCaptureFlow(snapshot)
  for (const lane of ['remote', 'me'] as const) {
    if (snapshot.listenFlow[lane].ingestFrames !== snapshot.listenFlow[lane].sttConsumed) throw new Error('capture-drain-incomplete')
  }
  const aec = snapshot.acousticEcho!
  if (aec.micInput !== aec.processed + aec.rawFallback) throw new Error('capture-drain-incomplete')
  // AEC lifetime also includes frames for other mic consumers outside Listen admission.
  // Check both owners independently and retain their difference for boundary diagnosis.
  return { aecToMeetingFrameDifference: aec.processed + aec.rawFallback - snapshot.listenFlow.me.ingestFrames,
    scope: 'AEC lifetime input/output drain and meeting-admitted ingest/STT drain are checked separately. AEC may also serve mic consumers outside meeting admission; the recorded difference is not discarded.' }
}

/** Receipt paths are relative to Contents/Resources, including dylib symlink aliases. */
export function assertRecordedAssets(resources: string, base: string, receipt: any) {
  const nativePaths = [
    ...readdirSync(join(resources, 'vendor/bin')).map(name => `vendor/bin/${name}`)
      .filter(path => statSync(join(resources, path)).isFile()),
    ...readdirSync(join(resources, 'vendor/whisper.cpp/build/bin'))
      .filter(name => /^(?:whisper-cli|whisper-server|lib.+\.dylib)$/u.test(name))
      .map(name => `vendor/whisper.cpp/build/bin/${name}`)
  ].sort()
  const required = ['audio-feed', 'audio-tap', 'audio-aec', 'stt-apple', 'translate-apple', 'llm-apple']
    .map(name => `vendor/bin/${name}`).concat(['whisper-cli', 'whisper-server'].map(name => `vendor/whisper.cpp/build/bin/${name}`))
  if (!receipt.nativeHelpers || typeof receipt.nativeHelpers !== 'object' || Array.isArray(receipt.nativeHelpers) ||
      JSON.stringify(Object.keys(receipt.nativeHelpers).sort()) !== JSON.stringify(nativePaths) ||
      required.some(path => !nativePaths.includes(path))) throw new Error('installed-native-mismatch')
  const actual = Object.fromEntries(nativePaths.map(path => {
    const file = join(resources, path)
    if (!realpathSync(file).startsWith(realpathSync(resources) + '/')) throw new Error('installed-native-mismatch')
    return [path, hash(readFileSync(file))]
  }))
  if (nativePaths.some(path => actual[path] !== receipt.nativeHelpers[path])) throw new Error('installed-native-mismatch')
  const model = readFileSync(base), modelSha256 = hash(model)
  if (modelSha256 !== receipt.whisperModelSha256 || model.length !== receipt.whisperModelBytes) throw new Error('whisper-model-mismatch')
  return { nativeHelpers: actual, whisperModelSha256: modelSha256, whisperModelBytes: model.length }
}

export function recordedFailureCode(error: unknown): string {
  const allowed = ['recorded-caption-stalled', 'natural-final-stalled', 'caption-paint-stalled',
    'live-minutes-stalled', 'live-minutes-incomplete', 'resource-sampling-failed', 'installed-native-mismatch',
    'whisper-model-mismatch', 'app-path-outside-ram', 'capture-state-unavailable', 'local-provider-required',
    'requested-stt-provider-unavailable', 'local-minutes-required', 'meeting-not-ready', 'meeting-stop-incomplete',
    'minutes-timeout', 'minutes-incomplete', 'caption-translation-ui-incomplete', 'capture-drain-incomplete',
    'capture-inactive-remote', 'capture-inactive-me', 'capture-loss-remote', 'capture-loss-me', 'aec-not-processing',
    'cpu-calibration-failed', 'root-process-identity-unavailable', 'owned-process-identity-unreadable',
    'debug-port-owner-mismatch', 'diagnostic-artifact-invalid', 'recorded-translation-stalled']
  return error instanceof Error && allowed.includes(error.message) ? error.message : 'recorded-performance-error'
}

/** Structural evidence only. Reference presence does not establish semantic accuracy. */
export function assessRecordedMinutes(body: string, finalSegmentIds: string[]) {
  const expected = new Set(finalSegmentIds.map(id => id.replace(/[^a-zA-Z0-9_.:-]/gu, '').replace(/--+/gu, '-')))
  const cited = new Set([...body.matchAll(/<!-- sources: ([^<>]+) -->/gu)].flatMap(match => match[1].split(', ').map(id => id.trim())))
  const invalidReferenceCount = [...cited].filter(id => !expected.has(id)).length
  const hasSummaryText = body.replace(/<!--[\s\S]*?-->/gu, '').split('\n')
    .some(line => !/^\s*#/u.test(line) && /[\p{L}\p{N}]/u.test(line))
  const failureClasses = { sourceUnavailable: minutesUnavailableText('ja').some(text => body.includes(text)),
    editorialIncomplete: body.includes('最終整理は一部未完了'), generationFailed: body.includes('生成失敗'),
    meetingIncomplete: body.includes('会議終了処理:') }
  return { bytes: Buffer.byteLength(body), sha256: hash(body), failureClasses,
    citedFinalCount: cited.size - invalidReferenceCount, finalSegmentCount: finalSegmentIds.length, invalidReferenceCount,
    incomplete: !hasSummaryText || cited.size === 0 || invalidReferenceCount > 0 || Object.values(failureClasses).some(Boolean) }
}

async function main(): Promise<void> {
  process.umask(0o077)
  const engine = process.env.JIDO_STT_ENGINE ?? 'appleSpeech'
  if (!['appleSpeech', 'localWhisper'].includes(engine)) throw new Error('local-stt-required')
  const durationMs = Number(process.argv[2] ?? 3600) * 1000
  if (!Number.isFinite(durationMs) || durationMs < 60_000 || durationMs > 3_900_000) throw new Error('duration-invalid')
  if (Object.keys(process.env).some(key => process.env[key] && /^(?:JIDO_E2E|DEBUG$|DEBUG_FILE$|PWDEBUG$|DOTENV_CONFIG_)/u.test(key))) throw new Error('unsafe-parent-environment')
  const ram = realpathSync(process.env.JIDO_PERF_RAM_ROOT ?? '/missing')
  const plist = execFileSync('/usr/bin/hdiutil', ['info', '-plist'])
  const mounts = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], { input: plist, encoding: 'utf8' }))
  if (!mounts.images.some((item: any) => /^ram:\/\/\d+$/u.test(item['image-path']) &&
    item['system-entities'].some((entry: any) => entry['mount-point'] === ram))) throw new Error('ram-volume-required')
  if (!realpathSync(tmpdir()).startsWith(`${ram}/`)) throw new Error('parent-temp-outside-ram')
  const receipt = JSON.parse(readFileSync(process.argv[3] ?? '/tmp/performance-installed-app-receipt.json', 'utf8'))
  const { binary, asar, diagnosticOnly } = recordedAppArtifact(receipt)
  const expectedAsar = receipt.asarSha256
  if (receipt.edition !== 'personal' || !/^[a-f0-9]{64}$/u.test(expectedAsar) || !/^[a-f0-9]{40}$/u.test(receipt.sourceCommit) || hash(readFileSync(asar)) !== expectedAsar) throw new Error('installed-artifact-mismatch')
  const whisperModel = join(root, 'data/models/ggml-large-v3-turbo.bin')
  const assets = assertRecordedAssets(resolve(binary, '../../Resources'), whisperModel, receipt)
  assertDebugPortOwner()
  const corpus = loadAndValidateCorpus(process.env.JIDO_LOCAL_CORPUS_WORKSPACE_ROOT!,
    process.env.JIDO_LOCAL_CORPUS_ROOT!, process.env.JIDO_LOCAL_CORPUS_MANIFEST!)
  const entry = corpus.manifest.files.find(file => file.id === 'silent-near-end.remote')!
  const audioPath = join(process.env.JIDO_LOCAL_CORPUS_ROOT!, entry.file)
  const userData = mkdtempSync(join(ram, 'recorded-meeting-'))
  const runId = userData.split('/').at(-1)!
  const output = join(root, 'test-results/runtime-audio', `${runId}.json`)
  mkdirSync(resolve(output, '..'), { recursive: true })
  const report: Record<string, any> = { schemaVersion: 2, runId, startedAt: new Date().toISOString(),
    installedAsarSha256: expectedAsar, installedSourceRevision: receipt.sourceCommit, assets,
    artifact: diagnosticOnly ? { purpose: 'diagnostic-only', releaseGate: 'RED', distributionQualified: false }
      : { purpose: 'installed-production' },
    translationObservation: { diagnosticBudgetMs: recordedTranslationBudgetMs,
      scope: 'Age starts at each final source revision; first/final translation requires exact row text and two animation frames. Same-source notifications do not reset age. Oldest unfinished translation is checked during playback and before Stop, separately from the STT-final watchdog.' },
    qualification: { functionalOnly: true, cpuTargetPercent: 10, performanceQualified: false, semanticQualityQualified: false,
      limits: 'One 179-second recording repeated. No independent near-end speech, unique 60-minute conversation, aligned speech-to-caption latency, SSD I/O, GPU/OS attribution, or semantic quality qualification. Renderer observer work is included in app CPU/RSS. Live minutes checked at renderer IPC; panel paint is not qualified.' },
    runnerSha256: hash(readFileSync(__filename)), corpusManifestSha256: corpus.manifestSha256,
    recording: { id: entry.id, sha256: entry.sha256, uniqueDurationMs: entry.durationMs }, requestedDurationMs: durationMs,
    scope: `${diagnosticOnly ? 'Temporary diagnostic-only app with production settings; release gate remains RED and distribution is not qualified' : 'Installed production app'}; recorded remote speech through real system tap, physical mic and AEC. Physical mic captures acoustic echo, not an independent recorded speaker. Playback producer is outside app CPU family. App storage is RAM-backed; SSD I/O is not qualified.`,
    cpuConvention: '100% is one core; calibrated app-family CPU includes exited children. Shared OS-service CPU is a readable lower bound, not app-attributed CPU.',
    contentFieldsEmitted: 0, contentNetworkPolicy: 'local providers required; actual network transmissions are not observed', privacy: 'Fresh RAM userData/cwd/TMPDIR; local providers; no screenshots, traces or app-log capture.' }
  let app: ElectronApplication | undefined
  let observer: RuntimePerformanceObserver | undefined
  let stderrBytes = 0, stdoutBytes = 0, failed = false
  const snapshots: any[] = [], playbacks: any[] = []
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
      entry[1] !== undefined && !/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(entry[0]) &&
      !/^(?:DOTENV_CONFIG_|JIDO_|DEBUG$|DEBUG_FILE$|PWDEBUG$)/u.test(entry[0])))
    Object.assign(env, { NODE_ENV: 'production', JIDO_EDITION: 'personal', JIDO_DEBUG: '1', JIDO_PROCESSING_MODE: 'local',
      JIDO_STT_ENGINE: engine, TMPDIR: tmpdir() })
    writeFileSync(join(userData, 'language-preferences-v2.json'), JSON.stringify({ schemaVersion: 2, revision: 1,
      selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'user', v1MtimeAtMigration: null }))
    mkdirSync(join(userData, 'models'))
    symlinkSync(whisperModel, join(userData, 'models/ggml-large-v3-turbo.bin'))
    if (hash(readFileSync(join(userData, 'models/ggml-large-v3-turbo.bin'))) !== assets.whisperModelSha256) throw new Error('whisper-model-mismatch')
    observer = new RuntimePerformanceObserver(root, userData)
    report.calibration = observer.calibration
    const { _electron: electron } = await import('playwright')
    app = await electron.launch({ executablePath: binary, cwd: userData,
      args: [`--user-data-dir=${userData}`, '--lang=ja-JP'], env })
    const pid = app.process().pid!
    app.process().stdout?.on('data', bytes => { stdoutBytes += bytes.length })
    app.process().stderr?.on('data', bytes => { stderrBytes += bytes.length })
    observer.start(pid)
    const appPaths = await app.evaluate(({ app }, temp) => {
      app.setPath('temp', temp)
      return ['userData', 'sessionData', 'temp'].map(name => app.getPath(name as 'userData'))
    }, join(ram, 'tmp'))
    if (appPaths.some(path => !realpathSync(path).startsWith(ram + '/'))) throw new Error('app-path-outside-ram')
    const page = await app.firstWindow({ timeout: 30_000 })
    await page.locator('[data-language-shared-root="header"]').waitFor({ timeout: 30_000 })
    assertDebugPortOwner(pid)
    await page.evaluate(channels => {
      const state = { segments: new Map<string, any>(), pending: [] as any[], removed: new Map<string, number>(),
        minutes: [] as any[], firstAt: 0, events: 0, unrendered: 0,
        paintDelayBuckets: [0, 0, 0, 0, 0, 0, 0], maxPaintDelayMs: 0,
        playbackStartedAt: 0, firstRemoteCaptionAt: 0, lastRemoteFinalAt: 0, maxRemoteFinalGapMs: 0 }
      ;(window as any).__recordedPerf = state
      ;(window as any).cockpit.on(channels.transcript, (segment: any) => {
        const previous = state.segments.get(segment.id)
        state.segments.set(segment.id, { ...previous, ...segment })
        const now = Date.now(); state.firstAt ||= now
        const event = { id: segment.id, lane: segment.speaker === 'me' ? 'me' : 'remote', final: segment.isFinal,
          receivedAt: now, renderedAt: null as number | null, paintOpportunityAt: null as number | null }
        state.pending.push(event); state.events++
        if (state.playbackStartedAt && segment.isFinal && !previous?.isFinal && segment.speaker !== 'me') {
          state.maxRemoteFinalGapMs = Math.max(state.maxRemoteFinalGapMs, now - (state.lastRemoteFinalAt || state.playbackStartedAt))
          state.lastRemoteFinalAt = now
        }
        setTimeout(() => {
          const removedAt = state.removed.get(event.id)
          const coalesced = state.pending.some(next => next !== event && next.id === event.id &&
            next.receivedAt >= now && next.receivedAt - now <= 32 && next.paintOpportunityAt !== null && next.paintOpportunityAt - now <= 100)
          if (event.paintOpportunityAt === null && !(removedAt !== undefined && removedAt >= now && removedAt - now <= 32) && !coalesced) state.unrendered++
          if (event.paintOpportunityAt !== null) {
            const elapsed = event.paintOpportunityAt - now
            const index = [16, 32, 100, 250, 1000, 5000].findIndex(limit => elapsed <= limit)
            state.paintDelayBuckets[index < 0 ? 6 : index]++
          }
          state.pending = state.pending.filter(candidate => candidate !== event)
        }, 150)
        requestAnimationFrame(() => {
          const row = document.querySelector(`.segment[data-seg-id="${CSS.escape(segment.id)}"]`)
          if (!Array.from(row?.querySelectorAll('.seg-body > div') ?? []).some(line => line.textContent === segment.text)) return
          event.renderedAt = Date.now()
          requestAnimationFrame(() => {
            event.paintOpportunityAt = Date.now()
            state.maxPaintDelayMs = Math.max(state.maxPaintDelayMs, event.paintOpportunityAt - now)
            if (state.playbackStartedAt && now >= state.playbackStartedAt && segment.speaker !== 'me' && segment.text?.trim()) {
              state.firstRemoteCaptionAt ||= event.paintOpportunityAt
            }
          })
        })
      })
      ;(window as any).cockpit.on(channels.remove, (event: any) => {
        state.segments.delete(event.id); state.removed.set(event.id, Date.now())
        setTimeout(() => state.removed.delete(event.id), 300)
      })
      ;(window as any).cockpit.on(channels.translation, (event: any) => {
        const segment = state.segments.get(event.segmentId)
        if (!segment) return
        if (event.text) segment.translations = { ...segment.translations, [event.lang]: event.text }
        segment.translationStates = { ...segment.translationStates, [event.lang]: event.state ?? (event.done ? 'done' : 'running') }
        if (event.outcome) segment.translationOutcomes = { ...segment.translationOutcomes, [event.lang]: event.outcome }
      })
      ;(window as any).cockpit.on(channels.minutes, (event: any) => {
        if (!Number.isFinite(event.generatedAt) || event.generatedAt <= 0 || state.minutes.some(previous => previous.generatedAt === event.generatedAt)) return
        const points = Array.isArray(event.points) ? event.points : []
        const items = [...points, ...(event.decisions ?? []), ...(event.actionItems ?? []), ...(event.openQuestions ?? [])]
        const sources = items.flatMap(item => Array.isArray(item.sources) ? item.sources : [])
        state.minutes.push({ receivedAt: Date.now(), generatedAt: event.generatedAt,
          unavailableSourceCount: Number.isFinite(event.unavailableSourceCount ?? 0) ? (event.unavailableSourceCount ?? 0) : -1,
          pointCount: points.filter((point: any) => typeof point.text === 'string' && point.text.trim()).length,
          sourceCount: new Set(sources.map(source => source.segmentId)).size,
          invalidSourceCount: sources.filter(source => {
            const segment = state.segments.get(source.segmentId)
            return !segment?.isFinal || typeof source.text !== 'string' || !source.text.trim() || !segment.text.includes(source.text)
          }).length })
      })
    }, { transcript: IPC.M2R.TRANSCRIPT, remove: IPC.M2R.TRANSCRIPT_REMOVE,
      translation: IPC.M2R.TRANSLATION, minutes: IPC.M2R.LIVE_MINUTES })
    await page.evaluate(installRecordedTranslationObservation, { transcript: IPC.M2R.TRANSCRIPT,
      remove: IPC.M2R.TRANSCRIPT_REMOVE, translation: IPC.M2R.TRANSLATION })
    const ui = () => page.evaluate(() => {
      const state = (window as any).__recordedPerf
      const finals = [...state.segments.values()].filter((segment: any) => segment.isFinal) as any[]
      let missingFinals = 0, missingTranslations = 0, missingTranslationRows = 0
      for (const segment of finals) {
        const row = document.querySelector(`.segment.final[data-seg-id="${CSS.escape(segment.id)}"]`)
        const lines = Array.from(row?.querySelectorAll('.seg-body > div') ?? []).map(line => line.textContent)
        if (!lines.includes(segment.text)) missingFinals++
        const target = segment.speaker === 'me' ? 'en' : 'ja'
        const translation = segment.translations?.[target]
        if (!translation?.trim() || segment.translationStates?.[target] !== 'done' || segment.translationOutcomes?.[target]?.kind !== 'translated') missingTranslations++
        else if (!lines.includes(translation)) missingTranslationRows++
      }
      return { finalCount: finals.length, remoteFinalCount: finals.filter(segment => segment.speaker !== 'me').length,
        missingFinals, missingTranslations, missingTranslationRows, remainingDrafts: document.querySelectorAll('.segment.partial').length,
        firstAt: state.firstAt, eventCount: state.events, unrenderedUpdateCount: state.unrendered,
        paintDelayBuckets: state.paintDelayBuckets, maxPaintDelayMs: state.maxPaintDelayMs,
        playbackStartedAt: state.playbackStartedAt, firstRemoteCaptionAt: state.firstRemoteCaptionAt,
        lastRemoteFinalAt: state.lastRemoteFinalAt, maxRemoteFinalGapMs: state.maxRemoteFinalGapMs, minutes: state.minutes,
        translationProgress: state.translationProgress() }
    })
    const capture = async () => {
      const response = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(2000) })
      if (!response.ok) throw new Error('capture-state-unavailable')
      const raw: any = await response.json()
      const status = await page.evaluate(async () => (await (window as any).cockpit.getStatus()))
      if (status.processingState?.kind !== 'local' || Object.values(status.processingState.lanes ?? {}).includes('cloud')) throw new Error('local-provider-required')
      if (status.sttReady && !(env.JIDO_STT_ENGINE === 'appleSpeech' ? status.sttEngine.includes('Apple') : status.sttEngine.includes('large-v3-turbo'))) throw new Error('requested-stt-provider-unavailable')
      if (status.sttReady && status.llmLocal === false) throw new Error('local-minutes-required')
      return { ...contentFreeCaptureState(raw), provider: status.sttEngine }
    }
    observer.stage = 'stopped-idle'; await pause(10_000)
    await page.getByRole('button', { name: /^● (?:開始|Start)$/u }).click()
    await page.getByRole('button', { name: /^■ (?:停止|Stop)$/u }).waitFor({ timeout: 15_000 })
    const readyDeadline = Date.now() + 30_000
    let ready = await capture()
    while (!ready.status.sttReady && Date.now() < readyDeadline) { await pause(250); ready = await capture() }
    if (!ready.status.sttReady || ready.status.recordingEnabled) throw new Error('meeting-not-ready')
    report.provider = ready.provider
    observer.stage = 'meeting-silence'; await pause(30_000)
    const playbackStartedAt = Date.now()
    await page.evaluate(start => { (window as any).__recordedPerf.playbackStartedAt = start }, playbackStartedAt)
    let remainingMs = durationMs
    while (remainingMs > 0) {
      const partMs = Math.min(entry.durationMs, remainingMs)
      observer.stage = `recorded-block-${Math.floor(playbacks.length / 2)}`
      const before = await ui(), start = Date.now()
      await run('/usr/bin/afplay', ['-t', String(partMs / 1000), audioPath], { timeout: partMs + 10_000 })
      const after = await ui(), flow = await capture()
      assertCaptureFlow(flow)
      playbacks.push({ startedAt: start, endedAt: Date.now(), inputDurationMs: partMs,
        newFinals: after.remoteFinalCount - before.remoteFinalCount,
        firstCaptionFromPlaybackMs: playbacks.length === 0 && after.firstRemoteCaptionAt >= playbackStartedAt ? after.firstRemoteCaptionAt - playbackStartedAt : null })
      snapshots.push({ wallMs: Date.now(), flow, finalCount: after.finalCount, missingTranslations: after.missingTranslations,
        minutesUpdates: after.minutes.length, ui: after })
      console.log(JSON.stringify({ progress: true, replayCount: playbacks.length,
        playedSeconds: Math.round((durationMs - remainingMs + partMs) / 1000), finals: after.finalCount,
        pendingTranslations: after.missingTranslations, usage: observer.summary().at(-1) }))
      assertRecordedProgress(after, Date.now())
      assertRecordedTranslationProgress(after.translationProgress)
      assertRecordedLiveMinutes(after.minutes, playbackStartedAt, Date.now())
      assertRecordedSampling(observer.failure, observer.samples, Date.now())
      remainingMs -= partMs
    }
    report.playbackEndedAt = Date.now()
    observer.stage = 'speech-tail'; await pause(10_000)
    report.beforeStop = await capture()
    report.beforeStopUi = await ui()
    assertRecordedTranslationProgress(report.beforeStopUi.translationProgress)
    assertRecordedLiveMinutes(report.beforeStopUi.minutes, playbackStartedAt, report.playbackEndedAt)
    observer.stage = 'stop-drain'; const stopAt = Date.now()
    await page.getByRole('button', { name: /^■ (?:停止|Stop)$/u }).click()
    let outcome: string | undefined
    while (Date.now() - stopAt < 30_000) {
      outcome = await page.evaluate(async () => (await (window as any).cockpit.getStatus()).lastMeetingOutcome?.kind)
      if (outcome) break
      await pause(100)
    }
    report.stopMs = Date.now() - stopAt
    if (outcome !== 'complete') throw new Error('meeting-stop-incomplete')
    observer.stage = 'final-minutes'
    const minutesStart = Date.now(), directory = join(userData, 'minutes')
    let name: string | undefined
    while (Date.now() - minutesStart < 330_000) {
      name = existsSync(directory) ? readdirSync(directory).find(file => file.endsWith('.md')) : undefined
      if (name) break
      await pause(500)
    }
    if (!name) throw new Error('minutes-timeout')
    const body = readFileSync(join(directory, name), 'utf8')
    const finalSegmentIds = await page.evaluate(() => [...(window as any).__recordedPerf.segments.values()]
      .filter((segment: any) => segment.isFinal).map((segment: any) => segment.id as string))
    report.minutes = { ...assessRecordedMinutes(body, finalSegmentIds), waitMs: Date.now() - minutesStart }
    if (report.minutes.incomplete) throw new Error('minutes-incomplete')
    observer.stage = 'after-stop'; await pause(10_000)
    const finalUi = await ui()
    report.finalUi = finalUi
    report.unrenderedUpdateCount = finalUi.unrenderedUpdateCount
    if (finalUi.missingFinals || finalUi.missingTranslations || finalUi.missingTranslationRows || finalUi.remainingDrafts || report.unrenderedUpdateCount) throw new Error('caption-translation-ui-incomplete')
    report.afterStop = await capture()
    report.drain = assertRecordedDrain(report.afterStop)
    assertRecordedSampling(observer.failure, observer.samples, Date.now())
    report.ok = true
  } catch (error) {
    failed = true; report.ok = false
    report.failure = recordedFailureCode(error)
  } finally {
    observer?.stop()
    try {
      await app?.close(); await pause(1000)
      const survivors = observer?.survivors() ?? []
      report.cleanup = { checked: !!app, survivingOwnedPids: survivors }
      if (survivors.length) throw new Error('owned-process-survived')
      rmSync(userData, { recursive: true, force: true })
      report.ramProfileDeletedAt = new Date().toISOString()
    } catch { failed = true; report.ok = false; report.cleanupFailed = true }
    const usage = observer?.summary() ?? []
    const blocks = usage.filter(stage => stage.stage.startsWith('recorded-block-'))
    const samples = (observer?.samples ?? []).filter(sample => sample.stage.startsWith('recorded-block-'))
    const rss = samples.map(sample => sample.processes.reduce((sum, process) => sum + process.rssBytes, 0))
    report.resources = { observedRecordedFamilyCpuBelowTarget: blocks.length > 0 && blocks.every(stage => stage.familyCpuPercent !== null && stage.familyCpuPercent <= 10),
      firstRecordedRssBytes: rss[0] ?? null, lastRecordedRssBytes: rss.at(-1) ?? null,
      recordedRssGrowthBytes: rss.length ? rss.at(-1)! - rss[0] : null,
      growthQualified: false, growthLimit: 'Transcript/UI and test-observer state grow with final count; no leak bound is asserted.' }
    Object.assign(report, { playbacks, snapshots, samples: observer?.samples ?? [], usageByStage: usage,
      stdoutBytes, stderrBytes, finishedAt: new Date().toISOString() })
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n')
    console.log(JSON.stringify({ ok: report.ok, artifact: report.artifact, functionalOnly: true, performanceQualified: false, semanticQualityQualified: false, failure: report.failure, reportPath: output, cleanup: report.cleanup }))
  }
  if (failed) process.exitCode = 1
}
if (process.argv[1] && resolve(process.argv[1]) === resolve(__filename)) void main().catch(error => {
  const codes = ['duration-invalid', 'unsafe-parent-environment', 'ram-volume-required', 'parent-temp-outside-ram',
    'installed-artifact-mismatch', 'installed-native-mismatch', 'whisper-model-mismatch', 'local-stt-required', 'debug-port-owner-mismatch', 'diagnostic-artifact-invalid']
  console.error(codes.includes(error?.message) ? error.message : 'recorded-performance-preflight-failed')
  process.exitCode = 1
})
