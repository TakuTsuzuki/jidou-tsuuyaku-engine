import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { UI_LANGUAGES, uiText } from '../../src/shared/uiLanguage'

// Existing I/O-free fixture: no microphone, meeting content, native audio, or cloud calls.
test('S60-6 background reminder hides while the app is in front, shows elapsed time, and ends or restores the meeting', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'jido-corner-'))
  const env = { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1',
    JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local' }
  const launch = () => electron.launch({ args: [`--user-data-dir=${profile}`, join(process.cwd(), 'out/main/index.js')], env })
  let app = await launch()
  const evidence = `test-results/meeting-corner/${process.env.JIDO_EDITION ?? 'personal'}`
  mkdirSync(evidence, { recursive: true })
  const activityPage = () => app.windows().find(page => page.url().includes('surface=activity'))
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    const mainNative = await app.browserWindow(main)
    expect((await main.evaluate(() => window.cockpit!.getSettings())).showMeetingIndicator).toBe(true)
    await mainNative.evaluate(w => { w.show(); w.focus() })
    expect((await main.evaluate(() => window.cockpit!.listenStart())).recordingEnabled).toBe(false)
    // In front: the user already sees the meeting, so no reminder is shown.
    await expect.poll(async () => {
      const page = activityPage()
      return page ? (await app.browserWindow(page)).evaluate(w => w.isVisible()) : false
    }).toBe(false)
    // Behind other windows (here: minimized): the reminder appears without taking focus.
    await mainNative.evaluate(w => w.minimize())
    await expect.poll(() => !!activityPage()).toBe(true)
    const indicator = activityPage()!
    const native = await app.browserWindow(indicator)
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    expect(await native.evaluate(window => window.isFocused())).toBe(false)
    expect(await native.evaluate(window => window.isAlwaysOnTop())).toBe(true)
    const bounds = await native.evaluate(window => window.getBounds())
    const area = await app.evaluate(({ screen }, bounds) => screen.getDisplayMatching(bounds).workArea, bounds)
    expect(bounds).toEqual({ x: area.x + area.width - 252, y: area.y + area.height - 60, width: 236, height: 44 })
    await expect(indicator.locator('.activity-elapsed')).toHaveText(/^\d+:\d{2}$/)
    const first = await indicator.locator('.activity-elapsed').textContent()
    await expect.poll(() => indicator.locator('.activity-elapsed').textContent()).not.toBe(first)
    // Localization through the real IPC; every label fits without truncation.
    for (const language of UI_LANGUAGES) {
      await main.evaluate(language => window.cockpit!.saveSettings({ uiLanguage: language }), language)
      await expect(indicator.getByRole('button', { name: uiText(language, '会議中 — 本体を開く', 'Meeting in progress — open main window'), exact: true })).toBeVisible()
      await expect(indicator.getByRole('button', { name: uiText(language, '会議を終了', 'End meeting'), exact: true })).toBeVisible()
      expect(await indicator.locator('.meeting-activity').evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      await indicator.screenshot({ path: `${evidence}/${language}-indicator.png` })
    }
    await main.evaluate(() => window.cockpit!.saveSettings({ uiLanguage: 'ja' }))
    for (const reducedMotion of ['reduce', 'no-preference'] as const) {
      await indicator.emulateMedia({ reducedMotion })
      expect(await indicator.locator('.activity-dot').evaluate(el => getComputedStyle(el).animationName))
        .toBe(reducedMotion === 'reduce' ? 'none' : 'activity-pulse')
    }
    // The setting still hides it, without changing capture.
    await main.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: false }))
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
    await main.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: true }))
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    // Keyboard activation returns to the existing session; being in front hides the reminder again.
    await indicator.getByRole('button', { name: '会議中 — 本体を開く', exact: true }).focus()
    await indicator.keyboard.press('Enter')
    await expect.poll(() => mainNative.evaluate(w => w.isVisible() && !w.isMinimized())).toBe(true)
    await mainNative.evaluate(w => w.focus())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
    // "End" on the reminder uses the same stop owner as the main window.
    await mainNative.evaluate(w => w.minimize())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    await indicator.getByRole('button', { name: '会議を終了', exact: true }).click()
    await expect.poll(async () => (await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    await main.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: false }))
    await app.close()
    app = await launch()
    const restarted = await app.firstWindow()
    await expect(restarted.locator('.cockpit')).toBeVisible()
    expect((await restarted.evaluate(() => window.cockpit!.getSettings())).showMeetingIndicator).toBe(false)
    await (await app.browserWindow(restarted)).evaluate(w => w.minimize())
    await restarted.evaluate(() => window.cockpit!.listenStart())
    // Hidden from startup: no native indicator needs to be constructed at all.
    await new Promise(done => setTimeout(done, 1_000))
    expect(app.windows().some(page => page.url().includes('surface=activity'))).toBe(false)
    await restarted.evaluate(() => window.cockpit!.saveSettings({ showMeetingIndicator: true }))
    await expect.poll(() => app.windows().some(page => page.url().includes('surface=activity'))).toBe(true)
    await restarted.evaluate(() => window.cockpit!.listenStop())
  } finally { await app.close() }
})
