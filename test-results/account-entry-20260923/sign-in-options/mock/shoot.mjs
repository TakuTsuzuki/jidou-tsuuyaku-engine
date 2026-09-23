import { chromium } from '/Users/taku/自動通訳くん/engine/node_modules/playwright/index.mjs'
const dir = process.argv[2] // scratch dir containing options.html and shots/
const browser = await chromium.launch({ executablePath: '/Users/taku/Library/Caches/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-mac-arm64/chrome-headless-shell' })
for (const scheme of ['light', 'dark']) for (const scale of [1, 2]) {
  const page = await browser.newPage({ viewport: { width: 2200, height: 2000 }, deviceScaleFactor: scale, colorScheme: scheme })
  await page.goto(`file://${dir}/options.html?h=300`)
  await page.waitForTimeout(300)
  for (const el of await page.locator('[data-panel]').all()) {
    const id = await el.getAttribute('data-panel')
    await el.screenshot({ path: `${dir}/shots/${scheme}-${scale}x-${id}.png` })
  }
  if (scheme === 'light' && scale === 1) {
    const boxes = await page.evaluate(() => [...document.querySelectorAll('[data-panel$="-idle"]')].map(p => {
      const r = (sel) => { const e = p.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return `${Math.round(b.width)}x${Math.round(b.height)}` }
      return `${p.dataset.panel}: entry=${r('[data-account-entry]')} avatar=${r('.account-avatar')} power=${r('.power-up')} foot=${r('.sidebar-foot')}`
    }))
    console.log(boxes.join('\n'))
  }
  await page.close()
}
await browser.close()
