import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

type Edition = 'personal' | 'commercial'

const root = process.cwd()
const nodeBin = dirname(process.execPath)
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function commercialAuthority(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_ui_language_fixture'
  const shared = {
    releaseTargetId: 'commercial-live-initial', endpointClass: 'live',
    apiOrigin: 'https://relay.example.test', supabaseOrigin: 'https://auth.example.test',
    credentialIssuerId: 'project_ui_language_fixture', stripeAccountRef: 'account_ui_language_fixture',
    providerCredentialRef: 'keychain:ui-language/provider', operatorCredentialRef: 'keychain:ui-language/operator',
    stripeCredentialRef: 'keychain:ui-language/stripe'
  }
  const rootAuthority = `${JSON.stringify({ status: 'configured', commercialLive: {
    ...shared, dependencyProfileSemanticLabel: 'commercial-sandbox-initial', stripeMode: 'live'
  } })}\n`
  const serverAuthority = `${JSON.stringify({
    schemaVersion: '1.0.0', ...shared, supabaseAnonKeySha256: sha256(publishableKey)
  })}\n`
  const rootPath = join(directory, 'root-authority.json')
  const serverPath = join(directory, 'server-authority.json')
  writeFileSync(rootPath, rootAuthority)
  writeFileSync(serverPath, serverAuthority)
  return {
    JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH: rootPath,
    JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256: sha256(rootAuthority),
    JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH: serverPath,
    JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256: sha256(serverAuthority),
    JIDO_COMMERCIAL_SUPABASE_ANON_KEY: publishableKey
  }
}

function buildEdition(edition: Edition): void {
  execFileSync(electronVite, ['build'], {
    cwd: root,
    env: { ...process.env, PATH: `${nodeBin}:${process.env.PATH ?? ''}`, JIDO_EDITION: edition },
    stdio: 'inherit'
  })
}

