import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UI_LANGUAGES, uiText } from '../../src/shared/uiLanguage'

// Existing I/O-free fixture: no microphone, meeting content, native audio, or cloud calls.
test('S60-6 corner reminder follows capture and settings, then restores the closed main window', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'jido-corner-'))
  const env = { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1',
    JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local' }
  const launch = () => electron.launch({ args: [`--user-data-dir=${profile}`, join(process.cwd(), 'out/main/index.js')], env })
  let app = await launch()
  const evidence = `test-results/meeting-corner/${process.env.JIDO_EDITION ?? 'personal'}`
  mkdirSync(evidence, { recursive: true })
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    expect((await main.evaluate(() => window.cockpit!.getSettings())).showMeetingIndicator).toBe(true)
    expect((await main.evaluate(() => window.cockpit!.listenStart())).recordingEnabled).toBe(false)
    await expect.poll(() => app.windows().some(page => page.url().includes('surface=activity'))).toBe(true)
    const indicator = app.windows().find(page => page.url().includes('surface=activity'))!
    const native = await app.browserWindow(indicator)
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    expect(await native.evaluate(window => window.isFocused())).toBe(false)
    expect(await native.evaluate(window => window.isAlwaysOnTop())).toBe(true)
    const bounds = await native.evaluate(window => window.getBounds())
    const area = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea, bounds)
    expect(bounds).toEqual({ x: area.x + area.width - 52, y: area.y + area.height - 52, width: 36, height: 36 })
    // Localization and Settings persist through the real IPC. No state injection into the indicator.
    for (const language of UI_LANGUAGES) {
      await main.evaluate(language => window.cockpit!.saveSettings({ uiLanguage: language }), language)
      await expect(indicator.getByRole('button')).toHaveAccessibleName(uiText(language, '議事録中 — 本体を開く', 'Capturing — open main window'))
      await main.locator('.settings-btn').click()
      const toggle = main.getByRole('switch', { name: uiText(language, '会議中のインジケーター', 'Meeting indicator'), exact: true })
      await expect(toggle).toBeChecked()
      for (const colorScheme of ['light', 'dark'] as const) {
        await main.emulateMedia({ colorScheme })
        await main.locator('.settings-modal').screenshot({ path: `${evidence}/${language}-settings-${colorScheme}.png` })
      }
      if (language === 'ja') {
        await toggle.uncheck()
        await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
        expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
        await toggle.check()
        await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
      }
      await main.keyboard.press('Escape')
      await expect(main.locator('.settings-modal')).toHaveCount(0)
    }
    for (const reducedMotion of ['reduce', 'no-preference'] as const) {
      await indicator.emulateMedia({ reducedMotion })
      expect(await indicator.locator('.activity-orbit').evaluate(el => getComputedStyle(el).animationName))
        .toBe(reducedMotion === 'reduce' ? 'none' : 'activity-orbit')
    }
    await indicator.screenshot({ path: `${evidence}/indicator.png` })
    await main.close()
    expect(await native.evaluate(window => window.isVisible())).toBe(true)
    // Keyboard activation returns to the existing session, with its Stop control available.
    await indicator.getByRole('button').focus()
    await indicator.keyboard.press('Enter')
    await expect.poll(() => app.windows().some(page => !page.url().includes('surface=activity'))).toBe(true)
    const restored = app.windows().find(page => !page.url().includes('surface=activity'))!
    await expect(restored.locator('.cockpit')).toBeVisible()
    expect((await restored.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
    await restored.evaluate(() => window.cockpit!.listenStop())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    await restored.evaluate(() => window.cockpit!.listenStart())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    await restored.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: false }))
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    await app.close()
    app = await launch()
    const restarted = await app.firstWindow()
    await expect(restarted.locator('.cockpit')).toBeVisible()
    expect((await restarted.evaluate(() => window.cockpit!.getSettings())).showMeetingIndicator).toBe(false)
    await restarted.evaluate(() => window.cockpit!.listenStart())
    // Hidden from startup: no native indicator needs to be constructed at all.
    expect(app.windows().some(page => page.url().includes('surface=activity'))).toBe(false)
    await restarted.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: true }))
    await expect.poll(() => app.windows().some(page => page.url().includes('surface=activity'))).toBe(true)
    await restarted.evaluate(() => window.cockpit!.listenStop())
  } finally { await app.close() }
})
