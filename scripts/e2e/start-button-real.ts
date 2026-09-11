/**
 * Button-driven real-audio smoke:
 *   renderer Start button -> main LISTEN_START -> real ScreenCaptureKit tap
 *   -> actual local STT -> renderer transcript -> Stop -> durable history/audio.
 *
 * This intentionally does not use JIDO_E2E_UI_PARITY. UI parity is I/O-free;
 * this test exists to prove that the same language fixture can drive the real
 * audio runtime instead of silently exercising only the visual state.
 */
import { execFileSync, spawn } from 'node:child_process'
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const root = resolve(__dirname, '../..')
const artifacts = join(root, 'test-results/runtime-audio')
const userData = mkdtempSync(join(tmpdir(), 'jido-runtime-audio-'))
const speechAiff = join(userData, 'meeting-en.aiff')
const networkLog = join(artifacts, 'start-button-real-netlog.json')
const expectedKeywords = ['budget', 'review', 'friday'] as const
const leaveOpen = process.argv.includes('--leave-open')
const debugPort = 56_868
let preserveUserData = false

function containsPlayedPhrase(text: string): boolean {
  const normalized = text.toLowerCase()
  return expectedKeywords.every((keyword) => normalized.includes(keyword))
}

let app: ElectronApplication | null = null

