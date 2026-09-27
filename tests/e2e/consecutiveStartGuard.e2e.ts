import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveVirtualMicName } from '../../src/shared/virtualMic'

/**
 * AP-128 / S4-7 実アプリ受け入れ(2026-09-27 owner 実地の再現)。
 * 自分=相手=日本語のまま逐次通訳を押しても、録らず・入力を切り替えず、理由と直し方を出す。
 * 発話アシストの中で相手の言語を選ぶと、同じ窓から逐次通訳が始まり、取消で実マイクへ戻る。
 *
 * 分離: 一時 userData(導入済みアプリの設定・履歴・単一起動ロックに触れない)、端末内処理、APIキーなし。
 * 実行: compile(out/)後、導入済みアプリが通訳中でない状態で
 *   npx playwright test --config playwright.standalone.config.ts consecutiveStartGuard
 */
test('AP-128 同じ言語で押しても録らず理由を出し、発話アシストで相手の言語を選ぶと逐次通訳が始まる', async () => {
  test.setTimeout(180_000)
  const root = process.cwd()
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'jido-consecutive-guard-')))
  const evidence = join(root, 'test-results/consecutive-start-guard')
  mkdirSync(evidence, { recursive: true })
  writeFileSync(join(profile, '.env'), '')
  writeFileSync(join(profile, 'settings.json'), JSON.stringify({ processingMode: 'local', uiLanguage: 'ja', openaiApiKey: '' }))
  for (const port of [8299]) {
    const probe = createServer()
    await new Promise<void>((resolvePort, reject) => {
      probe.once('error', reject)
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolvePort()))
    })
  }
  const setup = join(root, 'vendor/bin/audio-setup')
  const audioStatus = () => JSON.parse(execFileSync(setup, ['status'], { encoding: 'utf8' })) as {
    defaultInput: string; defaultOutput: string; devices: Array<{ name: string; uid: string }>
  }
  const originalDevices = audioStatus()
  const virtualMic = resolveVirtualMicName(originalDevices.devices.map(device => device.name))
  expect(virtualMic, 'installed virtual microphone').not.toBeNull()
  const virtualUid = originalDevices.devices.find(device => device.name === virtualMic)!.uid
  expect(originalDevices.defaultInput, 'begin from a real microphone route').not.toBe(virtualUid)
  const app = await electron.launch({
    executablePath: join(root, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
    args: [`--user-data-dir=${profile}`, join(root, 'out/main/index.js')],
    env: {
      PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', TMPDIR: process.env.TMPDIR ?? tmpdir(),
      NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local',
      JIDO_VIRTUAL_MIC: virtualMic!, DOTENV_CONFIG_PATH: join(profile, '.env'), OPENAI_API_KEY: ''
    }
  })
  const logs: string[] = []
  app.process().stdout?.on('data', data => logs.push(String(data)))
  app.process().stderr?.on('data', data => logs.push(String(data)))
  const observed: unknown[] = []
  let closed = false
  try {
    expect(await app.evaluate(({ app }) => app.getPath('userData'))).toBe(profile)
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible({ timeout: 60_000 })
    const setPair = (page: Page, otherLanguage: string) => page.evaluate(async (other) => {
      const current = await window.cockpit!.languagePreferencesSnapshot()
      if (!current.ok) throw new Error(current.reason)
      return window.cockpit!.languagePreferencesCommand({ kind: 'set_pair', selfLanguage: 'ja', otherLanguage: other as 'ja',
        expectedRevision: current.snapshot.preferences.revision })
    }, otherLanguage)
    expect(await setPair(main, 'ja')).toMatchObject({ ok: true })
    const sameLanguage = { available: false, reason: 'same_language_pair', action: 'select_other_language' }
    // 押す前に分かる: main は押下時と同じ判定を常時公開する
    await expect.poll(() => main.evaluate(() => window.cockpit!.getStatus().then(status => status.consecutiveGuard)))
      .toEqual(sameLanguage)
    // キー相当の押下(ショートカットと同じ speak.onHotkeyTap): 録らず、入力も切り替えず、理由を結果に載せる
    await main.evaluate(() => window.cockpit!.speakPtt('tap'))
    await expect.poll(() => main.evaluate(() => window.cockpit!.getSpeakState()))
      .toEqual({ phase: 'idle', terminal: { kind: 'not_started', guard: sameLanguage } })
    expect(audioStatus().defaultInput).toBe(originalDevices.defaultInput)

    await main.evaluate(() => window.cockpit!.speakAssistShow())
    await expect.poll(() => app.windows().some(page => page.url().includes('surface=speak-assist'))).toBe(true)
    const assist = app.windows().find(page => page.url().includes('surface=speak-assist'))!
    await expect(assist.getByText('相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。')).toBeVisible()
    await expect(assist.getByText(/もう一度お話しください/u)).toHaveCount(0)
    const interpret = assist.locator('button.interpret-btn')
    await expect(interpret).toBeDisabled()
    await assist.screenshot({ path: join(evidence, '1-same-language.png') })

    // 発話アシストの中で直す(本体を開かない)
    await assist.getByRole('combobox', { name: '相手の言語' }).selectOption('en')
    await expect.poll(() => main.evaluate(() => window.cockpit!.languagePreferencesSnapshot()))
      .toMatchObject({ ok: true, snapshot: { pending: false, preferences: { selfLanguage: 'ja', otherLanguage: 'en' } } })
    await expect.poll(() => main.evaluate(() => window.cockpit!.getStatus().then(status => status.consecutiveGuard)))
      .toEqual({ available: true })
    await expect(interpret).toBeEnabled()
    // 前提が変わったので、古い拒否の結果は消えている
    await expect(assist.getByRole('status')).toHaveText('待機中')
    await expect.poll(() => main.evaluate(() => window.cockpit!.getSpeakState())).toEqual({ phase: 'idle' })
    await assist.screenshot({ path: join(evidence, '2-ready.png') })

    await expect.poll(() => main.evaluate(() => window.cockpit!.localTranslationReadiness({ source: 'ja', target: 'en' })),
      { timeout: 30_000 }).toMatchObject({ ok: true, readiness: 'installed' })
    await interpret.click()
    await expect.poll(async () => {
      const value = await main.evaluate(() => window.cockpit!.getSpeakState())
      observed.push({ at: Date.now(), value })
      return value.phase
    }, { timeout: 30_000, intervals: [50] }).toBe('recording')
    expect(audioStatus().defaultInput, 'consecutive recording routes the meeting input to the virtual mic').toBe(virtualUid)
    await expect(assist.getByRole('status')).toContainText('聞いています')
    await assist.screenshot({ path: join(evidence, '3-recording.png') })

    await assist.getByRole('button', { name: '発話を取り消す' }).click()
    await expect.poll(() => main.evaluate(() => window.cockpit!.getSpeakState()))
      .toEqual({ phase: 'idle', terminal: { kind: 'cancelled' } })
    await expect.poll(() => audioStatus().defaultInput).toBe(originalDevices.defaultInput)
    await app.close(); closed = true
    await expect.poll(() => audioStatus().defaultInput).toBe(originalDevices.defaultInput)
    writeFileSync(join(evidence, 'result.json'), JSON.stringify({ profile, observed, originalDevices, finalDevices: audioStatus() }, null, 2))
  } finally {
    if (!closed) await app.close().catch(error => logs.push(`close: ${String(error)}`))
    writeFileSync(join(evidence, 'app.log'), logs.join(''))
    if (audioStatus().defaultInput !== originalDevices.defaultInput) {
      execFileSync(setup, ['set-default-input', originalDevices.defaultInput])
    }
  }
})
