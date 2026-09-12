/** Capture-only: record real play of the S70 mini games and the dating-sim beat (Playwright recordVideo). */
import { _electron as electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { catalogFixture } from '../fixtures/languageCatalog'

const root = process.cwd()
const node20Bin = dirname(process.execPath)
const electronVite = [join(root, 'node_modules/.bin/electron-vite'), join(root, '../../node_modules/.bin/electron-vite')].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
function liveAuthorityFixture(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_commercial_game_demo_fixture'
  const shared = { releaseTargetId: 'commercial-live-initial', endpointClass: 'live', apiOrigin: 'https://relay.example.test', supabaseOrigin: 'https://auth.example.test', credentialIssuerId: 'project_visual_fixture', stripeAccountRef: 'account_visual_fixture', providerCredentialRef: 'keychain:visual/provider', operatorCredentialRef: 'keychain:visual/operator', stripeCredentialRef: 'keychain:visual/stripe' }
  const rootAuthority = `${JSON.stringify({ status: 'configured', commercialLive: { ...shared, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live' } })}\n`
  const serverAuthority = `${JSON.stringify({ schemaVersion: '1.0.0', ...shared, supabaseAnonKeySha256: sha256(publishableKey) })}\n`
  const rootPath = join(directory, 'root-authority.json'); const serverPath = join(directory, 'server-authority.json')
  writeFileSync(rootPath, rootAuthority); writeFileSync(serverPath, serverAuthority)
  return { JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath, JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootAuthority), JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath, JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverAuthority), JIDO_COMMERCIAL_SUPABASE_ANON_KEY: publishableKey }
}

test('record mini-game play and the coffee beat', async () => {
  test.setTimeout(240_000)
  execFileSync(electronVite, ['build'], { cwd: root, env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'commercial' }, stdio: 'inherit' })
  const userData = mkdtempSync(join(tmpdir(), 'jido-game-demo-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({ schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'system', v1MtimeAtMigration: null })}\n`)
  const output = join(root, 'test-results/ui-ux/walkthrough/clips'); mkdirSync(output, { recursive: true })
  const videoDir = mkdtempSync(join(tmpdir(), 'jido-game-video-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    recordVideo: { dir: videoDir, size: { width: 1440, height: 900 } },
    env: { ...process.env, ...liveAuthorityFixture(userData), PATH: `${node20Bin}:${process.env.PATH ?? ''}`, NODE_ENV: 'test', JIDO_EDITION: 'commercial', JIDO_E2E: '1', JIDO_E2E_UI_LANGUAGE: 'ja', JIDO_E2E_UI_PARITY: '1', JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1', JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture) }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('.headerbar')).toBeVisible()
    const seed = (force: string) => page.evaluate((id) => {
      window.localStorage.setItem('jido.tipNudge.v1', JSON.stringify({ installedAtMs: Date.now() - 60 * 86_400_000, lastPaidAtMs: null, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null, shownCount: 9, dismissedCount: 0, optIn: 'default', completedMeetings: 3 }))
      window.localStorage.setItem('jido.tipNudge.force', id)
    }, force)
    // 1) catch: sweep the hat under falling coins until the card bows out
    await seed('game-catch'); await page.reload()
    const game = page.locator('[data-tip-nudge="game-catch"] .tip-game')
    await expect(game).toBeVisible({ timeout: 15_000 })
    const box = (await game.locator('canvas').boundingBox())!
    await page.waitForTimeout(600)
    for (let i = 0; i < 90 && await page.locator('[data-tip-nudge="game-catch"]').count() > 0; i++) {
      const x = box.x + (i % 2 === 0 ? 20 : box.width - 20) + Math.sin(i) * 30
      await page.mouse.move(x, box.y + 60, { steps: 12 })
      await page.waitForTimeout(80)
    }
    await page.waitForTimeout(2200)
    // 2) invaders: move and shoot
    await seed('game-invaders'); await page.reload()
    const inv = page.locator('[data-tip-nudge="game-invaders"] .tip-game')
    await expect(inv).toBeVisible({ timeout: 15_000 })
    const ibox = (await inv.locator('canvas').boundingBox())!
    await page.waitForTimeout(500)
    for (let i = 0; i < 70 && await page.locator('[data-tip-nudge="game-invaders"]').count() > 0; i++) {
      await page.mouse.move(ibox.x + 20 + ((i * 23) % (ibox.width - 40)), ibox.y + 60, { steps: 4 })
      await page.mouse.click(ibox.x + 20 + ((i * 23) % (ibox.width - 40)), ibox.y + 60)
      await page.waitForTimeout(120)
    }
    await page.waitForTimeout(2200)
    // 3) the coffee beat: hesitate, then "おごらない" → "……そっか。また今度ね。"
    await seed('galge-coffee'); await page.reload()
    const beat = page.locator('[data-tip-nudge="galge-coffee"]')
    await expect(beat).toBeVisible({ timeout: 15_000 })
    await page.waitForTimeout(2500)
    await beat.getByRole('button', { name: /おごらない/u }).hover()
    await page.waitForTimeout(900)
    await beat.getByRole('button', { name: /おごらない/u }).click()
    await page.waitForTimeout(2400)
  } finally {
    await app.close()
  }
  const files = readdirSync(videoDir).filter((f) => f.endsWith('.webm'))
  expect(files.length).toBeGreaterThan(0)
  renameSync(join(videoDir, files[0]!), join(output, 'game-demo.webm'))
})
