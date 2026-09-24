import { UI_LANGUAGES, uiText } from '../../src/shared/uiLanguage'
/** DP design lint over the real Commercial preview surfaces (docs/DESIGN-PRINCIPLES.md §1) + captures for the eye review (§2). */
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { catalogFixture } from '../fixtures/languageCatalog'
import { formatViolations, lintSurface, type LintNode, type LintViolation } from '../../src/shared/designLint'

const root = process.cwd()
const node20Bin = dirname(process.execPath)
const electronVite = [join(root, 'node_modules/.bin/electron-vite'), join(root, '../../node_modules/.bin/electron-vite')].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
function liveAuthorityFixture(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_commercial_design_lint_fixture'
  const shared = { releaseTargetId: 'commercial-live-initial', endpointClass: 'live', apiOrigin: 'https://relay.example.test', supabaseOrigin: 'https://auth.example.test', credentialIssuerId: 'project_visual_fixture', stripeAccountRef: 'account_visual_fixture', providerCredentialRef: 'keychain:visual/provider', operatorCredentialRef: 'keychain:visual/operator', stripeCredentialRef: 'keychain:visual/stripe' }
  const rootAuthority = `${JSON.stringify({ status: 'configured', commercialLive: { ...shared, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live' } })}\n`
  const serverAuthority = `${JSON.stringify({ schemaVersion: '1.0.0', ...shared, supabaseAnonKeySha256: sha256(publishableKey) })}\n`
  const rootPath = join(directory, 'root-authority.json'); const serverPath = join(directory, 'server-authority.json')
  writeFileSync(rootPath, rootAuthority); writeFileSync(serverPath, serverAuthority)
  return { JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath, JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootAuthority), JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath, JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverAuthority), JIDO_COMMERCIAL_SUPABASE_ANON_KEY: publishableKey }
}

async function snapshot(page: Page, selector: string): Promise<LintNode[]> {
  return page.evaluate((sel) => {
    const rootEl = document.querySelector(sel)
    if (!rootEl) return []
    const out: Array<{ text: string; fontSizePx: number; tag: string; buttonKind: 'primary' | 'link' | 'secondary' | 'close' | null; inDetails: boolean; isSummary: boolean }> = []
    const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT)
    const seen = new Set<Element>()
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement
      if (!el || seen.has(el)) continue
      const text = (el.textContent ?? '').replace(/\s+/gu, ' ').trim()
      if (!text) continue
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden') continue
      const rect = el.getBoundingClientRect(); if (rect.width === 0 || rect.height === 0) continue
      seen.add(el)
      const button = el.closest('button')
      const cls = button?.className ?? ''
      const buttonKind = !button ? null
        : /billing-primary-action|onedari-accept|\bcta\b|\bprimary\b|power-up/u.test(cls) ? 'primary'
        : /\blink\b/u.test(cls) ? 'link'
        : /close|onedari-close|small-sheet-close/u.test(cls) || button.getAttribute('aria-label') === '閉じる' ? 'close'
        : 'secondary'
      const details = el.closest('details')
      const inDetails = !!details && !details.open && !el.closest('summary')
      out.push({ text, fontSizePx: parseFloat(cs.fontSize), tag: el.tagName.toLowerCase(), buttonKind, inDetails, isSummary: !!el.closest('summary') })
    }
    return out
  }, selector)
}

