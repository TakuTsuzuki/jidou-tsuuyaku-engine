import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IPC } from '../../src/shared/ipc'

// Native synthetic output is generated first by verify-live-minutes-quality-local.ts.
test('S49 summaries, sources and unavailable status in the actual minutes panel', async () => {
  const fixture = JSON.parse(readFileSync('/tmp/live-minutes-quality-native.json', 'utf8'))
  expect(fixture.syntheticSource).toBe(true)
  const app = await electron.launch({ args: [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'jido-minutes-'))}`, join(process.cwd(), 'out/main/index.js')], env: { ...process.env, NODE_ENV: 'test', JIDO_E2E: '1', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_MIC: 'off', JIDO_PROCESSING_MODE: 'local' } })
  try {
    const main = await app.firstWindow()
    await expect(main.locator('.cockpit')).toBeVisible()
    const native = await app.browserWindow(main)
    mkdirSync('test-results/live-minutes', { recursive: true })
    for (const language of ['ja', 'en']) {
      await native.evaluate((window, language) => {
        window.setSize(1440, 900)
        window.webContents.send('settings:ui-language-changed', language)
      }, language)
      await expect(main.locator('.minutes-panel h2')).toHaveText(language === 'ja' ? 'リアルタイム議事録' : 'Live minutes')
      // Language changes re-subscribe and pull main's snapshot. Finish that lifecycle before injecting the fixture.
      await main.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
      await main.evaluate(() => window.cockpit!.getLiveMinutes())
      await native.evaluate((window, { live, channel }) => window.webContents.send(channel, live), { live: fixture.live, channel: IPC.M2R.LIVE_MINUTES })
      await expect(main.locator('.minutes-topic-title').first()).toBeVisible()
      const sources = main.locator('.minutes-sources').first()
      await expect(sources).not.toHaveAttribute('open')
      await sources.locator('summary').click()
      await expect(sources).toHaveAttribute('open', '')
      await expect(sources.locator('blockquote').first()).toBeVisible()
      await sources.locator('summary').click()
      for (const colorScheme of ['light', 'dark'] as const) {
        await main.emulateMedia({ colorScheme })
        await main.locator('.minutes-panel').screenshot({ path: `test-results/live-minutes/${language}-${colorScheme}.png` })
      }
      await native.evaluate((window, { live, channel }) => window.webContents.send(channel, { ...live, unavailableSourceCount: 1 }), { live: fixture.live, channel: IPC.M2R.LIVE_MINUTES })
      await expect(main.locator('.minutes-status')).toBeVisible()
      expect(await main.locator('.current-issue').innerText()).not.toContain('未要約')
    }
  } finally { await app.close() }
})