async function main(): Promise<void> {
  mkdirSync(artifacts, { recursive: true })
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env: { ...process.env, JIDO_EDITION: 'personal' },
    stdio: 'inherit'
  })
  execFileSync('/usr/bin/say', [
    '-v', 'Samantha', '-o', speechAiff,
    'The quarterly budget review starts next Friday.'
  ])

  // LE2E-04: other=null is a valid recording-only state. Seed only the
  // production V2 store; do not inject a catalog/provider/UI fixture.
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'en',
    otherLanguage: null,
    selfLanguageSource: 'user',
    v1MtimeAtMigration: null
  })}\n`)
  const releaseModel = join(root, 'data/models/ggml-base.bin')
  if (existsSync(releaseModel)) {
    const userModelDirectory = join(userData, 'models')
    mkdirSync(userModelDirectory, { recursive: true })
    symlinkSync(releaseModel, join(userModelDirectory, 'ggml-base.bin'))
  }

  const runtimeEnv: Record<string, string> = {
    ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
    NODE_ENV: 'production',
    JIDO_PROCESSING_MODE: 'local',
    JIDO_STT_ENGINE: process.env.JIDO_STT_ENGINE ?? 'localWhisper'
  }
  const forbiddenFixtureVariables = [
    'JIDO_E2E',
    'JIDO_E2E_UI_PARITY',
    'JIDO_LANGUAGE_FIXTURE',
    'JIDO_CAPABILITY_FIXTURE',
    'JIDO_BILLING_FIXTURE'
  ] as const
  const residualFixtureVariables = forbiddenFixtureVariables.filter((name) => !!runtimeEnv[name])
  if (residualFixtureVariables.length > 0) {
    throw new Error(`production-like smoke refuses fixture env: ${residualFixtureVariables.join(',')}`)
  }
  const environmentEvidence = {
    capturedAt: new Date().toISOString(),
    edition: 'personal',
    packaged: false,
    userData,
    provider: runtimeEnv.JIDO_STT_ENGINE === 'appleSpeech' ? 'real-apple-speech' : 'real-local-whisper',
    fixtureEnvCount: 0,
    fixtureVariables: residualFixtureVariables,
    processingMode: runtimeEnv.JIDO_PROCESSING_MODE,
    sttEngine: runtimeEnv.JIDO_STT_ENGINE,
    modelSource: existsSync(releaseModel) ? 'release-model-symlink' : 'background-download',
    networkCapturePath: networkLog
  }
  writeFileSync(
    join(artifacts, 'start-button-real-env.json'),
    `${JSON.stringify(environmentEvidence, null, 2)}\n`
  )
  app = await electron.launch({
    args: [
      `--user-data-dir=${userData}`,
      `--log-net-log=${networkLog}`,
      '--lang=ja-JP',
      join(root, 'out/main/index.js')
    ],
    env: runtimeEnv
  })
  // キャプチャ・STTのどの境界まで届いたかを、失敗時も捨てない。
  app.process().stdout?.on('data', (chunk) => process.stdout.write(chunk))
  app.process().stderr?.on('data', (chunk) => process.stderr.write(chunk))
  const page = await app.firstWindow({ timeout: 30_000 })
  await completeSetup(page)

  const start = page.getByRole('button', { name: '● 開始', exact: true })
  await start.click()
  await page.getByRole('button', { name: '■ 停止', exact: true }).waitFor({ timeout: 10_000 })
  await page.getByText(/聞き取り中です/u).waitFor({ timeout: 5_000 })
  // S47: 録音は既定オフ(明示オプトイン)。remote.wav/mic.wavの検査は本物のUIトグルを通す
  const recSwitch = page.getByRole('switch', { name: /録音/u })
  await recSwitch.click()
  if ((await recSwitch.getAttribute('aria-checked')) !== 'true') {
    throw new Error('recording opt-in switch did not turn on')
  }

  let transcriptFound = false
  for (let attempt = 1; attempt <= 2 && !transcriptFound; attempt++) {
    console.log(`[runtime-audio] playback ${attempt}`)
    execFileSync('/usr/bin/afplay', [speechAiff], { stdio: 'ignore' })
    transcriptFound = await waitForTranscript(page, 35_000)
  }
  if (!transcriptFound) {
    const status = await page.evaluate(() => (window as Window & {
      cockpit?: { getStatus: () => Promise<unknown> }
    }).cockpit?.getStatus())
    const visibleRows = await page.locator('.segment').allInnerTexts()
    throw new Error(
      `real system audio did not reach the visible transcript; status=${JSON.stringify(status)} rowCount=${visibleRows.length}`
    )
  }
  const playedPhraseRows = (await page.locator('.segment.final').allInnerTexts()).filter(
    containsPlayedPhrase
  )
  if (playedPhraseRows.length !== 1) {
    throw new Error(`played phrase must appear exactly once; got ${playedPhraseRows.length}`)
  }

  await page.screenshot({ path: join(artifacts, 'start-button-real-transcript.png') })
  await page.getByRole('button', { name: '■ 停止', exact: true }).click()
  await page.getByRole('button', { name: '● 開始', exact: true }).waitFor({ timeout: 15_000 })

  const sessionsRoot = join(userData, 'sessions')
  const sessions = existsSync(sessionsRoot)
    ? readdirSync(sessionsRoot).filter((name) => name.startsWith('meeting-')).sort()
    : []
  const latest = sessions.at(-1)
  if (!latest) throw new Error('no durable meeting session was written')
  const sessionDir = join(sessionsRoot, latest)
  const remoteWav = join(sessionDir, 'audio', 'remote.wav')
  const micWav = join(sessionDir, 'audio', 'mic.wav')
  const segmentsPath = join(sessionDir, 'segments.jsonl')
  if (!existsSync(remoteWav) || statSync(remoteWav).size <= 44) {
    throw new Error('remote.wav was not recorded from the system tap')
  }
  if (!existsSync(micWav) || statSync(micWav).size <= 44) {
    throw new Error('mic.wav was not recorded from the real microphone session')
  }
  if (!existsSync(segmentsPath) || !containsPlayedPhrase(readFileSync(segmentsPath, 'utf8'))) {
    throw new Error('durable segments do not contain the played phrase')
  }
  const savedHistory = page.locator('.session-group .session-row')
  await savedHistory.first().waitFor({ timeout: 10_000 })
  const historyCount = await savedHistory.count()
  if (historyCount < 1) throw new Error('stopped meeting did not appear in history')

  console.log(JSON.stringify({
    ok: true,
    transcript: 'visible',
    remoteWavBytes: statSync(remoteWav).size,
    micWavBytes: statSync(micWav).size,
    durableSegments: true,
    historyCount,
    fixtureEnvCount: 0,
    environmentEvidence: join(artifacts, 'start-button-real-env.json'),
    screenshot: join(artifacts, 'start-button-real-transcript.png')
  }))

  if (leaveOpen) {
    await app.close()
    app = null
    const electronBin = join(
      root,
      'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'
    )
    const child = spawn(
      electronBin,
      [
        `--user-data-dir=${userData}`,
        `--remote-debugging-port=${debugPort}`,
        '--lang=ja-JP',
        join(root, 'out/main/index.js')
      ],
      { env: runtimeEnv, detached: true, stdio: 'ignore' }
    )
    child.unref()
    await waitForVisibleApp(debugPort, 20_000)
    preserveUserData = true
    console.log(JSON.stringify({ leaveOpen: true, pid: child.pid, debugPort, userData }))
    // S42-4(AP-33): 放置した検証インスタンスをユーザーが本物と誤認した実地事故(2026-08-23)。
    // leave-openを使ったら、検証が終わり次第このpidを必ずkillすること。
    console.log(
      `⚠ leave-open: 検証インスタンス(pid=${child.pid})が使い捨てuserDataで動き続けています。` +
        `検証終了時に必ず kill ${child.pid} すること(放置するとユーザーが本物と誤認する)`
    )
  }
}

async function waitForVisibleApp(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
        signal: AbortSignal.timeout(1_000)
      })
      const pages = (await response.json()) as Array<{ type?: string }>
      if (pages.some((page) => page.type === 'page')) return
    } catch {
      // detached Electronの起動完了を待つ。
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`detached app did not expose a renderer on ${port}`)
}

async function completeSetup(page: Page): Promise<void> {
  const setup = page.locator('[data-language-shared-root="setup"]')
  const header = page.locator('[data-language-shared-root="header"]')
  await Promise.race([
    setup.waitFor({ timeout: 30_000 }),
    header.waitFor({ timeout: 30_000 })
  ])
  // Language Settings V2 has no mandatory first-run wizard. Keep the legacy
  // branch so this real-audio smoke still diagnoses older persisted profiles.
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
    // partial表示だけで停止すると、永続ログに確定行が無いまま会議を閉じる。
    // 実運用の「画面反映+保存」を同時に証明するためfinal行を待つ。
    const text = await page.locator('.segment.final').allInnerTexts().then((rows) => rows.join('\n'))
    if (containsPlayedPhrase(text)) return true
    await page.waitForTimeout(500)
  }
  return false
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await app?.close().catch(() => undefined)
    if (!preserveUserData) rmSync(userData, { recursive: true, force: true })
  })
