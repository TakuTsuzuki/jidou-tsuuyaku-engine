// Evidence capture for the sign-in entry (owner 2026-09-23 「押しにくい・発見しづらい」). Same method as ../capture.mts,
// but builds into a private outDir so the shared out/ (used by other sessions and the owner's Personal build) is untouched.
// Run from engine/: node --import tsx test-results/account-entry-20260923/sign-in-options/capture.mts [--no-build] [--states=a,b] [--lang=en]
import { _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { catalogFixture } from '../../../tests/fixtures/languageCatalog.ts'

const root = process.cwd()
const uiLanguage = process.argv.find(a => a.startsWith('--lang='))?.slice(7) ?? 'ja'
// One level below engine/, so src/main/paths.ts (out/main → ../..) still resolves vendor/ from the project root.
const outDir = join(root, 'out-account-capture')
const out = join(root, 'test-results/account-entry-20260923/sign-in-options/after')
mkdirSync(out, { recursive: true })
const node20Bin = dirname(process.execPath)
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
if (!process.argv.includes('--no-build')) {
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build', '--outDir', outDir], {
    cwd: root, env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH}`, JIDO_EDITION: 'commercial' }, stdio: 'inherit'
  })
}
function authority(dir: string): NodeJS.ProcessEnv {
  const key = 'sb_publishable_account_entry_fixture'
  const shared = { releaseTargetId: 'commercial-live-initial', endpointClass: 'live', apiOrigin: 'https://relay.example.test',
    supabaseOrigin: 'https://auth.example.test', credentialIssuerId: 'project_visual_fixture', stripeAccountRef: 'account_visual_fixture',
    providerCredentialRef: 'keychain:visual/provider', operatorCredentialRef: 'keychain:visual/operator', stripeCredentialRef: 'keychain:visual/stripe' }
  const r = `${JSON.stringify({ status: 'configured', commercialLive: { ...shared, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live' } })}\n`
  const s = `${JSON.stringify({ schemaVersion: '1.0.0', ...shared, supabaseAnonKeySha256: sha256(key) })}\n`
  writeFileSync(join(dir, 'r.json'), r); writeFileSync(join(dir, 's.json'), s)
  return { JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: join(dir, 'r.json'), JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(r),
    JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: join(dir, 's.json'), JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(s), JIDO_COMMERCIAL_SUPABASE_ANON_KEY: key }
}
async function run(state: string): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), 'jido-sign-in-entry-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'system', v1MtimeAtMigration: null })}\n`)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(outDir, 'main/index.js')],
    env: { ...process.env, ...authority(userData), PATH: `${node20Bin}:${process.env.PATH}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial',
      JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: uiLanguage, JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1',
      JIDO_E2E_COMMERCIAL_UI_PREVIEW_AUTH: state, JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) }
  })
  try {
    const page = await app.firstWindow()
    const prefix = uiLanguage === 'ja' ? state : `${uiLanguage}-${state}`
    const shot = (name: string) => page.screenshot({ path: join(out, `${prefix}-${name}.png`) })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.locator('.headerbar').waitFor()
    if (state === 'signed_out') await page.evaluate(() => (window as any).cockpit.commercialLogout())
    await page.waitForTimeout(1500)
    await shot('1-idle-1440x900')
    const entry = page.locator('[data-account-entry]')
    await entry.hover(); await page.waitForTimeout(200)
    await shot('2-hover-1440x900')
    if (state === 'signed_in') {
      await entry.click(); await page.waitForTimeout(400)
      await shot('3-account-popover-1440x900')
      await page.keyboard.press('Escape'); await page.waitForTimeout(200)
    }
    await page.mouse.move(700, 450)
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    await page.waitForTimeout(300)
    await shot('4-dark-1440x900')
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    if (state === 'signed_out' && uiLanguage === 'ja') {
      await page.getByRole('button', { name: 'クラウド' }).click()
      await page.waitForTimeout(1200)
      await shot('5-after-cloud-click-1440x900')
      writeFileSync(join(out, `${state}-5-focus.txt`), `${await page.evaluate(() => document.activeElement?.textContent ?? '')}\n`)
      await page.keyboard.press('Escape'); await page.waitForTimeout(300)
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'クラウド' }).click()
      await page.waitForTimeout(1200)
      await shot('6-compact-cloud-click-390x844')
    }
    writeFileSync(join(out, `${prefix}-body.txt`), await page.locator('body').innerText())
  } finally { await app.close() }
}
void (async () => { for (const state of (process.argv.find(a => a.startsWith('--states='))?.slice(9) ?? 'signed_out,expired,credential_unavailable,signed_in').split(',')) await run(state) })()
