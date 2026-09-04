import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CORE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { catalogFixture } from '../fixtures/languageCatalog'

type Edition = 'personal' | 'commercial'
type Capture = { readonly dom: string; readonly ax: string; readonly png: Buffer }

const root = process.cwd()
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const artifacts = join(root, 'test-results/language-parity')
const variants = [
  { name: 'desktop-light', width: 1440, height: 900, colorScheme: 'light' as const },
  { name: 'desktop-dark', width: 1440, height: 900, colorScheme: 'dark' as const },
  { name: 'window934-light', width: 934, height: 811, colorScheme: 'light' as const },
  { name: 'window934-dark', width: 934, height: 811, colorScheme: 'dark' as const },
  { name: 'reflow-light', width: 320, height: 900, colorScheme: 'light' as const },
  { name: 'reflow-dark', width: 320, height: 900, colorScheme: 'dark' as const },
  { name: 'zoom200-light', width: 720, height: 450, colorScheme: 'light' as const, zoom: 2 },
  { name: 'zoom200-dark', width: 720, height: 450, colorScheme: 'dark' as const, zoom: 2 }
]
const locales = ['ja-JP', 'en-US', 'ar-EG'] as const
const billingStates = [
  'loading', 'empty', 'checkout_ready', 'processing', 'credited',
  'expired', 'needs_review', 'delayed', 'paused', 'offline'
] as const

test.describe.configure({ mode: 'serial' })

test('Header, Settings, notices and close persistence are identical across editions', async () => {
  test.setTimeout(360_000)
  mkdirSync(artifacts, { recursive: true })
  const personal = await collectEdition('personal')
  const commercial = await collectEdition('commercial')
  expect([...commercial.keys()]).toEqual([...personal.keys()])
  const helper = await launchDiffHelper()
  try {
    for (const [name, actual] of commercial) {
      const expected = personal.get(name)
      expect(expected, `missing Personal capture ${name}`).toBeTruthy()
      expect(actual.dom, `${name} normalized DOM`).toBe(expected!.dom)
      expect(actual.ax, `${name} accessibility tree`).toBe(expected!.ax)
      await comparePng(helper.page, name, expected!.png, actual.png)
    }
  } finally {
    await helper.app.close()
  }
})

test('Increase Contrast keeps the 320px billing sheet bounded with a stronger focus ring', async () => {
  buildEdition('personal')
  const userData = mkdtempSync(join(tmpdir(), 'jido-contrast-personal-'))
  seedPreferences(userData, 'ja-JP')
  const { app, page, networkRequests } = await launchEdition('personal', userData)
  try {
    await page.setViewportSize({ width: 320, height: 900 })
    await page.emulateMedia({ colorScheme: 'dark', contrast: 'more', reducedMotion: 'reduce' })
    await expect(page.locator('[data-language-shared-root="header"]')).toBeVisible()
    await page.locator('button.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('button', { name: 'アカウント' }).click()
    await settings.getByRole('button', { name: /料金と利用状況/u }).click()

    const sheet = page.locator('[data-billing-shared-root="account"]')
    await expect(sheet).toBeVisible()
    const legalButton = sheet.locator('[data-billing-section="legal"] button').first()
    await legalButton.focus()
    await page.keyboard.press('Tab')
    const geometry = await page.evaluate(() => {
      const sheetElement = document.querySelector<HTMLElement>('[data-billing-shared-root="account"]')!
      const section = sheetElement.querySelector<HTMLElement>('[data-billing-section="legal"]')!
      const focused = document.activeElement as HTMLElement
      const sheetRect = sheetElement.getBoundingClientRect()
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        sheetLeft: sheetRect.left,
        sheetRight: sheetRect.right,
        sectionBorderWidth: Number.parseFloat(getComputedStyle(section).borderTopWidth),
        controlBorder: getComputedStyle(focused).borderTopColor,
        focusWidth: Number.parseFloat(getComputedStyle(focused).outlineWidth),
        focusStyle: getComputedStyle(focused).outlineStyle
      }
    })
    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth)
    expect(geometry.sheetLeft).toBeGreaterThanOrEqual(0)
    expect(geometry.sheetRight).toBeLessThanOrEqual(geometry.viewportWidth)
    expect(geometry.sectionBorderWidth).toBeGreaterThanOrEqual(2)
    expect(geometry.controlBorder).toBe('rgb(248, 250, 252)')
    expect(geometry.focusWidth).toBeGreaterThanOrEqual(4)
    expect(geometry.focusStyle).toBe('solid')
    expect(networkRequests).toEqual([])
    expect(app.windows()).toHaveLength(1)

    const directory = join(root, 'test-results/visual-contrast')
    mkdirSync(directory, { recursive: true })
    await page.screenshot({
      path: join(directory, 'personal-billing-reflow-dark-increase-contrast.png'),
      fullPage: false
    })
  } finally {
    await app.close()
  }
})

