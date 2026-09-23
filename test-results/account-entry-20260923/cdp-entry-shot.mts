// Screenshots the signed-in entry and its popover only when no sheet is open (never closes the owner's sheet).
import { chromium } from '@playwright/test'
import { join } from 'node:path'
void (async () => {
  const out = join(process.cwd(), 'test-results/account-entry-20260923/staging')
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith('renderer/index.html'))!
  if (await page.locator('.billing-sheet-backdrop, [role=dialog][aria-modal=true]').count()) { console.log('sheet-open'); await browser.close().catch(() => undefined); return }
  await page.screenshot({ path: join(out, '2-signed-in-idle.png') })
  await page.locator('[data-account-entry]').click(); await page.waitForTimeout(500)
  await page.screenshot({ path: join(out, '3-signed-in-popover.png') })
  await page.keyboard.press('Escape')
  console.log('captured')
  await browser.close().catch(() => undefined)
})()