async function launch(
  edition: Edition,
  uiLanguage: 'system' | 'ja' | 'en' = 'system'
): Promise<{ app: ElectronApplication; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), `jido-ui-language-${edition}-`))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en',
    selfLanguageSource: 'user', v1MtimeAtMigration: null
  })}\n`)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      ...(edition === 'commercial' ? commercialAuthority(userData) : {}),
      PATH: `${nodeBin}:${process.env.PATH ?? ''}`,
      NODE_ENV: 'test', JIDO_EDITION: edition, JIDO_E2E: '1',
      ...(uiLanguage === 'system' ? {} : { JIDO_E2E_UI_LANGUAGE: uiLanguage }),
      JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_COMMERCIAL_UI_PREVIEW: edition === 'commercial' ? '1' : '0',
      JIDO_PROCESSING_MODE: 'local'
    }
  })
  return { app, userData }
}

test.describe.configure({ mode: 'serial' })

for (const edition of ['personal', 'commercial'] as const) {
  test(`${edition}: a fresh profile follows the OS language without changing meeting languages`, async () => {
    test.setTimeout(180_000)
    buildEdition(edition)
    const { app, userData } = await launch(edition)
    try {
      const page = await app.firstWindow()
      const systemLanguage = await page.evaluate(() => navigator.language)
      const english = !systemLanguage.toLowerCase().startsWith('ja')
      await expect(page.locator('.cockpit')).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.documentElement.lang))
        .toBe(english ? 'en' : 'ja')
      const settingsButton = page.getByRole('button', { name: english ? 'Settings' : '設定', exact: true })
      await expect(settingsButton).toBeVisible()
      await expect(page.getByLabel(english ? 'Other language' : '相手の言語')).toHaveValue('en')
      await expect(page.getByLabel(english ? 'My language' : '自分の言語')).toHaveValue('ja')

      const languageBefore = readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')
      await settingsButton.click()
      const settings = page.getByRole('dialog', { name: english ? 'Settings' : '設定' })
      const appLanguage = settings.getByLabel(english ? 'App language' : 'アプリの表示言語')
      await expect(appLanguage).toHaveValue('system')
      const output = join(root, 'test-results/ui-ux/ui-language')
      mkdirSync(output, { recursive: true })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({
        path: join(output, `${edition}-system-${english ? 'en' : 'ja'}-settings-1440x900.png`),
        animations: 'disabled'
      })
      await appLanguage.selectOption(english ? 'ja' : 'en')
      await expect.poll(() => readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8'))
        .toBe(languageBefore)
      await expect(page.getByLabel(english ? '相手の言語' : 'Other language')).toHaveValue('en')
      await expect(page.getByLabel(english ? '自分の言語' : 'My language')).toHaveValue('ja')
    } finally {
      await app.close()
    }

    // Explicit preferences must override the host OS in both directions. Japanese
    // and non-Japanese system-locale classification itself is covered by the pure
    // resolveUiLanguage fixture because changing macOS language is not process-local.
    for (const explicitLanguage of ['ja', 'en'] as const) {
      const { app } = await launch(edition, explicitLanguage)
      try {
        const page = await app.firstWindow()
        const english = explicitLanguage === 'en'
        await expect(page.locator('.cockpit')).toBeVisible()
        await expect(page.locator('html')).toHaveAttribute('lang', explicitLanguage)
        const settingsButton = page.getByRole('button', { name: english ? 'Settings' : '設定', exact: true })
        await expect(page.getByLabel(english ? 'Other language' : '相手の言語')).toHaveValue('en')
        await expect(page.getByLabel(english ? 'My language' : '自分の言語')).toHaveValue('ja')
        await settingsButton.click()
        const settings = page.getByRole('dialog', { name: english ? 'Settings' : '設定' })
        await expect(settings.getByLabel(english ? 'App language' : 'アプリの表示言語')).toHaveValue(explicitLanguage)
      } finally {
        await app.close()
      }
    }

    const englishLaunch = await launch(edition, 'en')
    try {
      const { app, userData } = englishLaunch
      const page = await app.firstWindow()
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await settings.getByRole('button', { name: 'Audio', exact: true }).click()
      await settings.getByRole('button', { name: 'Check audio setup…' }).click()
      await expect(page.getByRole('dialog', { name: 'Audio setup' })).toContainText('AI speech output')
      await page.getByRole('dialog', { name: 'Audio setup' }).getByRole('button', { name: 'Close' }).click()

      await page.evaluate(() => window.cockpit?.captionShow())
      await expect.poll(() => app.windows().length).toBe(2)
      const caption = app.windows().find((candidate) => candidate !== page)!
      await expect(caption.getByText('Start listening with the shortcut')).toBeVisible()
      await expect(caption.getByRole('button', { name: 'Close captions window' })).toBeVisible()

      const output = join(root, 'test-results/ui-ux/ui-language')
      mkdirSync(output, { recursive: true })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: join(output, `${edition}-explicit-en-settings-1440x900.png`), animations: 'disabled' })
      await caption.setViewportSize({ width: 420, height: 520 })
      await caption.screenshot({ path: join(output, `${edition}-explicit-en-caption-420x520.png`), animations: 'disabled' })
      expect(readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')).toContain('"selfLanguage":"ja"')
    } finally {
      await englishLaunch.app.close()
    }
  })
}

for (const edition of ['personal', 'commercial'] as const) {
  test(`${edition}: hotkey setup handles conflicts without exposing diagnostics`, async () => {
    test.setTimeout(180_000)
    buildEdition(edition)
    const english = edition === 'commercial'
    const { app } = await launch(edition, english ? 'en' : 'ja')
    try {
      const page = await app.firstWindow()
      await expect(page.locator('.cockpit')).toBeVisible()
      // Renderer/IPC presentation test: external preference mutations are tested
      // separately against isolated native fixture domains, never this Mac's apps.
      await app.evaluate(({ ipcMain }) => {
        const fixture = { state: 'scanned', pendingApps: true, changed: 0, skipped: 0, planned: 1, scannedApps: 17,
          blocked: ['Alt+Space'], apps: [
            { bundleId: 'test.launcher', name: 'Example Launcher', matches: 1, adapter: 'KeyboardShortcuts', unrecognized: 0, running: true },
            { bundleId: 'test.unknown', name: 'Example Unknown', matches: 0, adapter: 'unsupported', unrecognized: 0, running: false }
          ] }
        ipcMain.removeHandler('hotkeys:inspect')
        ipcMain.handle('hotkeys:inspect', () => fixture)
        ipcMain.removeHandler('settings:set')
        ipcMain.handle('settings:set', () => { throw new Error('unexpected_mutation_in_readonly_ui_test') })
      })
      await page.getByRole('button', { name: english ? 'Settings' : '設定', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: english ? 'Settings' : '設定' })
      await dialog.getByRole('button', { name: english ? 'Audio' : '音声', exact: true }).click()
      await expect(dialog.getByText(/Example Launcher|Example Unknown/)).toHaveCount(0)
      await expect(dialog.getByText(english ? 'Preparing the key…' : 'キーを準備しています…')).toBeVisible()
      await expect(dialog.getByRole('button', { name: english ? 'Set up this key again' : 'キーを再設定' })).toBeEnabled()
      const output = join(root, 'test-results/ui-ux/hotkey-claim')
      mkdirSync(output, { recursive: true })
      await page.setViewportSize({ width: 1200, height: 900 })
      await page.screenshot({ path: join(output, `${edition}-settings.png`), animations: 'disabled' })
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(2))
      await dialog.getByRole('button', { name: english ? 'Set up this key again' : 'キーを再設定' }).scrollIntoViewIfNeeded()
      await expect(dialog.getByRole('button', { name: english ? 'Set up this key again' : 'キーを再設定' })).toBeVisible()
      await page.screenshot({ path: join(output, `${edition}-settings-200pct.png`), animations: 'disabled' })
    } finally { await app.close() }
  })
}