async function collectEdition(edition: Edition): Promise<Map<string, Capture>> {
  buildEdition(edition)
  const all = new Map<string, Capture>()
  for (const locale of locales) {
    const current = await runEdition(edition, locale)
    for (const [key, capture] of current) all.set(key, capture)
  }
  return all
}

async function runEdition(edition: Edition, locale: typeof locales[number]): Promise<Map<string, Capture>> {
  const userData = mkdtempSync(join(tmpdir(), `jido-language-${edition}-`))
  seedPreferences(userData, locale)
  const { app, page, networkRequests } = await launchEdition(edition, userData, locale)
  const captures = new Map<string, Capture>()
  try {
    await expect(page.locator('[data-language-shared-root="header"]')).toBeVisible()
    await captureVariants(app, page, edition, 'header-normal', 'header', captures)
    await page.setViewportSize({ width: 320, height: 900 })
    const sidebarRestore = page.getByTitle('サイドバーを表示')
    const minutesRestore = page.getByTitle('議事録パネルを表示')
    await expect(sidebarRestore).toBeVisible()
    await expect(minutesRestore).toBeVisible()
    await sidebarRestore.click()
    await expect(page.locator('.sidebar-slot.compact-drawer')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('.sidebar-slot.compact-drawer')).toHaveCount(0)
    await minutesRestore.click()
    await expect(page.locator('.right-slot.compact-drawer')).toBeVisible()
    await page.getByRole('button', { name: 'サイドパネルを閉じる' }).click({ position: { x: 10, y: 100 } })
    await expect(page.locator('.right-slot.compact-drawer')).toHaveCount(0)
    // Account and billing now live in Settings. Keep the meeting Header sparse at
    // the real 934px window instead of reintroducing an edition-only account CTA.
    await page.setViewportSize({ width: 934, height: 811 })
    const headerAccountAction = page.locator('button[data-commercial-account-action]')
    await expect(headerAccountAction).toHaveCount(0)
    await page.setViewportSize({ width: 1440, height: 900 })
    const headerLanguage = page.locator('[data-language-shared-root="header"]')
    const initial = expectedPair(locale)
    await expect(headerLanguage.getByLabel('相手の言語')).toHaveValue(initial.otherLanguage)
    await expect(headerLanguage.getByLabel('自分の言語')).toHaveValue(initial.selfLanguage)
    await expect(headerLanguage.getByRole('dialog')).toHaveCount(0)
    await expect(headerLanguage).not.toContainText('聞く')
    await expect(headerLanguage).not.toContainText('使い方')
    await expect(page.getByRole('button', { name: /逐次通訳する/u })).toBeVisible()
    await headerLanguage.getByLabel('相手の言語').focus()
    await headerLanguage.getByLabel('相手の言語').selectOption('ko')
    await expect(headerLanguage.getByLabel('相手の言語')).toHaveValue('ko')
    await expect(headerLanguage.getByLabel('自分の言語')).toHaveValue(initial.selfLanguage)
    await expect(headerLanguage.getByRole('dialog')).toHaveCount(0)
    await captureVariants(app, page, edition, 'header-language-change', 'header', captures)

    await page.locator('button.settings-btn').click()
    const settingsDialog = page.getByRole('dialog', { name: '設定' })
    const settingsScroll = settingsDialog.locator('.modal-scroll-content')
    for (const section of ['一般', '言語', '会議', '音声', '保存とプライバシー', 'アカウント']) {
      await expect(settingsDialog.getByRole('button', { name: section })).toBeVisible()
    }
    await settingsDialog.getByRole('button', { name: '言語' }).click()
    await expect(page.locator('[data-language-shared-root="settings"]')).toBeVisible()
    await expect(settingsScroll.getByRole('heading', { name: '言語' })).toBeVisible()
    await expect(settingsDialog.getByLabel('自分の言語', { exact: true })).toHaveValue(initial.selfLanguage)
    await expect(settingsDialog.getByLabel('会議で使う相手の言語', { exact: true })).toHaveValue('ko')
    const languageSettings = settingsDialog.locator('[data-language-shared-root="settings"]')
    await expect(languageSettings.getByRole('searchbox')).toHaveCount(0)
    await expect(languageSettings.getByRole('checkbox')).toHaveCount(0)
    await expect(languageSettings.getByRole('table')).toHaveCount(0)
    // Readiness resolves asynchronously after Settings opens. Capture both editions
    // only after the shared state machine reaches a terminal presentation; otherwise
    // launch timing, rather than UI parity, decides the screenshot/DOM diff.
    await expect(settingsDialog.locator('.local-translation-readiness'))
      .not.toContainText('ローカル翻訳の状態を確認しています。')
    await captureVariants(app, page, edition, 'settings-language', 'settings', captures)

    await page.keyboard.press('Escape')
    await expect(settingsDialog).toHaveCount(0)
    await expect(page.locator('button.settings-btn')).toBeFocused()
    await page.locator('button.settings-btn').click()
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: 'アカウント' }).click()
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: /料金と利用状況/u }).click()
    const billing = page.locator('[data-billing-shared-root="account"]')
    await expect(billing).toBeVisible()
    await expect(billing).toHaveAttribute('aria-busy', 'false')
    for (const section of ['price', 'balance', 'lane', 'legal', 'support']) {
      await expect(billing.locator(`[data-billing-section="${section}"]`)).toHaveCount(1)
    }
    await expect(billing.locator('[data-billing-section="summary"]')).toHaveCount(0)
    await captureVariants(app, page, edition, `billing-summary-${locale}`, 'billing', captures, locale)

    // P1: actual built renderer, all purchase states × three locales × desktop/reflow/zoom
    // light/dark. The strict fixture is main-owned and returns null outside the three-part gate.
    for (const state of billingStates) {
      const result = await page.evaluate(async (fixtureState) =>
        await window.cockpit.billingParityFixture({ kind: 'set-state', state: fixtureState }), state)
      expect(result).toEqual({ ok: true })
      await expect(billing).toHaveAttribute('data-billing-state', state)
      await captureVariants(app, page, edition, `billing-${locale}-${state}`, 'billing', captures, locale)
    }

    await page.getByRole('button', { name: '料金と利用状況を閉じる' }).click()
    await expect(page.getByRole('dialog', { name: '設定' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog', { name: '設定' })).toHaveCount(0)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('commercial:relay:event', { type: 'quota_exhausted' })
    })
    await page.getByRole('button', { name: '残高を追加' }).click()
    await expect(billing).toBeVisible()
    await expect(billing).toHaveAttribute('aria-busy', 'false')
    await captureVariants(app, page, edition, `billing-recovery-entry-${locale}`, 'billing', captures, locale)
    await page.getByRole('button', { name: '料金と利用状況を閉じる' }).click()

    await page.locator('button.settings-btn').click()
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: 'アカウント' }).click()
    await page.getByRole('dialog', { name: '設定' }).getByRole('button', { name: /料金と利用状況/u }).click()
    await expect(billing).toBeVisible()
    await expect(billing).toHaveAttribute('aria-busy', 'false')
    await captureVariants(app, page, edition, `billing-settings-entry-${locale}`, 'billing', captures, locale)
    await page.getByRole('button', { name: '料金と利用状況を閉じる' }).click()
    await expect(page.getByRole('dialog', { name: '設定' })).toBeVisible()

    expect(networkRequests, `${edition} must not issue external network requests`).toEqual([])
    expect(app.windows()).toHaveLength(1)
  } finally {
    await app.close()
  }

  if (locale === 'ja-JP') await verifyCloseFlush(edition)
  return captures
}

