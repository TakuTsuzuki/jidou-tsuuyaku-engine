import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Build the selected edition first. Uses the existing I/O-free UI parity fixture.
test('S60-6 activity survives closing main, does not focus, and stops the session', async () => {
  const app = await electron.launch({
    args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'jido-activity-'))}`, join(process.cwd(), 'out/main/index.js')],
    env: { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local' }
  })
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    expect((await main.evaluate(() => window.cockpit!.listenStart())).recordingEnabled).toBe(false)
    await expect.poll(() => app.windows().some(page => page.url().includes('surface=activity'))).toBe(true)
    const bar = app.windows().find(page => page.url().includes('surface=activity'))!
    await expect(bar.locator('.meeting-activity')).toBeVisible()
    const native = await app.browserWindow(bar)
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    expect(await native.evaluate(window => window.isFocused())).toBe(false)
    expect(await native.evaluate(window => window.isAlwaysOnTop())).toBe(true)
    // Real window, synthetic display level: no microphone or meeting content.
    for (const language of ['ja', 'en']) {
      await native.evaluate((window, language) => {
        window.webContents.send('settings:ui-language-changed', language)
        window.webContents.send('meeting:activity', { active: true, level: .7 })
      }, language)
      await expect(bar.getByText(language === 'ja' ? '議事録中' : 'Capturing')).toBeVisible()
      await expect(bar.locator('.activity-collapse')).toHaveAccessibleName(language === 'ja' ? 'バーを折りたたむ' : 'Collapse bar')
      await expect(bar.locator('.activity-stop')).toHaveAccessibleName(language === 'ja' ? '議事録を終了' : 'Stop meeting capture')
      await expect(bar.locator('.activity-open')).toHaveAttribute('title', language === 'ja' ? '議事録中 — 本体を開く' : 'Capturing — open main window')
      await bar.locator('.activity-collapse').click()
      await expect(bar.locator('.activity-collapsed')).toHaveAccessibleName(language === 'ja' ? '議事録中 — バーを開く' : 'Capturing — expand bar')
      await bar.locator('.activity-collapsed').click()
      await expect(bar.locator('.activity-stop')).toBeVisible()
      for (const colorScheme of ['light', 'dark'] as const) {
        await bar.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
        mkdirSync('test-results/meeting-activity', { recursive: true })
        await bar.screenshot({ path: `test-results/meeting-activity/${language}-${colorScheme}.png` })
      }
    }
    await bar.locator('.activity-collapse').click()
    await expect(bar.locator('.activity-collapsed')).toBeVisible()
    await expect.poll(() => native.evaluate(window => window.getBounds().width)).toBe(64)
    expect((await main.evaluate(() => window.cockpit!.getStatus())).listening).toBe(true)
    await bar.screenshot({ path: 'test-results/meeting-activity/collapsed.png' })
    await bar.locator('.activity-collapsed').click()
    await expect(bar.locator('.activity-stop')).toBeVisible()
    await expect.poll(() => native.evaluate(window => window.getBounds().width)).toBe(180)
    // Collapse again, then end from main: the next meeting must start expanded.
    await bar.locator('.activity-collapse').click()
    await expect(bar.locator('.activity-collapsed')).toBeVisible()
    await main.evaluate(() => window.cockpit!.listenStop())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    await main.evaluate(() => window.cockpit!.listenStart())
    await expect(bar.locator('.activity-stop')).toBeVisible()
    await expect.poll(() => native.evaluate(window => window.getBounds().width)).toBe(180)
    await main.close()
    expect(await native.evaluate(window => window.isVisible())).toBe(true)
    await bar.locator('.activity-stop').click()
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
    await app.evaluate(({ app }) => app.emit('activate'))
    await expect.poll(() => app.windows().some(page => page.url().includes('index.html') && !page.url().includes('surface=activity'))).toBe(true)
    const restored = app.windows().find(page => !page.url().includes('surface=activity'))!
    await expect(restored.locator('.cockpit')).toBeVisible()
    expect((await restored.evaluate(() => window.cockpit!.getStatus())).listening).toBe(false)
    await restored.evaluate(() => window.cockpit!.listenStart())
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(true)
    await expect(bar.locator('.activity-stop')).toBeEnabled()
    await bar.locator('.activity-stop').click()
    await expect.poll(() => native.evaluate(window => window.isVisible())).toBe(false)
  } finally { await app.close() }
})
