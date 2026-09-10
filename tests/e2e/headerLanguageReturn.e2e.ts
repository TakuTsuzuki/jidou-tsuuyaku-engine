import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalogFixture } from '../fixtures/languageCatalog'

type Edition = 'personal' | 'commercial'
type Capture = { readonly dom: string; readonly ax: string; readonly png: Buffer }

const root = process.cwd()
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const artifacts = join(root, 'test-results/header-language-return')
const variants = [
  { name: 'desktop-light', width: 1440, height: 900, colorScheme: 'light' as const },
  { name: 'desktop-dark', width: 1440, height: 900, colorScheme: 'dark' as const },
  { name: 'window934-light', width: 934, height: 811, colorScheme: 'light' as const },
  { name: 'window934-dark', width: 934, height: 811, colorScheme: 'dark' as const },
  { name: 'reported1013x592-light', width: 1013, height: 592, colorScheme: 'light' as const },
  { name: 'reported1013x592-dark', width: 1013, height: 592, colorScheme: 'dark' as const },
  { name: 'reported900x592-light', width: 900, height: 592, colorScheme: 'light' as const },
  { name: 'reported900x592-dark', width: 900, height: 592, colorScheme: 'dark' as const },
  { name: 'reflow-light', width: 320, height: 900, colorScheme: 'light' as const },
  { name: 'reflow-dark', width: 320, height: 900, colorScheme: 'dark' as const },
  { name: 'zoom200-light', width: 720, height: 450, colorScheme: 'light' as const, zoom: 2 },
  { name: 'zoom200-dark', width: 720, height: 450, colorScheme: 'dark' as const, zoom: 2 }
]

test('restored Header language selects and consecutive action are edition-neutral at every required viewport', async () => {
  mkdirSync(artifacts, { recursive: true })
  const personal = await captureEdition('personal')
  const commercial = await captureEdition('commercial')
  const helper = await launchDiffHelper()
  try {
    expect([...commercial.keys()]).toEqual([...personal.keys()])
    for (const [name, actual] of commercial) {
      const expected = personal.get(name)
      expect(expected, `missing Personal ${name}`).toBeTruthy()
      expect(actual.dom, `${name} DOM`).toBe(expected!.dom)
      expect(actual.ax, `${name} AX`).toBe(expected!.ax)
      await comparePng(helper.page, name, expected!.png, actual.png)
    }
  } finally {
    await helper.app.close()
  }
})

