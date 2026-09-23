// Screenshot the running staging window over CDP. Usage: node --import tsx cdp-shot.mts <name> [click-entry]
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
void (async () => {
  const out = join(process.cwd(), 'test-results/account-entry-20260923/staging'); mkdirSync(out, { recursive: true })
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith('renderer/index.html'))!
  if (process.argv.includes('click-entry')) { await page.locator('[data-account-entry]').click(); await page.waitForTimeout(500) }
  await page.screenshot({ path: join(out, `${process.argv[2]}.png`) })
  console.log(await page.locator('[data-account-entry]').getAttribute('data-account-state'), await page.locator('.sidebar-foot').innerText())
  await browser.close().catch(() => undefined)
})()