function expectedPair(locale: typeof locales[number]): {
  readonly selfLanguage: 'ja' | 'en'
  readonly otherLanguage: 'en' | 'ja'
} {
  if (locale === 'en-US') return { selfLanguage: 'en', otherLanguage: 'ja' }
  return { selfLanguage: 'ja', otherLanguage: 'en' }
}

function seedPreferences(userData: string, locale: typeof locales[number]): void {
  const pair = expectedPair(locale)
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    ...pair,
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  })}\n`)
}

function buildEdition(edition: Edition): void {
  execFileSync(electronVite, ['build'], {
    cwd: root,
    env: { ...process.env, JIDO_EDITION: edition },
    stdio: 'inherit'
  })
}

async function launchEdition(
  edition: Edition,
  userData: string,
  locale: typeof locales[number] = 'ja-JP'
): Promise<{ app: ElectronApplication; page: Page; networkRequests: string[] }> {
  const fixture = JSON.stringify(catalogFixture)
  expect(catalogFixture.listed).toHaveLength(CORE_LANGUAGE_IDS.length)
  expect(catalogFixture.capabilities.length).toBeGreaterThan(0)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, `--lang=${locale}`, join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_LANGUAGE_LOCALE: locale,
      JIDO_PROCESSING_MODE: 'local',
      JIDO_LANGUAGE_FIXTURE: fixture
    }
  })
  const processOutput: string[] = []
  app.process().stdout?.on('data', (chunk) => processOutput.push(String(chunk)))
  app.process().stderr?.on('data', (chunk) => processOutput.push(String(chunk)))
  let page: Page
  try {
    page = await app.firstWindow({ timeout: 30_000 })
  } catch (error) {
    await app.close().catch(() => undefined)
    throw new Error(`Electron did not create a window:\n${processOutput.join('')}\n${String(error)}`)
  }
  const networkRequests: string[] = []
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url())) networkRequests.push(request.url())
  })
  await page.addStyleTag({
    content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'
  })
  return { app, page, networkRequests }
}

async function captureVariants(
  app: ElectronApplication,
  page: Page,
  edition: Edition,
  scenario: string,
  rootName: 'setup' | 'header' | 'settings' | 'billing',
  captures: Map<string, Capture>,
  locale: typeof locales[number] = 'ja-JP'
): Promise<void> {
  const locator = rootName === 'billing'
    ? page.locator('#root [data-billing-shared-root="account"]')
    : page.locator(`#root [data-language-shared-root="${rootName}"]`)
  for (const variant of variants) {
    await page.setViewportSize({ width: variant.width, height: variant.height })
    await page.emulateMedia({ colorScheme: variant.colorScheme, reducedMotion: 'reduce' })
    await setWindowZoom(app, 'zoom' in variant ? variant.zoom : 1)
    const expectedViewport = 'zoom' in variant
      ? { width: variant.width / variant.zoom, height: variant.height / variant.zoom }
      : { width: variant.width, height: variant.height }
    await expect.poll(() => page.evaluate(() => ({ width: innerWidth, height: innerHeight })), {
      message: `${scenario}-${variant.name} Electron zoom settled`
    }).toEqual(expectedViewport)
    // The parity clone records its measured size in inline styles. Wait for
    // fonts and two completed layout frames so process-start timing cannot
    // produce a one- or two-pixel Personal/Commercial false diff.
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      })
    })
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    await page.mouse.move(Math.max(0, viewport.width - 2), Math.max(0, viewport.height - 2))
    if (variant.name.startsWith('reflow-')) {
      if (rootName !== 'setup') {
        await expect.poll(async () => await page.locator('.main-region').evaluate((element) =>
          element.getBoundingClientRect().left)).toBe(0)
      }
      const compactLayout = await page.evaluate(() => {
        const main = document.querySelector('.main-region')?.getBoundingClientRect()
        return {
          bodyScrollWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
          mainLeft: main?.left,
          mainRight: main?.right
        }
      })
      expect(compactLayout.bodyScrollWidth, `${scenario}-${variant.name} body width`).toBeLessThanOrEqual(compactLayout.viewportWidth)
      if (rootName !== 'setup') {
        expect(compactLayout.mainLeft, `${scenario}-${variant.name} main left`).toBe(0)
        expect(compactLayout.mainRight, `${scenario}-${variant.name} main right`).toBeLessThanOrEqual(compactLayout.viewportWidth)
      }
      if (rootName === 'header') {
        for (const button of [
          page.locator('.listen-toggle'),
          page.locator('.settings-btn'),
          page.getByTitle('サイドバーを表示'),
          page.getByTitle('議事録パネルを表示')
        ]) {
          await expect(button).toBeVisible()
          const box = await button.boundingBox()
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(28)
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(28)
        }
        for (const select of await page.locator('#root [data-language-shared-root="header"] select').all()) {
          await expect(select).toBeVisible()
          const box = await select.boundingBox()
          expect(box?.width ?? 0).toBeGreaterThanOrEqual(44)
          expect(box?.height ?? 0).toBeGreaterThanOrEqual(28)
        }
      }
    }
    const key = `${scenario}-${variant.name}`
    const directory = rootName === 'billing'
      ? join(root, 'test-results/billing-parity', locale, edition)
      : join(artifacts, edition)
    mkdirSync(directory, { recursive: true })
    let actualHeaderMetrics: Array<{
      width: number; height: number; left: number; right: number; viewportWidth: number; unobscured: boolean
    }> | null = null
    if (rootName === 'header') {
      writeFileSync(join(directory, `${key}-viewport.png`), await page.screenshot({ animations: 'disabled' }))
      actualHeaderMetrics = await locator.locator('select').evaluateAll((elements) => elements.map((element) => {
        const rect = element.getBoundingClientRect()
        const centerX = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2))
        const centerY = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
        const hit = document.elementFromPoint(centerX, centerY)
        return {
          width: rect.width,
          height: rect.height,
          left: rect.left,
          right: rect.right,
          viewportWidth: innerWidth,
          unobscured: hit === element || element.contains(hit)
        }
      }))
    }
    let captureLocator = locator
    if (rootName === 'billing') {
      await locator.evaluate((element) => {
        document.querySelector('[data-parity-clone]')?.remove()
        const source = element.parentElement ?? element
        const clone = source.cloneNode(true) as HTMLElement
        const host = document.querySelector<HTMLElement>('.cockpit')
        clone.setAttribute('data-parity-clone', 'true')
        // Commercial account refresh can replace the live backdrop while the
        // visual matrix is running. Keep the inert comparison clone above the
        // live portal so an unrelated refresh cannot cover the captured pixels.
        clone.style.zIndex = '100'
        clone.style.alignItems = 'flex-start'
        clone.style.justifyContent = 'flex-start'
        if (host?.classList.contains('is-compact')) {
          clone.classList.add('is-compact-surface')
          clone.style.setProperty('--effective-viewport-width', host.style.getPropertyValue('--effective-viewport-width'))
          clone.style.setProperty('--effective-viewport-height', host.style.getPropertyValue('--effective-viewport-height'))
        }
        for (const node of clone.querySelectorAll('[data-billing-truthful="edition"]')) {
          node.innerHTML = '<span>edition-specific truthful billing data</span>'
          node.removeAttribute('aria-label')
          node.removeAttribute('title')
        }
        document.body.appendChild(clone)
        const surface = clone.querySelector<HTMLElement>('[data-billing-shared-root="account"]')
        if (surface) {
          const rect = surface.getBoundingClientRect()
          surface.style.width = `${Math.ceil(rect.width)}px`
          surface.style.height = `${Math.ceil(rect.height)}px`
          surface.style.boxSizing = 'border-box'
          // Locator screenshots can rasterize the same rounded corner one
          // subpixel apart across two Electron launches. Square only the inert
          // parity clone so the pixel oracle remains strict for content,
          // spacing, color and dimensions instead of flaking on corner AA.
          surface.style.borderRadius = '0'
        }
      })
      captureLocator = page.locator('[data-parity-clone] [data-billing-shared-root="account"]')
    } else if (rootName === 'header') {
      await page.locator('.headerbar').evaluate((element) => {
        document.querySelector('[data-parity-clone]')?.remove()
        const clone = element.cloneNode(true) as HTMLElement
        clone.setAttribute('data-parity-clone', 'true')
        Object.assign(clone.style, {
          position: 'fixed', insetBlockStart: '0', insetInline: '0', width: '100%', zIndex: '100'
        })
        if (clone.querySelector('[role="dialog"]')) {
          clone.style.height = '100vh'
          clone.style.alignContent = 'flex-start'
        }
        for (const node of clone.querySelectorAll('[data-billing-truthful="edition"]')) {
          node.remove()
        }
        const status = clone.querySelector('.status')
        for (const node of status?.querySelectorAll(':scope > *') ?? []) node.remove()
        status?.insertAdjacentHTML('beforeend', '<span>edition-specific truthful status</span>')
        document.body.appendChild(clone)
        clone.style.height = `${Math.ceil(clone.getBoundingClientRect().height)}px`
        clone.style.overflow = 'hidden'
      })
      captureLocator = page.locator('.headerbar[data-parity-clone]')
    } else if (rootName === 'settings') {
      await page.locator('.modal[role="dialog"]').evaluate((element) => {
        document.querySelector('[data-parity-clone]')?.remove()
        const clone = element.cloneNode(true) as HTMLElement
        const host = document.querySelector<HTMLElement>('.cockpit')
        clone.setAttribute('data-parity-clone', 'true')
        if (host?.classList.contains('is-compact')) {
          clone.classList.add('is-compact-surface')
          clone.style.setProperty('--effective-viewport-width', host.style.getPropertyValue('--effective-viewport-width'))
          clone.style.setProperty('--effective-viewport-height', host.style.getPropertyValue('--effective-viewport-height'))
        }
        Object.assign(clone.style, {
          position: 'fixed', inset: '8px', margin: 'auto', zIndex: '100'
        })
        for (const node of clone.querySelectorAll('[data-edition-marker]')) {
          node.innerHTML = '<h4>エディション固有設定</h4><p class="settings-note">edition-specific truthful settings</p>'
          node.removeAttribute('data-edition-marker')
        }
        document.body.appendChild(clone)
      })
      captureLocator = page.locator('.modal[data-parity-clone]')
    }
    if (rootName === 'billing') {
      await expect(captureLocator).toContainText('edition-specific truthful billing data')
    }
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
    }))
    try {
      if (rootName === 'header') {
        expect(actualHeaderMetrics).toHaveLength(2)
        for (const [index, metrics] of actualHeaderMetrics!.entries()) {
          expect(metrics.width, `${key} language select ${index} width`).toBeGreaterThanOrEqual(44)
          expect(metrics.height, `${key} language select ${index} hit target`).toBeGreaterThanOrEqual(28)
          expect(metrics.left, `${key} language select ${index} left edge`).toBeGreaterThanOrEqual(0)
          expect(metrics.right, `${key} language select ${index} right edge`).toBeLessThanOrEqual(metrics.viewportWidth)
          expect(metrics.unobscured, `${key} language select ${index} must not be covered`).toBe(true)
        }
        await expect(locator.getByLabel('相手の言語')).toBeVisible()
        await expect(locator.getByLabel('自分の言語')).toBeVisible()
        await expect(locator.getByRole('dialog')).toHaveCount(0)
        await expect(locator).not.toContainText('聞く')
        await expect(locator).not.toContainText('使い方')
      } else {
        expect(await captureLocator.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
          `${key} surface must not scroll horizontally`).toBe(true)
        const surfaceBox = await captureLocator.boundingBox()
        expect(surfaceBox?.x ?? -1, `${key} surface left edge`).toBeGreaterThanOrEqual(0)
        expect((surfaceBox?.x ?? 0) + (surfaceBox?.width ?? 0), `${key} surface right edge`).toBeLessThanOrEqual(viewport.width + 1)
        expect(surfaceBox?.y ?? -1, `${key} surface top edge`).toBeGreaterThanOrEqual(0)
        expect((surfaceBox?.y ?? 0) + (surfaceBox?.height ?? 0), `${key} surface bottom edge`).toBeLessThanOrEqual(viewport.height + 1)
      }
      if (rootName === 'settings') {
        const footer = captureLocator.locator('.settings-modal-footer')
        await expect(footer).toBeVisible()
        const [surfaceBox, footerBox] = await Promise.all([captureLocator.boundingBox(), footer.boundingBox()])
        expect(surfaceBox && footerBox && footerBox.y + footerBox.height <= surfaceBox.y + surfaceBox.height + 1,
          `${key} settings footer must not be obscured`).toBe(true)
      }
      const png = await captureLocator.screenshot({ animations: 'disabled' })
      writeFileSync(join(directory, `${key}.png`), png)
      if (rootName === 'billing' && scenario.startsWith('billing-summary-') && variant.name.startsWith('reflow-')) {
        const legal = captureLocator.locator('[data-billing-section="legal"]')
        await legal.scrollIntoViewIfNeeded()
        const legalPng = await captureLocator.screenshot({ animations: 'disabled' })
        writeFileSync(join(directory, `${key}-legal.png`), legalPng)
        const legalMetrics = await legal.evaluate((element) => ({
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          buttons: [...element.querySelectorAll('button')].map((button) => ({
            scrollWidth: button.scrollWidth,
            clientWidth: button.clientWidth,
            whiteSpace: getComputedStyle(button).whiteSpace
          }))
        }))
        expect(legalMetrics.scrollWidth).toBeLessThanOrEqual(legalMetrics.clientWidth + 1)
        for (const button of legalMetrics.buttons) {
          expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth + 1)
          expect(button.whiteSpace).toBe('normal')
        }
        await captureLocator.evaluate((element) => { element.scrollTop = 0 })
      }
      const dom = await captureLocator.evaluate((element) =>
        element.outerHTML
          .replace(/\sdata-edition="[^"]*"/gu, '')
          .replace(/_r_[0-9a-z]+_/giu, 'react-generated-id'))
      const ax = await captureLocator.ariaSnapshot()
      captures.set(key, { dom, ax, png })
    } finally {
      if (rootName === 'billing' || rootName === 'header' || rootName === 'settings') {
        await page.evaluate(() => document.querySelector('[data-parity-clone]')?.remove())
      }
    }
  }
  await setWindowZoom(app, 1)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
}

