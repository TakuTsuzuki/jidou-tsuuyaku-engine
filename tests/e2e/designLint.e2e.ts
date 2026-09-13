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
        : /billing-primary-action|tip-nudge-support|\bcta\b|\bprimary\b|power-up/u.test(cls) ? 'primary'
        : /\blink\b/u.test(cls) ? 'link'
        : /close|tip-nudge-close|small-sheet-close/u.test(cls) || button.getAttribute('aria-label') === '閉じる' ? 'close'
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
      window.localStorage.setItem('jido.tipNudge.v1', JSON.stringify({ installedAtMs: Date.now() - 60 * 86_400_000, lastPaidAtMs: null, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null, shownCount: 0, dismissedCount: 0, optIn: 'default', completedMeetings: 3 }))
    })
    await page.reload(); await expect(page.locator('.headerbar')).toBeVisible()
    await expect(page.locator('[data-tip-nudge]')).toBeVisible({ timeout: 15_000 })
    await shot('tip-nudge'); all.push(...lintSurface({ surface: 'tip-nudge', nodes: await snapshot(page, '[data-tip-nudge]') }))
    await page.locator('[data-tip-nudge]').getByRole('button', { name: '300円から応援する' }).click()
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
  writeFileSync(join(output, 'violations.json'), `${JSON.stringify(all, null, 2)}\n`)
  expect(all, `\n${formatViolations(all)}\n`).toEqual([])
})
