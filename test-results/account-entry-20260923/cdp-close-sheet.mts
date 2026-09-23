// Closes the plans sheet with Escape (UI only; the purchase watch is main-owned and keeps running).
import { chromium } from '@playwright/test'
void (async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith('renderer/index.html'))!
  await page.locator('[data-billing-shared-root]').first().focus().catch(() => undefined)
  await page.keyboard.press('Escape'); await page.waitForTimeout(600)
  console.log('sheets:', await page.locator('.billing-sheet-backdrop, [role=dialog][aria-modal=true]').count())
  await browser.close().catch(() => undefined)
})()
