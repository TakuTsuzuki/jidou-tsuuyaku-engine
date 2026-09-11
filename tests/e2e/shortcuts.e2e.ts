import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UI_LANGUAGES, uiText } from '../../src/shared/uiLanguage'

test('S60-8/9 recorder, persistence, isolated windows and Core12 layouts', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'jido-shortcuts-'))
  const launch = (background = false) => electron.launch({
    args: [`--user-data-dir=${userData}`, join(process.cwd(), 'out/main/index.js'), ...(background ? ['--jido-background'] : [])],
    env: { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local' }
  })
  let app = await launch()
  const output = `test-results/shortcuts/${process.env.JIDO_EDITION ?? 'personal'}`
  mkdirSync(output, { recursive: true })
  try {
    let main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    await main.getByRole('button', { name: '設定', exact: true }).click()
    await main.getByRole('button', { name: 'ショートカット', exact: true }).click()
    await expect(main.locator('.shortcut-row')).toHaveCount(4)
    await main.getByRole('button', { name: '会議の開始・停止を変更', exact: true }).click()
    // A key held while the recorder is active must not start a meeting.
    await main.keyboard.down('Control'); await main.keyboard.down('Alt'); await main.keyboard.down('Shift'); await main.keyboard.down('Meta')
    await main.keyboard.down('F12')
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    await expect(main.getByRole('button', { name: '保存', exact: true })).toHaveCount(0)
    await main.keyboard.up('F12'); await main.keyboard.up('Meta'); await main.keyboard.up('Shift'); await main.keyboard.up('Alt'); await main.keyboard.up('Control')
    await main.getByRole('button', { name: '保存', exact: true }).click()
    await expect.poll(async () => (await main.evaluate(() => window.cockpit!.getShortcuts())).availability.meeting).toBe('ready')
    const saved = (await main.evaluate(() => window.cockpit!.getShortcuts())).bindings.meeting
    const duplicate = await main.evaluate(binding => window.cockpit!.setShortcut('cancel', binding), saved)
    expect(duplicate).toMatchObject({ ok: false, reason: 'duplicate', conflict: 'meeting' })
    const rejected = await main.evaluate(() => window.cockpit!.setShortcut('meeting', { kind: 'key', code: 'KeyQ', modifiers: ['command'] }))
    expect(rejected).toMatchObject({ ok: false, reason: 'reserved' })
    expect(rejected.snapshot.bindings.meeting).toEqual(saved)
    await main.getByRole('button', { name: '発話アシストを開く', exact: true }).click()
    await expect.poll(() => app.windows().some(window => window.url().includes('surface=speak-assist'))).toBe(true)
    const assist = app.windows().find(window => window.url().includes('surface=speak-assist'))!
    await expect(assist.locator('.speaking-assist')).toBeVisible()
    await expect(assist.getByText('自動通訳くん', { exact: true })).toBeVisible()
    const nativeAssist = await app.browserWindow(assist)
    expect(await nativeAssist.evaluate(window => window.isFocused())).toBe(false)
    expect((await assist.evaluate(() => window.speakingAssist!.getStatus())).listening).toBe(false)
    expect(await assist.evaluate(() => typeof window.cockpit)).toBe('undefined')
    await main.evaluate(() => window.cockpit!.captionToggle())
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    const nativeMain = await app.browserWindow(main)
    for (const language of UI_LANGUAGES) {
      await main.evaluate(language => window.cockpit!.saveSettings({ uiLanguage: language }), language)
      await expect(assist.getByText(uiText(language, '発話アシスト', 'Speaking Assist'), { exact: true })).toBeVisible()
      expect(await assist.locator('html').getAttribute('dir')).toBe(language === 'ar' ? 'rtl' : 'ltr')
      for (const [page, native, surface] of [[main, nativeMain, 'settings'], [assist, nativeAssist, 'assist']] as const) {
        await native.evaluate(window => window.webContents.setZoomFactor(2))
        const scope = surface === 'settings' ? page.locator('.shortcut-settings') : page.locator('.speaking-assist')
        const buttons = await scope.getByRole('button').all()
        expect(buttons.length, `${language}/${surface} has controls`).toBeGreaterThan(0)
        for (const button of buttons) {
          if (!await button.isEnabled()) continue
          await button.focus()
          expect(await button.evaluate(element => {
            const rect = element.getBoundingClientRect()
            return rect.width > 0 && rect.left >= -1 && rect.right <= innerWidth + 1
          }), `${language}/${surface} button fits horizontally`).toBe(true)
        }
        const png = await native.evaluate(async window => (await window.webContents.capturePage()).toPNG().toString('base64'))
        writeFileSync(`${output}/${language}-${surface}-200.png`, Buffer.from(png, 'base64'))
        await native.evaluate(window => window.webContents.setZoomFactor(1))
      }
    }
    await main.close()
    await expect(assist.locator('.speaking-assist')).toBeVisible()
    expect((await assist.evaluate(() => window.speakingAssist!.getStatus())).listening).toBe(false)
    await assist.evaluate(() => window.speakingAssist!.openMain())
    await expect.poll(() => app.windows().some(window => !new URL(window.url()).searchParams.has('surface'))).toBe(true)
    await app.close()
    app = await launch(); main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    await expect.poll(async () => (await main.evaluate(() => window.cockpit!.getShortcuts())).availability.meeting).toBe('ready')
    expect((await main.evaluate(() => window.cockpit!.getShortcuts())).bindings.meeting).toEqual(saved)
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    await app.close()
    app = await launch(true)
    await expect.poll(() => app.evaluate(({ app }) => app.listenerCount('activate'))).toBeGreaterThan(0)
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().some(window => window.isVisible()))).toBe(false)
    await app.evaluate(({ app }) => { app.emit('activate') })
    main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    expect((await main.evaluate(() => window.cockpit!.getSpeakState())).phase).toBe('idle')
    await expect.poll(async () => (await main.evaluate(() => window.cockpit!.getShortcuts())).availability.meeting).toBe('ready')
  } finally { await app.close() }
})
