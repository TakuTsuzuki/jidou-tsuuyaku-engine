// Prints only non-secret auth flags from the running staging window.
import { chromium } from '@playwright/test'
void (async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().endsWith('renderer/index.html'))!
  console.log(JSON.stringify(await page.evaluate(async () => {
    const r = await (window as any).cockpit.commercialAuth()
    const v = r?.value ?? {}
    return { ok: r?.ok, signedIn: v.signedIn, credentialStatus: v.credentialStatus, lifecycle: v.accountLifecycle, hasIdentity: !!v.identity, expired: !!v.signInExpired }
  })))
  await browser.close().catch(() => undefined)
})()
