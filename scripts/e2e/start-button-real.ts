/** Start button -> real tap/mic/AEC -> local STT -> visible final -> Stop/save. No injected PCM or UI fixtures. */
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { foldAudioChunks, parseAudioEventLines } from '../../src/shared/meetingLog'
import { _electron as electron, type Page } from 'playwright'
import { recordGateRun } from '../release-gates.mjs'
import { assertCaptureFlow, assertDebugPortOwner, buildIdentity, contentFreeCaptureState,
  RuntimePerformanceObserver } from './runtime-performance-observer'

const root = resolve(__dirname, '../..')
const artifacts = join(root, 'test-results/runtime-audio')
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const runFile = promisify(execFile)
const expectedKeywords = ['budget', 'review', 'friday'] as const
const publicScript = 'The quarterly budget review starts next Friday. Please share the agenda before the meeting. ' +
  "We will compare the new forecast with last quarter's results and identify the changes that need approval. " +
  'Each team should send one short update on current spending, expected costs, and the next decision. ' +
  'We will finish by confirming the owner and deadline for every follow-up action.'

function containsPlayedPhrase(text: string): boolean {
  return expectedKeywords.every(keyword => text.toLowerCase().includes(keyword))
}

async function main(): Promise<void> {
  // This qualification run must close capture and delete temporary microphone audio.
  if (process.argv.includes('--leave-open')) throw new Error('real-audio-performance-requires-cleanup')
  process.umask(0o077)
  mkdirSync(artifacts, { recursive: true })
  const commonGit = resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], { cwd: root, encoding: 'utf8' }).trim())
  const diagnostics = join(dirname(dirname(commonGit)), '.local-diagnostics')
  mkdirSync(diagnostics, { recursive: true, mode: 0o700 })
  const userData = mkdtempSync(join(diagnostics, 'real-audio-performance-'))
  const runId = userData.split('/').at(-1)!
  const speechAiff = join(userData, 'public-script.aiff')
  const reportPath = join(artifacts, `${runId}.json`)
  let app: Awaited<ReturnType<typeof electron.launch>> | null = null
  let observer: RuntimePerformanceObserver | null = null
  let ioTimer: ReturnType<typeof setInterval> | undefined
  let ioPending: Promise<void> | null = null
  let debugFailures = 0
  let failure: unknown = null
  let cleanupComplete = false
  let stderrBytes = 0, stdoutBytes = 0
  const ioSamples: Array<{ stage: string; wallMs: number; state: ReturnType<typeof contentFreeCaptureState> }> = []
  const report: Record<string, unknown> = { schemaVersion: 1, runId, startedAt: new Date().toISOString(),
    purpose: 'Real Start/Stop capture performance and local transcription', retention: 'delete_after_diagnosis',
    scope: 'Real system output tap + physical mic + AEC + local STT + renderer + recording. Public afplay producer is outside the app CPU family. OS services are shared; their CPU is an observed lower bound.',
    cpuConvention: '100% is one CPU core. Own and exited-child CPU use calibrated Mach time conversion.',
    fixtureEnvCount: 0, packaged: false }
  const writeReport = () => writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  try {
    assertDebugPortOwner()
    const runtimeEnv = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
      entry[1] !== undefined && !/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(entry[0])))
    const residual = Object.keys(runtimeEnv).filter(key => runtimeEnv[key] &&
      (/^JIDO_E2E(?:_|$)/u.test(key) || /^JIDO_(LANGUAGE|CAPABILITY|BILLING)_FIXTURE$/u.test(key)))
    if (residual.length) throw new Error('real-audio-refuses-fixture-environment')
    Object.assign(runtimeEnv, { NODE_ENV: 'production', JIDO_EDITION: 'personal', JIDO_DEBUG: '1', JIDO_PROCESSING_MODE: 'local',
      JIDO_STT_ENGINE: process.env.JIDO_STT_ENGINE ?? 'appleSpeech' })
    report.providerSelection = runtimeEnv.JIDO_STT_ENGINE
    // en/en makes both real Apple lanes exact-locale; other=null retains the original Whisper recording-only case.
    const otherLanguage = runtimeEnv.JIDO_STT_ENGINE === 'localWhisper' ? null : 'en'
    writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2,
      revision: 1, selfLanguage: 'en', otherLanguage, selfLanguageSource: 'user', v1MtimeAtMigration: null })}\n`)
    report.languagePair = { self: 'en', other: otherLanguage }
    const model = join(root, 'data/models/ggml-large-v3-turbo.bin')
    if (existsSync(model)) {
      mkdirSync(join(userData, 'models'))
      symlinkSync(model, join(userData, 'models/ggml-large-v3-turbo.bin'))
    }
    execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
      cwd: root, env: { ...runtimeEnv, JIDO_EDITION: 'personal' }, stdio: 'inherit'
    })
    await runFile('/usr/bin/say', ['-v', 'Samantha', '-r', '135', '-o', speechAiff, publicScript], { timeout: 30_000 })
    observer = new RuntimePerformanceObserver(root, userData)
    report.calibration = observer.calibration
    report.build = buildIdentity(root)
    const launchedAt = Date.now()
    app = await electron.launch({ args: [`--user-data-dir=${userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')], env: runtimeEnv })
    const rootPid = app.process().pid!
    report.rootPid = rootPid
    observer.start(rootPid)
    app.process().stdout?.on('data', chunk => { stdoutBytes += chunk.length })
    app.process().stderr?.on('data', chunk => { stderrBytes += chunk.length })
    const page = await app.firstWindow({ timeout: 30_000 })
    await completeSetup(page)
    assertDebugPortOwner(rootPid)
    report.visibleAfterMs = Date.now() - launchedAt
    const readState = async () => {
      const response = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(1500) })
      if (!response.ok) throw new Error('read-only-status-unavailable')
      const state = contentFreeCaptureState(await response.json())
      ioSamples.push({ stage: observer!.stage, wallMs: Date.now(), state })
      return state
    }
    ioTimer = setInterval(() => {
      if (ioPending) return
      ioPending = readState().then(() => undefined).catch(() => { debugFailures++ }).finally(() => { ioPending = null })
    }, 1000)
    observer.stage = 'start-button'
    await page.getByRole('button', { name: /^● (?:開始|Start)$/u }).click()
    await page.getByRole('button', { name: /^■ (?:停止|Stop)$/u }).waitFor({ timeout: 10_000 })
    const readyUntil = Date.now() + 30_000
    let ready = await readState()
    while (!ready.status.sttReady && Date.now() < readyUntil) { await delay(250); ready = await readState() }
    if (!ready.status.listening || !ready.status.sttReady) throw new Error('real-stt-not-ready')
    // The current recording control is a native menu. Use its normal, consent-bearing IPC
    // for this authorized diagnostic; Start/Stop and visible captions remain real UI actions.
    await page.evaluate(() => (window as any).cockpit.setRecording({
      enabled: true, policyVersion: 'recording-v1', attestedAt: new Date().toISOString()
    }))
    if (!(await readState()).status.recordingEnabled) throw new Error('recording-opt-in-failed')
    report.recordingOptIn = 'normal production IPC; authorized local diagnostic'
    observer.stage = 'meeting-silence'
    await delay(10_000)
    observer.stage = 'real-playback'
    const playbackStartedAt = Date.now()
    // afplay must be asynchronous: synchronous playback would suspend our resource sampler.
    await runFile('/usr/bin/afplay', [speechAiff], { timeout: 60_000 })
    await delay(Math.max(0, 30_000 - (Date.now() - playbackStartedAt)))
    report.playbackWindowMs = Date.now() - playbackStartedAt
    observer.stage = 'recognition-tail'
    if (!await waitForTranscript(page, 30_000)) throw new Error('public-phrase-not-visible')
    const matchingRows = (await page.locator('.segment.final').allInnerTexts()).filter(containsPlayedPhrase)
    if (matchingRows.length !== 1) throw new Error('public-phrase-not-unique')
    const beforeStop = await readState()
    assertCaptureFlow(beforeStop)
    report.beforeStop = beforeStop
    observer.stage = 'stop-drain'
    const stopAt = Date.now()
    await page.getByRole('button', { name: /^■ (?:停止|Stop)$/u }).click()
    await page.getByRole('button', { name: /^● (?:開始|Start)$/u }).waitFor({ timeout: 15_000 })
    report.stopButtonMs = Date.now() - stopAt
    const stoppedUntil = Date.now() + 20_000
    let outcome: string | undefined
    while (Date.now() < stoppedUntil) {
      outcome = await page.evaluate(async () => (await (window as any).cockpit.getStatus()).lastMeetingOutcome?.kind)
      if (outcome) break
      await delay(100)
    }
    if (outcome !== 'complete') throw new Error('meeting-stop-incomplete')
    report.stopMs = Date.now() - stopAt
    observer.stage = 'after-stop'
    await delay(5000)
    report.afterStop = await readState()
    const sessionsRoot = join(userData, 'sessions')
    const latest = existsSync(sessionsRoot) ? readdirSync(sessionsRoot).filter(name => name.startsWith('meeting-')).sort().at(-1) : null
    if (!latest) throw new Error('durable-session-missing')
    const sessionDir = join(sessionsRoot, latest)
    const audioIndex = parseAudioEventLines(readFileSync(join(sessionDir, 'audio.jsonl'), 'utf8'))
    if (audioIndex.dropped) throw new Error('recorded-audio-index-invalid')
    const chunks = foldAudioChunks(audioIndex.events)
    const audioBytes = Object.fromEntries(['remote', 'mic'].map(lane => {
      const recorded = chunks.filter(chunk => chunk.channel === lane && !chunk.purged)
      if (!recorded.length || recorded.some(chunk => !chunk.closed)) throw new Error(`recorded-audio-unclosed-${lane}`)
      const bytes = recorded.reduce((total, chunk) => {
        const path = resolve(sessionDir, chunk.path)
        if (!path.startsWith(`${sessionDir}/audio/`)) throw new Error('recorded-audio-path-invalid')
        const size = existsSync(path) ? statSync(path).size : 0
        if (size <= 44) throw new Error(`recorded-audio-missing-${lane}`)
        return total + size
      }, 0)
      return [lane, bytes]
    }))
    const segmentsPath = join(sessionDir, 'segments.jsonl')
    if (!existsSync(segmentsPath) || !containsPlayedPhrase(readFileSync(segmentsPath, 'utf8'))) throw new Error('durable-phrase-missing')
    await page.locator('.session-group .session-row').first().waitFor({ timeout: 10_000 })
    if (debugFailures) throw new Error('read-only-status-sampling-failed')
    if (observer.failure) throw observer.failure
    Object.assign(report, { ok: true, visiblePhrase: true, durablePhrase: true, audioBytes,
      historyCount: await page.locator('.session-group .session-row').count() })
  } catch (error) {
    failure = error
    report.ok = false
    // Test-generated codes are safe; arbitrary Playwright/native errors can contain screen content.
    report.failure = error instanceof Error && /^[a-z][a-z0-9-]+$/u.test(error.message) ? error.message : 'runtime-smoke-error'
  } finally {
    clearInterval(ioTimer)
    await ioPending
    observer?.stop()
    try {
      await app?.close()
      await delay(1000)
      const survivors = observer?.survivors() ?? []
      report.cleanup = { checked: app !== null, survivingOwnedPids: survivors }
      cleanupComplete = survivors.length === 0
      if (survivors.length) {
        failure = new Error('owned-processes-survived'); report.ok = false; report.failure = 'owned-processes-survived'
      }
    } catch {
      failure = new Error('app-cleanup-failed'); report.ok = false
      report.failure = 'app-cleanup-failed'; report.cleanup = { failed: true }
    }
    Object.assign(report, { samples: observer?.samples ?? [], usageByStage: observer?.summary() ?? [],
      ioSamples, debugFailures, stdoutBytes, stderrBytes, finishedAt: new Date().toISOString() })
    // Includes raw mic/tap recordings, source AIFF, STT text, and disposable application data.
    if (cleanupComplete) {
      rmSync(userData, { recursive: true, force: true })
      report.diagnosticContentDeletedAt = new Date().toISOString()
    } else report.diagnosticContentPendingCleanup = true
    writeReport()
    console.log(JSON.stringify({ ok: report.ok, reportPath, cleanup: report.cleanup }))
  }
  // S9-9: 約束5の関門。記録には本文を入れない(報告の場所と失敗の種類だけ)
  const passed = !failure && report.ok === true
  recordGateRun({ repo: root, gate: 'start-real', ok: passed, startedAt: new Date(String(report.startedAt)),
    checks: [{ check: 'start-real', outcome: passed ? '✅' : '❌', detail: `${String(report.failure ?? 'ok')} (report: ${reportPath})` }] })
  if (failure) throw new Error(String(report.failure ?? 'runtime-smoke-failed'))
}

async function completeSetup(page: Page): Promise<void> {
  const setup = page.locator('[data-language-shared-root="setup"]')
  const header = page.locator('[data-language-shared-root="header"]')
  await Promise.race([setup.waitFor({ timeout: 30_000 }), header.waitFor({ timeout: 30_000 })])
  if (await header.isVisible()) return
  const primary = page.getByRole('radio', { name: /日本語/u })
  if (!await primary.isChecked()) await primary.click()
  await page.getByRole('button', { name: '次へ' }).click()
  const english = page.getByRole('checkbox', { name: /英語/u })
  if (!await english.isChecked()) await english.click()
  await page.getByRole('button', { name: '次へ' }).click()
  await page.getByLabel('相手の言語').selectOption('en')
  await page.getByLabel('会議開始時の機能').selectOption('listen')
  await page.getByRole('button', { name: '設定を完了' }).click()
  await header.waitFor({ timeout: 15_000 })
}

async function waitForTranscript(page: Page, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const text = (await page.locator('.segment.final').allInnerTexts()).join('\n')
    if (containsPlayedPhrase(text)) return true
    await delay(500)
  }
  return false
}

void main().catch(error => { console.error((error as Error).message); process.exitCode = 1 })
