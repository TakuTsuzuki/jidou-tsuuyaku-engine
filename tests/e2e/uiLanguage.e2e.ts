import { UI_LANGUAGES, resolveUiLanguage, uiText } from '../../src/shared/uiLanguage'
import type { UiLanguagePreference } from '../../src/shared/types'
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
  uiLanguage: UiLanguagePreference = 'system'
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
      const resolved = resolveUiLanguage('system', systemLanguage)
      const text = (ja: string, en: string) => uiText(resolved, ja, en)
      await expect(page.locator('.cockpit')).toBeVisible()
      await expect(page.locator('html')).toHaveAttribute('lang', resolved)
      const settingsButton = page.getByRole('button', { name: text('設定', 'Settings'), exact: true })
      await expect(settingsButton).toBeVisible()
      await expect(page.getByLabel(text('相手の言語', 'Other language'))).toHaveValue('en')
      await expect(page.getByLabel(text('自分の言語', 'My language'))).toHaveValue('ja')
      const languageBefore = readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')
      await settingsButton.click()
      const settings = page.getByRole('dialog', { name: text('設定', 'Settings') })
      const appLanguage = settings.getByLabel(text('アプリの表示言語', 'App language'))
      await expect(appLanguage).toHaveValue('system')
      const output = join(root, 'test-results/ui-ux/ui-language')
      mkdirSync(output, { recursive: true })
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.screenshot({ path: join(output, `${edition}-system-${resolved}-settings-1440x900.png`), animations: 'disabled' })
      const alternate = resolved === 'ja' ? 'en' : 'ja'
      await appLanguage.selectOption(alternate)
      await expect.poll(() => readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')).toBe(languageBefore)
      await expect(page.getByLabel(uiText(alternate, '相手の言語', 'Other language'))).toHaveValue('en')
      await expect(page.getByLabel(uiText(alternate, '自分の言語', 'My language'))).toHaveValue('ja')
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

for (const edition of ['personal', 'commercial'] as const) {
  test(`${edition}: all selectable display languages keep compact actions and independent meeting languages`, async () => {
    test.setTimeout(300_000)
    buildEdition(edition)
    const { app, userData } = await launch(edition, 'en')
    try {
      const page = await app.firstWindow({ timeout: 45_000 })
      await expect(page.locator('.cockpit')).toBeVisible()
      const languageBefore = readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')
      const output = join(root, 'test-results/ui-ux/ui-language')
      mkdirSync(output, { recursive: true })
      await page.evaluate(() => window.cockpit?.captionShow())
      await expect.poll(() => app.windows().length).toBe(2)
      const caption = app.windows().find(candidate => candidate !== page)!
      const sizes: Record<string, unknown>[] = []
      for (const language of UI_LANGUAGES) {
        await page.locator('.settings-btn').click()
        // A section selection belongs to the open modal; re-opening begins on General.
        await page.locator('.app-language-setting select').selectOption(language)
        await expect(page.locator('html')).toHaveAttribute('lang', language)
        await expect(page.locator('html')).toHaveAttribute('dir', language === 'ar' ? 'rtl' : 'ltr')
        await expect(page.locator('#settings-title')).toHaveText(uiText(language, '設定', 'Settings'))
        await expect(caption.locator('html')).toHaveAttribute('lang', language)
        await expect(caption.getByRole('button', { name: uiText(language, '字幕ウィンドウを閉じる', 'Close captions window') })).toBeVisible()
        await page.locator('.settings-close').click()
        const cloud = page.locator('.performance-toggle')
        await expect(cloud.locator(':scope > span')).toHaveText(uiText(language, 'クラウド', 'Cloud'))
        await expect(cloud).toHaveAttribute('aria-pressed', 'false')
        await expect(cloud.locator('.boost-benefit')).toHaveText(uiText(language, '同時通訳も', 'Live interpreting'))
        for (const width of [1280, 320]) {
          await page.setViewportSize({ width, height: 900 })
          await expect(cloud).toBeVisible()
          const measure = await cloud.evaluate(element => ({
            width: element.getBoundingClientRect().width,
            content: element.scrollWidth, available: element.clientWidth,
            pageWidth: document.documentElement.scrollWidth, viewport: innerWidth,
            label: element.querySelector('span')?.textContent
          }))
          expect(measure.content, `${edition}/${language}/${width}: cloud label must fit`).toBeLessThanOrEqual(measure.available + 1)
          expect(measure.pageWidth, `${edition}/${language}/${width}: page must fit`).toBeLessThanOrEqual(measure.viewport + 1)
          sizes.push({ edition, language, width, ...measure })
          await page.screenshot({ path: join(output, `${edition}-${language}-header-${width}.png`), animations: 'disabled' })
        }
        await page.setViewportSize({ width: 1280, height: 900 })
        await page.locator('.settings-btn').click()
        for (const section of ['general', 'language', 'meeting', 'audio', 'privacy', 'account']) {
          const index = ['general', 'language', 'meeting', 'audio', 'privacy', 'account'].indexOf(section)
          await page.locator('.settings-nav button').nth(index).click()
          await expect(page.locator(`#settings-panel-${section}`)).toBeVisible()
          const overflow = await page.locator('.settings-panel-scroll').evaluate(element => element.scrollWidth - element.clientWidth)
          expect(overflow, `${edition}/${language}/${section}`).toBeLessThanOrEqual(1)
          const clippedButtons = await page.locator(`#settings-panel-${section} button`).evaluateAll(buttons =>
            buttons.filter(button => button.getBoundingClientRect().height > 0 && button.scrollWidth > button.clientWidth + 1).map(button => button.textContent))
          expect(clippedButtons, `${edition}/${language}/${section}: action text must fit`).toEqual([])
          await page.screenshot({ path: join(output, `${edition}-${language}-settings-${section}-1280.png`), animations: 'disabled' })
        }
        await page.locator('.settings-nav button').first().click()
        await page.screenshot({ path: join(output, `${edition}-${language}-settings-1280.png`), animations: 'disabled' })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('index.html'))?.webContents.setZoomFactor(2))
        await expect(page.locator('.settings-close')).toBeVisible()
        await expect(page.locator('.app-language-setting select')).toBeVisible()
        const zoomOverflow = await page.locator('.settings-panel-scroll').evaluate(element => element.scrollWidth - element.clientWidth)
        expect(zoomOverflow, `${edition}/${language}: 200% settings must fit`).toBeLessThanOrEqual(1)
        await page.screenshot({ path: join(output, `${edition}-${language}-settings-200pct.png`), animations: 'disabled' })
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('index.html'))?.webContents.setZoomFactor(1))
        await page.locator('.settings-close').click()
        expect(readFileSync(join(userData, 'language-preferences-v2.json'), 'utf8')).toBe(languageBefore)
      }
      writeFileSync(join(output, `${edition}-all-locales-measurements.json`), JSON.stringify(sizes, null, 2))
      // Unsupported display languages use English; explicit choices remain independent of the OS.
      expect(resolveUiLanguage('system', 'ru-RU')).toBe('en')
    } finally {
      await app.close()
    }
  })
}