test('DP-1..8 hold on the purchase sheets, the nudge and Settings › Account (captures for the eye review)', async () => {
  test.setTimeout(240_000)
  execFileSync(electronVite, ['build'], { cwd: root, env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'commercial' }, stdio: 'inherit' })
  const userData = mkdtempSync(join(tmpdir(), 'jido-design-lint-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'system', v1MtimeAtMigration: null })}\n`)
  const output = join(root, 'test-results/design-lint'); mkdirSync(output, { recursive: true })
  const app = await electron.launch({ args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')], env: { ...process.env, ...liveAuthorityFixture(userData), PATH: `${node20Bin}:${process.env.PATH ?? ''}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial', JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1', JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) } })
  const all: LintViolation[] = []
  const shot = (name: string) => app.firstWindow().then((p) => p.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' }))
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('.headerbar')).toBeVisible()
    // boost sheet (door A)
    await page.locator('[data-ticket-chip]').click()
    const boost = page.getByRole('dialog', { name: 'Boostチケット' })
    await expect(boost.getByRole('heading', { name: 'Boostチケット' })).toBeVisible()
    await shot('boost-sheet'); all.push(...lintSurface({ surface: 'boost-sheet', nodes: await snapshot(page, '[data-billing-shared-root="account"]') }))
    await boost.getByRole('button', { name: '閉じる' }).click()
    // power-up sheet (door B)
    await page.locator('[data-sidebar-foot]').getByRole('button', { name: 'パワーアップ' }).click()
    await expect(page.getByRole('dialog', { name: 'パワーアップ' })).toBeVisible()
    await shot('power-up-sheet'); all.push(...lintSurface({ surface: 'power-up-sheet', nodes: await snapshot(page, '[data-small-sheet="power-up"]') }))
    await page.keyboard.press('Escape')
    // nudge (door E) → tip sheet
    await page.evaluate(() => {
      window.localStorage.setItem('jido.onedari.v1', JSON.stringify({ v: 1, installedAt: Date.now() - 60 * 86_400_000, valueEvents: 3, preference: 'default', shownCount: 0, lastShownAt: null, nextAskAt: null, snoozedUntil: null, pendingAcceptId: null, collected: {}, history: [] }))
    })
    await page.reload(); await expect(page.locator('.headerbar')).toBeVisible()
    await expect(page.locator('[data-onedari]')).toBeVisible({ timeout: 15_000 })
    await shot('tip-nudge'); all.push(...lintSurface({ surface: 'tip-nudge', nodes: await snapshot(page, '[data-onedari]') }))
    await page.locator('[data-onedari]').getByRole('button', { name: '300円から応援する' }).click()
    await expect(page.getByRole('dialog', { name: '投げ銭' })).toBeVisible()
    await shot('tip-sheet'); all.push(...lintSurface({ surface: 'tip-sheet', nodes: await snapshot(page, '[data-small-sheet="tip"]') }))
    await page.keyboard.press('Escape')
    // settings › account (door C)
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('button', { name: 'アカウント', exact: true }).click()
    await expect(settings.getByRole('button', { name: 'チケットを買う…' })).toBeVisible()
    await shot('settings-account'); all.push(...lintSurface({ surface: 'settings-account', nodes: await snapshot(page, '.settings-panel-scroll') }))
    await expect(settings.locator('[data-settings-entry="power-up"]')).toHaveCount(1)
    await settings.getByRole('button', { name: '料金と利用状況', exact: true }).click()
    await settings.getByText('残高の詳細', { exact: true }).click()
    await expect(settings.getByRole('list', { name: 'モード別の推定利用時間' })).toBeVisible()
    await shot('account-usage-details')
    await settings.getByRole('button', { name: '戻る', exact: true }).click()
    await expect(settings.getByText('サポート', { exact: true })).toBeVisible()

  } finally {
    await app.close()
  }

  // S71-3/4: a second process exercises the guarded tiers preview, including unknown usage.
  const tiersApp = await electron.launch({ args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')], env: { ...process.env, ...liveAuthorityFixture(userData), PATH: `${node20Bin}:${process.env.PATH ?? ''}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial', JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1', JIDO_E2E_PRICING_MODEL: 'tiers', JIDO_E2E_PRICING_TIER: 'free', JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) } })
  try {
    const page = await tiersApp.firstWindow()
    await page.setViewportSize({ width: 1280, height: 900 })
    await expect(page.locator('[data-sidebar-foot]').getByRole('button', { name: 'プラン', exact: true })).toBeVisible()
    await page.locator('[data-sidebar-foot]').getByRole('button', { name: 'プラン', exact: true }).click()
    await expect(page.locator('[data-small-sheet="plan"]')).toBeVisible()
    await expect(page.getByRole('radio')).toHaveCount(3)
    await page.screenshot({ path: join(output, 'plan-sheet.png') })
    all.push(...lintSurface({ surface: 'plan-sheet', nodes: await snapshot(page, '[data-small-sheet="plan"]') }))
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab'); await page.keyboard.press('ArrowDown')
    await expect(page.getByRole('radio', { name: /ベーシック/ })).toBeChecked()
    await page.keyboard.press('Escape')
    for (const used of [null, 7560]) {
      if (used !== null) {
        await tiersApp.evaluate(() => { process.env.JIDO_E2E_LOCAL_USED_SECONDS = '7560' })
        await page.reload()
      }
      await page.getByRole('button', { name: '設定', exact: true }).click()
      const settings = page.getByRole('dialog', { name: '設定' })
      await settings.getByRole('button', { name: 'アカウント', exact: true }).click()
      const meters = page.locator('[data-profile-meters]')
      await expect(meters).toContainText(used === null ? '端末内 月4.5時間まで' : '端末内 今月 2.1 / 4.5 時間')
      await expect(meters.locator('progress')).toHaveCount(used === null ? 0 : 1)
      await page.screenshot({ path: join(output, `profile-meters-${used === null ? 'unknown' : 'used'}.png`) })
      all.push(...lintSurface({ surface: 'profile-meters', nodes: await snapshot(page, '[data-profile-meters]') }))
      await page.keyboard.press('Escape')
    }
  } finally { await tiersApp.close() }
  writeFileSync(join(output, 'violations.json'), `${JSON.stringify(all, null, 2)}\n`)
  expect(all, `\n${formatViolations(all)}\n`).toEqual([])
})

for (const edition of ['commercial', 'personal'] as const) {
  test(`S71 CORE-7 ${edition}: tiers across the selectable UI languages, widths, zoom, themes and keyboard`, async () => {
    test.setTimeout(360_000)
    execFileSync(electronVite, ['build'], { cwd: root, env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: edition }, stdio: 'inherit' })
    const userData = mkdtempSync(join(tmpdir(), 'jido-tiers-matrix-'))
    const output = join(root, 'test-results/design-lint'); mkdirSync(output, { recursive: true })
    const app = await electron.launch({ args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')], env: { ...process.env, ...liveAuthorityFixture(userData), PATH: `${node20Bin}:${process.env.PATH ?? ''}`, NODE_ENV: 'test', JIDO_EDITION: edition, JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1', JIDO_E2E_PRICING_MODEL: 'tiers', JIDO_E2E_PRICING_TIER: 'free', JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) } })
    const all: LintViolation[] = []
    try {
      const page = await app.firstWindow()
      await expect(page.locator('.headerbar')).toBeVisible()
      // S26-9: the UI language set is the selectable eight (settings IPC rejects the four deferred catalogs), so iterate the shared constant.
      for (const [index, language] of UI_LANGUAGES.entries()) {
        const tier = (['free', 'basic', 'pro'] as const)[index % 3]!
        await app.evaluate((_, value) => { process.env.JIDO_E2E_PRICING_TIER = value }, tier)
        await page.evaluate(async (uiLanguage) => { await window.cockpit!.saveSettings({ uiLanguage }) }, language)
        await page.reload()
        await page.setViewportSize({ width: 1280, height: 900 })
        await expect(page.locator('[data-sidebar-foot] button')).toHaveText(uiText(language, 'プラン', 'Plans'))
        await page.locator('[data-sidebar-foot] button').click()
        const plan = page.locator('[data-small-sheet="plan"]')
        await expect(plan).toBeVisible()
        await expect(plan.locator(`input[value="${tier}"]`)).toBeChecked()
        for (const width of [1280, 320]) {
          await page.setViewportSize({ width, height: 900 })
          await page.emulateMedia({ colorScheme: width === 1280 ? 'light' : 'dark' })
          await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(width === 320)
          await page.screenshot({ path: join(output, `${edition}-plan-${language}-${width}.png`) })
          all.push(...lintSurface({ surface: 'plan-sheet', nodes: await snapshot(page, '[data-small-sheet="plan"]') }))
          expect(await plan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        }
        await page.setViewportSize({ width: 1280, height: 900 })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(2))
        await page.screenshot({ path: join(output, `${edition}-plan-${language}-zoom200.png`) })
        expect(await plan.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
        await page.keyboard.press('Escape')
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.setZoomFactor(1))
        await page.getByRole('button', { name: uiText(language, '設定', 'Settings'), exact: true }).click()
        const settings = page.getByRole('dialog', { name: uiText(language, '設定', 'Settings'), exact: true })
        await settings.getByRole('button', { name: uiText(language, 'アカウント', 'Account'), exact: true }).click()
        await expect(page.locator('[data-profile-meters]')).toBeVisible()
        all.push(...lintSurface({ surface: 'profile-meters', nodes: await snapshot(page, '[data-profile-meters]') }))
        await page.setViewportSize({ width: 320, height: 900 })
        await page.locator('[data-profile-meters]').screenshot({ path: join(output, `${edition}-meters-${language}-320.png`) })
        await page.keyboard.press('Escape')
        if (tier !== 'free') await expect(page.locator('[data-onedari]')).toHaveCount(0)
      }
    } finally { await app.close() }
    writeFileSync(join(output, `${edition}-matrix-violations.json`), `${JSON.stringify(all, null, 2)}\n`)
    expect(all, formatViolations(all)).toEqual([])
  })
}
