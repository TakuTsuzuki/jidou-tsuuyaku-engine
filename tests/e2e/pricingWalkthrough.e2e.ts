/**
 * Capture-only walkthrough of the owner-9 pricing surfaces (S68/S69) for the explainer video.
 * No assertions beyond visibility; output: test-results/ui-ux/walkthrough/*.png
 */
import { _electron as electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { catalogFixture } from '../fixtures/languageCatalog'

const root = process.cwd()
const node20Bin = dirname(process.execPath)
const electronVite = [join(root, 'node_modules/.bin/electron-vite'), join(root, '../../node_modules/.bin/electron-vite')].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function liveAuthorityFixture(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_commercial_walkthrough_fixture'
  const shared = {
    releaseTargetId: 'commercial-live-initial', endpointClass: 'live', apiOrigin: 'https://relay.example.test',
    supabaseOrigin: 'https://auth.example.test', credentialIssuerId: 'project_visual_fixture', stripeAccountRef: 'account_visual_fixture',
    providerCredentialRef: 'keychain:visual/provider', operatorCredentialRef: 'keychain:visual/operator', stripeCredentialRef: 'keychain:visual/stripe'
  }
  const rootAuthority = `${JSON.stringify({ status: 'configured', commercialLive: { ...shared, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live' } })}\n`
  const serverAuthority = `${JSON.stringify({ schemaVersion: '1.0.0', ...shared, supabaseAnonKeySha256: sha256(publishableKey) })}\n`
  const rootPath = join(directory, 'root-authority.json'); const serverPath = join(directory, 'server-authority.json')
  writeFileSync(rootPath, rootAuthority); writeFileSync(serverPath, serverAuthority)
  return {
    JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath, JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootAuthority),
    JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath, JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverAuthority),
    JIDO_COMMERCIAL_SUPABASE_ANON_KEY: publishableKey
  }
}