async function setWindowZoom(app: ElectronApplication, factor: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, zoomFactor) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(zoomFactor)
  }, factor)
}

async function verifyCloseFlush(edition: Edition): Promise<void> {
  const userData = mkdtempSync(join(tmpdir(), `jido-language-close-${edition}-`))
  seedPreferences(userData, 'ja-JP')
  const { app, page, networkRequests } = await launchEdition(edition, userData)
  const actualUserData = await app.evaluate(({ app }) => app.getPath('userData'))
  await expect(page.locator('[data-language-shared-root="header"]')).toBeVisible()
  await page.getByLabel('相手の言語').selectOption('ko')
  await expect.poll(() => {
    const value = JSON.parse(readFileSync(join(actualUserData, 'language-preferences-v2.json'), 'utf8')) as {
      revision: number
      otherLanguage: string | null
    }
    return { revision: value.revision, otherLanguage: value.otherLanguage }
  }).toEqual({ revision: 2, otherLanguage: 'ko' })
  await page.close({ runBeforeUnload: true })
  await expect.poll(() => app.windows().length).toBe(0)
  const persisted = JSON.parse(readFileSync(join(actualUserData, 'language-preferences-v2.json'), 'utf8')) as {
    revision: number
    selfLanguage: string
    otherLanguage: string | null
  }
  expect(persisted).toMatchObject({ revision: 2, selfLanguage: 'ja', otherLanguage: 'ko' })
  expect(networkRequests).toEqual([])
  await app.close().catch(() => undefined)
}

