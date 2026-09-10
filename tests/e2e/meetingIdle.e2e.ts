import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UI_LANGUAGES, uiText } from '../../src/shared/uiLanguage'

// Short test deadlines are confined to the existing I/O-free fixture. No real audio is captured.
test('S60-7 silence warning is independent of the reminder setting and stops a closed-window meeting', async () => {
  const app = await electron.launch({
    args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'jido-idle-'))}`, join(process.cwd(), 'out/main/index.js')],
    env: { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local',
      JIDO_E2E_IDLE_QUIET_MS: '500', JIDO_E2E_IDLE_WARNING_MS: '15000' }
  })
  const evidence = `test-results/meeting-idle/${process.env.JIDO_EDITION ?? 'personal'}`
  mkdirSync(evidence, { recursive: true })
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    await main.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: false }))
    await main.evaluate(() => window.cockpit!.listenStart())
    await expect.poll(() => app.windows().some(p => p.url().includes('surface=activity'))).toBe(true)
    const warning = app.windows().find(p => p.url().includes('surface=activity'))!
    const native = await app.browserWindow(warning)
    await expect(warning.getByRole('alertdialog')).toBeVisible()
    await expect(warning.getByRole('alertdialog')).toHaveAccessibleName(/^自動通訳くん /)
    await expect.poll(() => warning.locator('img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
    expect(await native.evaluate(w => w.isFocused())).toBe(false)
    expect(await native.evaluate(w => w.getBounds().width)).toBe(400)
    for (const language of UI_LANGUAGES) {
      await main.evaluate(language => window.cockpit!.saveSettings({ uiLanguage: language }), language)
      await expect(warning.getByRole('button', { name: uiText(language, '続ける', 'Continue'), exact: true })).toBeVisible()
      await warning.screenshot({ path: `${evidence}/${language}.png` })
      // Real Electron zoom must keep both choices reachable without reducing text size.
      await native.evaluate(w => w.webContents.setZoomFactor(2))
      for (const button of await warning.getByRole('button').all()) {
        await button.focus()
        expect(await button.evaluate(el => {
          const rect = el.getBoundingClientRect()
          return rect.top >= -1 && rect.bottom <= innerHeight + 1 && rect.left >= -1 && rect.right <= innerWidth + 1
        })).toBe(true)
      }
      await warning.screenshot({ path: `${evidence}/${language}-zoom200.png` })
      await native.evaluate(w => w.webContents.setZoomFactor(1))
      // Each click clears this warning and starts a new quiet-period countdown.
      await warning.getByRole('button', { name: uiText(language, '続ける', 'Continue'), exact: true }).click()
      await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(false)
      expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
      await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(true)
      await expect(warning.getByRole('alertdialog')).toBeVisible()
    }
    await main.evaluate(() => window.cockpit!.saveSettings({ uiLanguage: 'ja' }))
    // The ordinary main-window Stop shares the same termination boundary.
    await main.evaluate(() => window.cockpit!.listenStop())
    await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(false)
    await main.evaluate(() => window.cockpit!.listenStart())
    await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(true)
    const oldWarning = await warning.evaluate(() => window.meetingActivity!.getIdleState())
    await warning.getByRole('button', { name: '今すぐ終了', exact: true }).click()
    await expect.poll(async () => (await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(false)
    await main.evaluate(() => window.cockpit!.listenStart())
    // The response to a past warning must not stop the next meeting.
    await warning.evaluate(async id => {
      try { await window.meetingActivity!.respondToIdleWarning(id, 'stop') } catch { /* expected stale response */ }
    }, oldWarning!.id)
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
    await main.close()
    await expect.poll(() => native.evaluate(w => w.isVisible())).toBe(true)
    await expect(warning.getByRole('alertdialog')).toBeVisible()
    await expect.poll(() => native.evaluate(w => w.isVisible()), { timeout: 20_000 }).toBe(false)
    await app.evaluate(({ app }) => app.emit('activate'))
    await expect.poll(() => app.windows().some(p => !p.url().includes('surface=activity'))).toBe(true)
    const restored = app.windows().find(p => !p.url().includes('surface=activity'))!
    await expect(restored.locator('.cockpit')).toBeVisible()
    const status = await restored.evaluate(() => window.cockpit!.getStatus())
    expect(status.listening).toBe(false)
    expect(status.processingState.kind).toBe('local')
  } finally { await app.close() }
})