test('owner-9 pricing walkthrough captures', async () => {
  test.setTimeout(180_000)
  execFileSync(electronVite, ['build'], { cwd: root, env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'commercial' }, stdio: 'inherit' })
  const userData = mkdtempSync(join(tmpdir(), 'jido-walkthrough-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'system', v1MtimeAtMigration: null })}\n`)
  const output = join(root, 'test-results/ui-ux/walkthrough'); mkdirSync(output, { recursive: true })
  const shot = (page: import('@playwright/test').Page, name: string) => page.screenshot({ path: join(output, `${name}.png`), animations: 'disabled' })
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: { ...process.env, ...liveAuthorityFixture(userData), PATH: `${node20Bin}:${process.env.PATH ?? ''}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial',
      JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1', JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('.headerbar')).toBeVisible()
    await shot(page, '01-header')

    // Settings > 言語: route sentence for en (on-device) and ar (Boost sharpens recognition)
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('button', { name: '言語', exact: true }).click()
    await expect(settings.locator('.language-route-note')).toBeVisible()
    await shot(page, '02-settings-language-en')
    await settings.getByLabel('会議で使う相手の言語').selectOption('ar')
    await expect(settings.locator('.language-route-note[data-language-route="boost_enhances_speech"]')).toBeVisible()
    await shot(page, '03-settings-language-ar')
    await settings.getByLabel('会議で使う相手の言語').selectOption('en')

    await settings.getByRole('button', { name: 'アカウント', exact: true }).click()
    await shot(page, '04-account')

    // Beta doors (owner 2026-09-13): A = ticket chip beside the Cloud switch → Boost sheet (the only purchase sheet)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: '設定' })).toHaveCount(0)
    await page.locator('[data-ticket-chip]').click()
    const pricing = page.getByRole('dialog', { name: 'Boostチケット' })
    await expect(pricing.getByRole('heading', { name: 'Boostチケット' })).toBeVisible()
    await expect(pricing.getByRole('button', { name: '購入は正式提供の開始後に' })).toBeDisabled()
    await shot(page, '05-boost-sheet')
    await pricing.getByRole('radio', { name: /3枚セット/u }).click()
    await expect(pricing.getByRole('status')).toContainText('￥2,850')
    await shot(page, '06-boost-set-3')
    await pricing.getByText('料金・失効条件').click()
    await shot(page, '08-boost-legal')
    await pricing.getByRole('button', { name: '閉じる' }).click()
    // B = sidebar foot 「パワーアップ」 → coming-soon sheet
    await page.locator('[data-sidebar-foot]').getByRole('button', { name: 'パワーアップ' }).click()
    const powerUp = page.getByRole('dialog', { name: 'パワーアップ' })
    await expect(powerUp.getByRole('button', { name: /月額プランをはじめる/u })).toBeDisabled()
    await expect(powerUp.getByLabel('500円')).toBeVisible()
    await shot(page, '07-power-up')
    await page.keyboard.press('Escape')
    await expect(powerUp).toHaveCount(0)

    // S70: the tip nudge (onedari) appears at a pause once value was received (valueEvents ≥ 2); the ledger is seeded under the engine's key
    const seed = (shown: number) => page.evaluate((count) => {
      window.localStorage.setItem('jido.onedari.v1', JSON.stringify({ v: 1, installedAt: Date.now() - 60 * 86_400_000, valueEvents: 3, preference: 'default', shownCount: count, lastShownAt: null, nextAskAt: null, snoozedUntil: null, pendingAcceptId: null, collected: {}, history: [] }))
    }, shown)
    await seed(0)
    await page.reload()
    await expect(page.locator('.headerbar')).toBeVisible()
    await expect(page.locator('[data-onedari]')).toBeVisible({ timeout: 15_000 })
    await shot(page, '09-tip-nudge-1')
    await page.locator('[data-onedari]').getByRole('button', { name: 'また今度' }).click()
    await expect(page.locator('[data-onedari]')).toHaveCount(0)
    for (const count of [3, 6, 7, 8, 9, 100]) {
      await seed(count)
      await page.reload()
      await expect(page.locator('[data-onedari]')).toBeVisible({ timeout: 15_000 })
      await shot(page, `1${[3, 6, 7, 8, 9, 100].indexOf(count)}-tip-nudge-${count + 1}`)
    }
    for (const [i, id] of ['game-catch', 'galge-coffee', 'galge-rain', 'galge-senpai', 'soseki-wagahai', 'fukuzawa-susume', 'dazai-shikkaku', 'ryoma-yoake', 'napoleon-jisho', 'cat-karakara', 'cat-nyan', 'game-tennis', 'game-whack', 'galge-station', 'galge-festival'].entries()) {
      await seed(9)
      await page.evaluate((force) => window.localStorage.setItem('jido.onedari.force', force), id)
      await page.reload()
      await expect(page.locator(`[data-onedari="${id}"]`)).toBeVisible({ timeout: 15_000 })
      if (id === 'game-catch') await page.locator('.tip-game').click({ position: { x: 120, y: 60 } })
      await shot(page, `${String(20 + i).padStart(2, '0')}-tip-${id}`)
      await page.locator('[data-onedari] .onedari-close').click()
    }
    await expect(page.locator('[data-onedari]')).toHaveCount(0)
    await seed(1)
    await page.reload()
    await expect(page.locator('[data-onedari]')).toBeVisible({ timeout: 15_000 })
    await page.locator('[data-onedari]').getByRole('button', { name: '300円から応援する' }).click()
    const tipSheet = page.getByRole('dialog', { name: '投げ銭' })
    await expect(tipSheet.getByRole('button', { name: '￥300' })).toBeVisible()
    await tipSheet.getByRole('button', { name: '￥1,000' }).click()
    await tipSheet.getByLabel('ひとこと（任意）').fill('いつも助かっています')
    await shot(page, '13-tip-sheet')
    await page.keyboard.press('Escape')
    await expect(tipSheet).toHaveCount(0)

    // Before any payment the General settings show the switch greyed out with the tip link
    await seed(0)
    await page.reload()
    await expect(page.locator('.headerbar')).toBeVisible()
    await page.locator('[data-onedari] .onedari-close').click()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '設定' }).locator('[data-tip-nudge-setting="locked"]')).toBeVisible()
    await shot(page, '16-settings-nudge-locked')
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: '閉じる' }).first().click().catch(() => undefined)
    await page.keyboard.press('Escape')
    // After a payment the General settings show the opt-in checkbox (off by default). Seeded through the S70 prototype record only: the host migrates it (S70-3).
    await page.evaluate(() => {
      window.localStorage.removeItem('jido.onedari.v1'); window.localStorage.removeItem('jido.tipNudge.paid.v1')
      window.localStorage.setItem('jido.tipNudge.v1', JSON.stringify({ installedAtMs: Date.now() - 60 * 86_400_000, lastPaidAtMs: Date.now() - 86_400_000, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null, shownCount: 4, dismissedCount: 1, optIn: 'default', completedMeetings: 3, cumulativePaidJpy: 550 }))
    })
    await page.reload()
    await expect(page.locator('.headerbar')).toBeVisible()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await expect(page.getByRole('dialog', { name: '設定' }).locator('.tip-nudge-setting')).toBeVisible()
    await shot(page, '14-settings-nudge-optin')
    await page.keyboard.press('Escape')
    // Monthly plan: the box is ticked from the start, and can be unticked. Seeded through the host's payment facts (jido.tipNudge.paid.v1).
    await page.evaluate(() => {
      window.localStorage.setItem('jido.tipNudge.paid.v1', JSON.stringify({ lastPaidAt: Date.now() - 86_400_000, lastTicketAt: null, monthlyActive: true, cumulativePaidJpy: 500 }))
    })
    await page.reload()
    await expect(page.locator('.headerbar')).toBeVisible()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    const monthlyBox = page.getByRole('dialog', { name: '設定' }).locator('[data-tip-nudge-setting="monthly"] input')
    await expect(monthlyBox).toBeChecked()
    await shot(page, '14b-settings-nudge-monthly')
  } finally {
    await app.close()
  }
})