async function launchDiffHelper(): Promise<{ app: ElectronApplication; page: Page }> {
  const helperUserData = mkdtempSync(join(tmpdir(), 'jido-language-diff-'))
  const app = await electron.launch({
    args: [join(root, 'out/main/index.js'), `--user-data-dir=${helperUserData}`],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_UI_PARITY_DIFF: '1',
      JIDO_E2E_LANGUAGE_LOCALE: 'ja-JP',
      JIDO_PROCESSING_MODE: 'local',
      JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture)
    }
  })
  return { app, page: await app.firstWindow() }
}

async function comparePng(page: Page, name: string, expected: Buffer, actual: Buffer): Promise<void> {
  if (expected.equals(actual)) return
  const result = await page.evaluate(async ({ left, right }) => {
      const load = async (source: string): Promise<ImageBitmap> => {
        const binary = atob(source)
        const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
        return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
      }
      const [a, b] = await Promise.all([load(left), load(right)])
      if (a.width !== b.width || a.height !== b.height) return { ratio: 1, diff: right }
      const canvas = document.createElement('canvas')
      canvas.width = a.width
      canvas.height = a.height
      const context = canvas.getContext('2d')!
      context.drawImage(a, 0, 0)
      const aa = context.getImageData(0, 0, a.width, a.height)
      context.clearRect(0, 0, a.width, a.height)
      context.drawImage(b, 0, 0)
      const bb = context.getImageData(0, 0, b.width, b.height)
      const diff = context.createImageData(a.width, a.height)
      let changed = 0
      for (let index = 0; index < aa.data.length; index += 4) {
        const delta = Math.max(
          Math.abs(aa.data[index] - bb.data[index]),
          Math.abs(aa.data[index + 1] - bb.data[index + 1]),
          Math.abs(aa.data[index + 2] - bb.data[index + 2]),
          Math.abs(aa.data[index + 3] - bb.data[index + 3])
        )
        if (delta > 8) changed += 1
        diff.data[index] = delta
        diff.data[index + 1] = 0
        diff.data[index + 2] = 0
        diff.data[index + 3] = 255
      }
      context.putImageData(diff, 0, 0)
      return { ratio: changed / (a.width * a.height), diff: canvas.toDataURL('image/png') }
  }, {
    left: expected.toString('base64'),
    right: actual.toString('base64')
  })
  const directory = join(artifacts, 'diff')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${name}.png`), Buffer.from(result.diff.split(',')[1]!, 'base64'))
  expect(result.ratio, `${name} PNG pixel diff`).toBeLessThanOrEqual(0.001)
}
