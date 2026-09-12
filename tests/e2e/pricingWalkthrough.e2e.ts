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

    // Settings > アカウント: perks
    await settings.getByRole('button', { name: 'アカウント', exact: true }).click()
    await settings.locator('[data-commercial-perks]').locator('summary').click()
    await expect(settings.locator('[data-perk-unlocked]')).toBeVisible()
    await shot(page, '04-account-perks')

    // 料金と利用状況: composer states
    await page.getByRole('button', { name: '料金と利用状況…', exact: true }).click()
    const pricing = page.getByRole('dialog', { name: '料金と利用状況' })
    await expect(pricing.getByRole('group', { name: '買うもの' })).toBeVisible()
    await shot(page, '05-pricing-cards')
    await pricing.getByRole('button', { name: '1枚増やす' }).click()
    await pricing.getByRole('button', { name: '1枚増やす' }).click()
    await expect(pricing.getByRole('status')).toContainText('￥3,000')
    await pricing.getByRole('group', { name: '買うもの' }).scrollIntoViewIfNeeded()
    await shot(page, '06-pricing-tickets-3')
    await pricing.getByRole('button', { name: 'チャージ' }).click()
    await pricing.getByLabel('金額（円）').fill('20000')
    await expect(pricing.getByRole('note')).toContainText('￥15,000以上')
    await shot(page, '07-pricing-topup-20000')
    await pricing.getByRole('button', { name: '応援' }).click()
    await pricing.getByRole('button', { name: '毎月' }).click()
    await pricing.getByLabel('金額（円）').fill('3000')
    await expect(pricing.getByRole('status')).toContainText('残高は増えません')
    await shot(page, '08-pricing-support-monthly')
    await pricing.getByText('料金・失効条件').click()
    await shot(page, '09-pricing-legal')
  } finally {
    await app.close()
  }
})
