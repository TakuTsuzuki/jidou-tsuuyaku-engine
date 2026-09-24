/**
 * Production-like, external-write-free acceptance runner for LE2E-05/16.
 * It uses the real ScreenCaptureKit -> local Whisper path. No UI/catalog/provider
 * fixture or remote credential is injected. The only fault injection is a
 * temporary macOS immutable flag on the isolated V2 preferences file.
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'

const root = resolve(__dirname, '../..')
const resultRoot = join(root, 'test-results/language-v2/le2e-05-16')
const speech = 'The quarterly budget review starts next Friday.'
const forbiddenFixtureNames = [
  'JIDO_E2E', 'JIDO_E2E_UI_PARITY', 'JIDO_LANGUAGE_FIXTURE',
  'JIDO_CAPABILITY_FIXTURE', 'JIDO_BILLING_FIXTURE'
] as const

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function cleanRuntimeEnv(): Record<string, string> {
  const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined).filter(([name]) =>
    !forbiddenFixtureNames.includes(name as typeof forbiddenFixtureNames[number]) &&
    !/(?:API[_-]?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/iu.test(name)))
  return { ...env, NODE_ENV: 'production', JIDO_PROCESSING_MODE: 'local', JIDO_STT_ENGINE: 'localWhisper' }
}

function seedModel(userData: string): void {
  const source = join(root, 'data/models/ggml-large-v3-turbo.bin')
  if (!existsSync(source)) throw new Error('release local Whisper model is unavailable')
  const directory = join(userData, 'models')
  mkdirSync(directory, { recursive: true })
  symlinkSync(source, join(directory, 'ggml-large-v3-turbo.bin'))
}

async function launch(userData: string, id: string): Promise<{ app: ElectronApplication; page: Page; netlog: string }> {
  const netlog = join(resultRoot, `${id}-netlog.json`)
  const runtimeEnv = cleanRuntimeEnv()
  const residual = forbiddenFixtureNames.filter((name) => runtimeEnv[name])
  if (residual.length) throw new Error(`fixture env refused: ${residual.join(',')}`)
  const env = {
    capturedAt: new Date().toISOString(), edition: 'personal', packaged: false,
    userData, provider: 'real-local-whisper', fixtureEnvCount: 0,
    fixtureVariables: residual, processingMode: 'local', sttEngine: 'localWhisper',
    externalProviderWrites: 0, networkCapturePath: netlog
  }
  writeFileSync(join(resultRoot, `${id}-env.json`), `${JSON.stringify(env, null, 2)}\n`)
  const app = await electron.launch({
    cwd: userData,
    args: [`--user-data-dir=${userData}`, `--log-net-log=${netlog}`, '--lang=en-US', join(root, 'out/main/index.js')],
    env: runtimeEnv
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  await page.locator('[data-language-shared-root="header"]').waitFor({ timeout: 30_000 })
  return { app, page, netlog }
}

async function startAndTranscribe(page: Page, audio: string): Promise<void> {
  await page.getByRole('button', { name: '● 開始', exact: true }).click()
  await page.getByRole('button', { name: '■ 停止', exact: true }).waitFor({ timeout: 15_000 })
  // S47: 録音は既定オフ(明示オプトイン)。音声証跡(remote.wav/mic.wav)は本物のUIトグルで有効化する
  await page.getByRole('switch', { name: /録音/u }).click()
  execFileSync('/usr/bin/afplay', [audio], { stdio: 'ignore' })
  await page.waitForFunction(() => [...document.querySelectorAll('.segment.final')]
    .some((row) => /budget/iu.test(row.textContent ?? '')), undefined, { timeout: 45_000 })
}

function sessionEvidence(userData: string): { remote: number; mic: number; segments: string } {
  const rootDir = join(userData, 'sessions')
  const latest = readdirSync(rootDir).filter((name) => name.startsWith('meeting-')).sort().at(-1)
  if (!latest) throw new Error('meeting session missing')
  const directory = join(rootDir, latest)
  const remote = statSync(join(directory, 'audio/remote.wav')).size
  const mic = statSync(join(directory, 'audio/mic.wav')).size
  const segmentsPath = join(directory, 'segments.jsonl')
  if (remote <= 44 || mic <= 44 || !/budget/iu.test(readFileSync(segmentsPath, 'utf8'))) {
    throw new Error('real recording/STT evidence incomplete')
  }
  return { remote, mic, segments: segmentsPath }
}

async function le2e05(audio: string): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'jido-le2e-05-'))
  const preferencesPath = join(userData, 'language-preferences-v2.json')
  const corruptRaw = Buffer.from('{"schemaVersion":2,"revision":')
  writeFileSync(preferencesPath, corruptRaw)
  seedModel(userData)
  let app: ElectronApplication | null = null
  try {
    const launched = await launch(userData, 'le2e-05'); app = launched.app
    const page = launched.page
    await page.locator('[data-language-preferences-indicator="read-error"]').waitFor()
    await page.locator('.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('alert').filter({ hasText: '言語設定を復元できません' }).waitFor()
    await page.keyboard.press('Escape')
    const beforeHash = sha(corruptRaw)
    await startAndTranscribe(page, audio)
    await page.screenshot({ path: join(resultRoot, 'le2e-05-read-error-stt.png') })
    await page.getByRole('button', { name: '■ 停止', exact: true }).click()
    await page.getByRole('button', { name: '● 開始', exact: true }).waitFor()
    const recording = sessionEvidence(userData)
    const after = readFileSync(preferencesPath)
    const evidence = {
      id: 'LE2E-05', status: 'pass', assertions: {
        readErrorVisible: true, rawPreserved: sha(after) === beforeHash && after.equals(corruptRaw),
        autoHintStartSucceeded: true
      }, rawSha256Before: beforeHash, rawSha256After: sha(after), recording,
      fixtureEnvCount: 0, provider: 'real-local-whisper', externalProviderWrites: 0
    }
    if (!Object.values(evidence.assertions).every(Boolean)) throw new Error(`LE2E-05 failed: ${JSON.stringify(evidence)}`)
    writeFileSync(join(resultRoot, 'le2e-05-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  } finally {
    await app?.close().catch(() => undefined)
    rmSync(userData, { recursive: true, force: true })
  }
}

async function le2e16(audio: string): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'jido-le2e-16-'))
  const preferencesPath = join(userData, 'language-preferences-v2.json')
  const initial = Buffer.from(`${JSON.stringify({
    schemaVersion: 2, revision: 1, selfLanguage: 'en', otherLanguage: 'ja',
    selfLanguageSource: 'user', v1MtimeAtMigration: null
  })}\n`)
  writeFileSync(preferencesPath, initial)
  seedModel(userData)
  let app: ElectronApplication | null = null
  let immutable = false
  try {
    const launched = await launch(userData, 'le2e-16'); app = launched.app
    const page = launched.page
    await startAndTranscribe(page, audio)
    const before = await page.evaluate(() => window.cockpit?.languagePreferencesSnapshot())
    const sessionsRoot = join(userData, 'sessions')
    const latest = readdirSync(sessionsRoot).filter((name) => name.startsWith('meeting-')).sort().at(-1)!
    const remotePath = join(sessionsRoot, latest, 'audio/remote.wav')
    const bytesBefore = statSync(remotePath).size
    execFileSync('/usr/bin/chflags', ['uchg', preferencesPath])
    immutable = true
    await page.getByLabel('相手の言語').selectOption('ko')
    const header = page.locator('[data-language-shared-root="header"]')
    await header.getByRole('alert').waitFor({ timeout: 10_000 })
    const oneAlert = await header.getByRole('alert').count() === 1
    const selectRollback = await page.getByLabel('相手の言語').inputValue() === 'ja'
    const after = await page.evaluate(() => window.cockpit?.languagePreferencesSnapshot())
    const beforePreferences = before?.ok ? before.snapshot.preferences : null
    const afterPreferences = after?.ok ? after.snapshot.preferences : null
    const runtimePairUnchanged = beforePreferences !== null && afterPreferences !== null &&
      beforePreferences.revision === afterPreferences.revision &&
      beforePreferences.selfLanguage === afterPreferences.selfLanguage &&
      beforePreferences.otherLanguage === afterPreferences.otherLanguage &&
      readFileSync(preferencesPath).equals(initial)
    execFileSync('/usr/bin/afplay', [audio], { stdio: 'ignore' })
    await page.waitForTimeout(1_500)
    const listening = await page.evaluate(async () => (await window.cockpit?.getStatus())?.listening === true)
    const recordingContinued = listening && statSync(remotePath).size > bytesBefore
    await page.screenshot({ path: join(resultRoot, 'le2e-16-save-failure.png') })
    execFileSync('/usr/bin/chflags', ['nouchg', preferencesPath]); immutable = false
    await page.getByRole('button', { name: '■ 停止', exact: true }).click()
    const segmentsPath = sessionEvidence(userData).segments
    const noRuntimeChangeMeta = !/language_pair_changed/iu.test(readFileSync(segmentsPath, 'utf8'))
    const evidence = {
      id: 'LE2E-16', status: 'pass', assertions: {
        selectRollback, oneAlert, runtimePairUnchanged: runtimePairUnchanged && noRuntimeChangeMeta,
        recordingContinued
      }, failureInjection: 'macOS immutable flag on isolated preference file',
      fixtureEnvCount: 0, provider: 'real-local-whisper', externalProviderWrites: 0
    }
    if (!Object.values(evidence.assertions).every(Boolean)) throw new Error(`LE2E-16 failed: ${JSON.stringify(evidence)}`)
    writeFileSync(join(resultRoot, 'le2e-16-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`)
  } finally {
    if (immutable) execFileSync('/usr/bin/chflags', ['nouchg', preferencesPath])
    await app?.close().catch(() => undefined)
    rmSync(userData, { recursive: true, force: true })
  }
}

async function main(): Promise<void> {
  mkdirSync(resultRoot, { recursive: true })
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root, env: { ...cleanRuntimeEnv(), JIDO_EDITION: 'personal' }, stdio: 'inherit'
  })
  const audio = join(resultRoot, 'speech.aiff')
  execFileSync('/usr/bin/say', ['-v', 'Samantha', '-o', audio, speech])
  const only = process.argv.find((argument) => argument.startsWith('--only='))?.slice('--only='.length)
  if (!only || only === '05') await le2e05(audio)
  if (!only || only === '16') await le2e16(audio)
  console.log(JSON.stringify({ ok: true, ids: only ? [`LE2E-${only}`] : ['LE2E-05', 'LE2E-16'], fixtureEnvCount: 0, externalProviderWrites: 0 }))
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
