// Clicks the account entry and "Sign in with browser" in the running staging window.
import { chromium } from '@playwright/test'
void (async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith('renderer/index.html'))!
  const entry = page.locator('[data-account-entry]')
  if ((await entry.getAttribute('aria-expanded')) !== 'true') await entry.click()
  const primary = page.locator('[data-account-popover] button.primary')
  if (await primary.count()) await primary.click()
  await page.waitForTimeout(1500)
  console.log(await page.locator('[data-account-popover]').innerText().catch(() => 'no popover'))
  await browser.close().catch(() => undefined)
})()