async function captureEdition(edition: Edition): Promise<Map<string, Capture>> {
  buildEdition(edition)
  const userData = mkdtempSync(join(tmpdir(), `jido-header-return-${edition}-`))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'ja',
    otherLanguage: 'en',
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  })}\n`)
  const { app, page, networkRequests } = await launchEdition(edition, userData)
  const captures = new Map<string, Capture>()
  try {
    await expect(page.locator('[data-language-shared-root="header"]')).toBeVisible()
    const header = page.locator('[data-language-shared-root="header"]')
    const meeting = page.getByLabel('相手の言語')
    const mine = page.getByLabel('自分の言語')
    await expect(header).toBeVisible()
    expect(await header.getByRole('combobox').evaluateAll((elements) => elements.map((element) =>
      element.parentElement?.querySelector(':scope > span')?.textContent?.trim()))).toEqual(['相手の言語', '自分の言語'])
    await expect(meeting).toHaveValue('en')
    await expect(mine).toHaveValue('ja')
    // S46: same-language meeting/minutes mode is a valid product selection.
    await expect(meeting.getByRole('option', { name: '日本語' })).toHaveCount(1)
    await expect(mine.getByRole('option', { name: 'English' })).toHaveCount(1)
    // Editing one selector must never synthesize a swap in the other field.
    // en/en is a valid transcription/minutes pair, so keep the untouched meeting field exact.
    await mine.selectOption('en')
    await expect(mine).toHaveValue('en')
    await expect(meeting).toHaveValue('en')
    await mine.selectOption('ja')
    await expect(mine).toHaveValue('ja')
    await expect(meeting).toHaveValue('en')
    await expect(header.getByRole('button')).toHaveCount(0)
    await expect(header.getByRole('dialog')).toHaveCount(0)
    await expect(header).not.toContainText('聞く')
    await expect(header).not.toContainText('使い方')

    const interpret = page.getByRole('button', { name: /逐次通訳する/u })
    await expect(interpret).toBeVisible()
    await expect(interpret).toHaveAttribute('title', /クリックで逐次通訳を開始/u)

    for (const variant of variants) {
      await page.setViewportSize({ width: variant.width, height: variant.height })
      await page.emulateMedia({ colorScheme: variant.colorScheme, reducedMotion: 'reduce' })
      await setWindowZoom(app, 'zoom' in variant ? variant.zoom : 1)
      await expect(header).toBeVisible()
      await expect(meeting).toBeVisible()
      await expect(mine).toBeVisible()
      await expect(interpret).toBeVisible()
      if (variant.width === 320) {
        await expect.poll(() => page.locator('.main-region').evaluate((element) =>
          element.getBoundingClientRect().left
        ), { message: `${edition} ${variant.name} compact layout settled` }).toBe(0)
      }
      const geometry = await page.evaluate(() => {
        const controls = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] select')]
        const labels = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] label > span')]
        const main = document.querySelector<HTMLElement>('.main-region')?.getBoundingClientRect()
        const languageSelects = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] select')]
        const requiredElements: Array<readonly [string, HTMLElement | undefined]> = [
          ['.listen-toggle', document.querySelector<HTMLElement>('.listen-toggle') ?? undefined],
          ['.performance-toggle', document.querySelector<HTMLElement>('.performance-toggle') ?? undefined],
          ['header meeting select', languageSelects[0]],
          ['header self select', languageSelects[1]],
          ['.settings-btn', document.querySelector<HTMLElement>('.settings-btn') ?? undefined],
          ['.interpret-btn', document.querySelector<HTMLElement>('.interpret-btn') ?? undefined],
          ['.draft', document.querySelector<HTMLElement>('.draft') ?? undefined],
          ['.send', document.querySelector<HTMLElement>('.send') ?? undefined]
        ]
        const speakbar = [...document.querySelectorAll<HTMLElement>('.speakbar > input, .speakbar > button')]
          .map((element) => {
            const rect = element.getBoundingClientRect()
            return {
              className: element.className,
              left: rect.left,
              right: rect.right,
              scrollWidth: element.scrollWidth,
              clientWidth: element.clientWidth
            }
          })
        const required = requiredElements.flatMap(([selector, element]) => element ? [(() => {
          const rect = element.getBoundingClientRect()
          const x = Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2))
          const y = Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2))
          const hit = document.elementFromPoint(x, y)
          return {
            selector,
            left: rect.left,
            right: rect.right,
            top: rect.top,
            bottom: rect.bottom,
            width: rect.width,
            height: rect.height,
            hit: hit === element || element.contains(hit),
            hitElement: hit instanceof HTMLElement ? `${hit.tagName}.${hit.className}` : String(hit)
          }
        })()] : [])
        return {
          width: document.documentElement.scrollWidth,
          viewport: innerWidth,
          clientWidth: document.documentElement.clientWidth,
          visualViewport: window.visualViewport?.width,
          devicePixelRatio,
          viewportHeight: innerHeight,
          mainLeft: main?.left,
          mainRight: main?.right,
          controls: controls.map((element) => {
            const rect = element.getBoundingClientRect()
            return { left: rect.left, right: rect.right, height: rect.height }
          }),
          labels: labels.map((element) => ({ text: element.textContent?.trim(), visible: element.getBoundingClientRect().height > 0 })),
          required,
          speakbar
        }
      })
      const directory = join(artifacts, edition)
      mkdirSync(directory, { recursive: true })
      await page.screenshot({ path: join(directory, `header-${variant.name}-viewport.png`) })
      expect(geometry.width, `${edition} ${variant.name} x overflow`).toBeLessThanOrEqual(geometry.viewport)
      if (variant.width === 320) {
        expect(geometry.mainLeft).toBe(0)
        expect(geometry.mainRight).toBeLessThanOrEqual(320)
      }
      expect(geometry.labels).toEqual([
        { text: '相手の言語', visible: true },
        { text: '自分の言語', visible: true }
      ])
      for (const control of geometry.controls) {
        expect(control.left, `${edition} ${variant.name} language control left`).toBeGreaterThanOrEqual(0)
        expect(control.right, `${edition} ${variant.name} language control right; viewport=${geometry.viewport}, client=${geometry.clientWidth}, visual=${geometry.visualViewport}, dpr=${geometry.devicePixelRatio}, document=${geometry.width}`).toBeLessThanOrEqual(geometry.viewport)
        expect(control.height, `${edition} ${variant.name} language control height`).toBeGreaterThanOrEqual(36)
      }
      expect(geometry.required.map((item) => item.selector)).toEqual([
        '.listen-toggle',
        '.performance-toggle',
        'header meeting select',
        'header self select',
        '.settings-btn',
        '.interpret-btn',
        '.draft',
        '.send'
      ])
      for (const item of geometry.required) {
        expect(item.left, `${variant.name} ${item.selector} left`).toBeGreaterThanOrEqual(0)
        expect(item.right, `${variant.name} ${item.selector} right`).toBeLessThanOrEqual(geometry.viewport)
        expect(item.width, `${variant.name} ${item.selector} width`).toBeGreaterThanOrEqual(28)
        expect(item.height, `${variant.name} ${item.selector} height`).toBeGreaterThanOrEqual(28)
        if (!('zoom' in variant)) {
          expect(item.top, `${variant.name} ${item.selector} top`).toBeGreaterThanOrEqual(0)
          expect(item.bottom, `${variant.name} ${item.selector} bottom`).toBeLessThanOrEqual(geometry.viewportHeight)
          expect(item.hit, `${variant.name} ${item.selector} hit target; center resolved to ${item.hitElement}`).toBe(true)
        }
      }
      for (const item of geometry.speakbar) {
        expect(item.left, `${variant.name} ${item.className} left`).toBeGreaterThanOrEqual(0)
        expect(item.right, `${variant.name} ${item.className} right`).toBeLessThanOrEqual(geometry.viewport)
        expect(item.scrollWidth, `${variant.name} ${item.className} text must not be clipped`).toBeLessThanOrEqual(item.clientWidth + 1)
      }

      if ('zoom' in variant) {
        // At 200%, vertical scrolling is allowed by WCAG reflow; prove the
        // meeting actions remain reachable instead of demanding one-screen fit.
        for (const action of [interpret, page.locator('.send')]) {
          await action.scrollIntoViewIfNeeded()
          const box = await action.boundingBox()
          expect(box?.y ?? -1, `${variant.name} vertically reachable action`).toBeGreaterThanOrEqual(0)
          expect((box?.y ?? 0) + (box?.height ?? 0), `${variant.name} vertically reachable action`).toBeLessThanOrEqual(geometry.viewportHeight)
        }
        await page.evaluate(() => window.scrollTo(0, 0))
      }

      const png = await header.screenshot({ path: join(directory, `header-${variant.name}-controls.png`) })
      captures.set(variant.name, {
        dom: (await header.evaluate((element) => element.outerHTML)).replace(/\saria-busy="[^"]*"/gu, ''),
        ax: await header.ariaSnapshot(),
        png
      })
    }
    await page.setViewportSize({ width: 900, height: 592 })
    await setWindowZoom(app, 1)
    await page.locator('button.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    const settingsScroll = settings.locator('.modal-scroll-content')
    await expect(settings).toBeVisible()
    await expect(settingsScroll.getByRole('heading', { name: '一般' })).toBeVisible()
    await expect(settings.getByLabel('アプリの表示言語')).toBeVisible()
    await expect(settings.getByRole('checkbox', { name: /クラウド利用前に確認/u })).toBeChecked()
    await expect(settings.getByRole('radio')).toHaveCount(0)
    const settingsDirectory = join(artifacts, edition)
    await page.screenshot({ path: join(settingsDirectory, 'settings-general-900x592.png') })
    await settings.getByRole('button', { name: '言語' }).click()
    await expect(settingsScroll.getByRole('heading', { name: '言語' })).toBeVisible()
    await expect(settings.getByLabel('自分の言語', { exact: true })).toHaveValue('ja')
    await expect(settings.getByLabel('会議で使う相手の言語', { exact: true })).toHaveValue('en')
    const languageSettings = settings.locator('[data-language-shared-root="settings"]')
    await expect(languageSettings.getByRole('searchbox')).toHaveCount(0)
    await expect(languageSettings.getByRole('checkbox')).toHaveCount(0)
    await expect(languageSettings.getByRole('table')).toHaveCount(0)
    await page.screenshot({ path: join(settingsDirectory, 'settings-language-900x592.png') })
    await settings.getByRole('button', { name: 'アカウント' }).click()
    await expect(settingsScroll.getByRole('heading', { name: 'アカウント', exact: true })).toBeVisible()
    await page.screenshot({ path: join(settingsDirectory, 'settings-account-900x592.png') })
    await settings.getByRole('button', { name: /料金と利用状況/u }).click()
    const billing = page.getByRole('dialog', { name: '料金と利用状況' })
    await expect(billing).toBeVisible()
    await expect(billing).toHaveAttribute('data-billing-presentation', 'decision')
    await page.screenshot({ path: join(settingsDirectory, 'billing-decision-900x592.png') })
    await billing.getByRole('button', { name: '料金と利用状況を閉じる' }).click()
    await expect(settings).toBeVisible()
    expect(networkRequests).toEqual([])
    expect(app.windows()).toHaveLength(1)
    return captures
  } finally {
    await app.close()
  }
}

async function setWindowZoom(app: ElectronApplication, factor: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, zoomFactor) => {
    BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(zoomFactor)
  }, factor)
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
  userData: string
): Promise<{ app: ElectronApplication; page: Page; networkRequests: string[] }> {
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_LANGUAGE_LOCALE: 'ja-JP',
      JIDO_PROCESSING_MODE: 'local',
      JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture)
    }
  })
  const page = await app.firstWindow({ timeout: 30_000 })
  const networkRequests: string[] = []
  page.on('request', (request) => {
    if (/^https?:/u.test(request.url())) networkRequests.push(request.url())
  })
  await page.addStyleTag({
    content: '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}'
  })
  return { app, page, networkRequests }
}

async function launchDiffHelper(): Promise<{ app: ElectronApplication; page: Page }> {
  const helperUserData = mkdtempSync(join(tmpdir(), 'jido-header-diff-'))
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
  const ratio = await page.evaluate(async ({ left, right }) => {
    const load = async (source: string): Promise<ImageBitmap> => {
      const bytes = Uint8Array.from(atob(source), (character) => character.charCodeAt(0))
      return createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    }
    const [a, b] = await Promise.all([load(left), load(right)])
    if (a.width !== b.width || a.height !== b.height) return 1
    const canvas = document.createElement('canvas')
    canvas.width = a.width
    canvas.height = a.height
    const context = canvas.getContext('2d')!
    context.drawImage(a, 0, 0)
    const aa = context.getImageData(0, 0, a.width, a.height)
    context.clearRect(0, 0, a.width, a.height)
    context.drawImage(b, 0, 0)
    const bb = context.getImageData(0, 0, b.width, b.height)
    let changed = 0
    for (let index = 0; index < aa.data.length; index += 4) {
      const delta = Math.max(
        Math.abs(aa.data[index] - bb.data[index]),
        Math.abs(aa.data[index + 1] - bb.data[index + 1]),
        Math.abs(aa.data[index + 2] - bb.data[index + 2]),
        Math.abs(aa.data[index + 3] - bb.data[index + 3])
      )
      if (delta > 8) changed += 1
    }
    return changed / (a.width * a.height)
  }, { left: expected.toString('base64'), right: actual.toString('base64') })
  expect(ratio, `${name} controls PNG pixel diff`).toBeLessThanOrEqual(0.001)
}
