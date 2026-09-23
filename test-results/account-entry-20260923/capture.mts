// Evidence capture for account-entry-20260923. Run from engine/: node --import tsx test-results/account-entry-20260923/capture.ts <outdir-name> [--no-build]
import { _electron as electron } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { catalogFixture } from '../../tests/fixtures/languageCatalog.ts'

const root = process.cwd()
const outName = process.argv[2] ?? 'before'
const out = join(root, 'test-results/account-entry-20260923', outName)
mkdirSync(out, { recursive: true })
const node20Bin = dirname(process.execPath)
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex')
if (!process.argv.includes('--no-build')) {
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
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
  const userData = mkdtempSync(join(tmpdir(), 'jido-account-entry-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'system', v1MtimeAtMigration: null })}\n`)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: { ...process.env, ...authority(userData), PATH: `${node20Bin}:${process.env.PATH}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial',
      JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1',
      JIDO_E2E_COMMERCIAL_UI_PREVIEW_AUTH: state, JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    await page.locator('.headerbar').waitFor()
    if (state === 'signed_out' && !process.argv.includes('--native-state')) {
      await page.evaluate(() => (window as any).cockpit.commercialLogout())
    }
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(out, `${state}-1-idle-1440x900.png`) })
    const entry = page.locator('[data-account-entry]')
    if (await entry.count()) {
      await entry.click(); await page.waitForTimeout(400)
      await page.screenshot({ path: join(out, `${state}-2-account-popover-1440x900.png`) })
      await page.keyboard.press('Escape'); await page.waitForTimeout(200)
    }
    await page.getByRole('button', { name: 'クラウド' }).click()
    await page.waitForTimeout(1500)
    await page.screenshot({ path: join(out, `${state}-3-after-cloud-click-1440x900.png`) })
    const confirm = page.getByRole('dialog', { name: 'クラウドを使いますか？' })
    if (await confirm.count()) {
      await confirm.getByRole('button', { name: 'この会議で使う' }).click(); await page.waitForTimeout(1500)
      await page.screenshot({ path: join(out, `${state}-4-after-confirm-1440x900.png`) })
    }
    if (process.argv.includes('--extra')) {
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      await page.waitForTimeout(300)
      await page.screenshot({ path: join(out, `${state}-5-dark-1440x900.png`) })
      await page.keyboard.press('Escape')
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
      await page.setViewportSize({ width: 390, height: 844 })
      await page.waitForTimeout(500)
      await page.getByRole('button', { name: 'クラウド' }).click()
      await page.waitForTimeout(1200)
      await page.screenshot({ path: join(out, `${state}-6-compact-cloud-click-390x844.png`) })
    }
    const text = await page.locator('body').innerText()
    writeFileSync(join(out, `${state}-body.txt`), text)
  } finally { await app.close() }
}
void (async () => { for (const state of (process.argv.find(a => a.startsWith('--states='))?.slice(9) ?? 'signed_in,signed_out').split(',')) await run(state) })()
