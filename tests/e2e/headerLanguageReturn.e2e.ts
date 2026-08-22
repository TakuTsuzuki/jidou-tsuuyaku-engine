import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { catalogFixture } from '../fixtures/languageCatalog'

type Edition = 'personal' | 'commercial'
type Capture = { readonly dom: string; readonly ax: string; readonly png: Buffer }

const root = process.cwd()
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
  { name: 'zoom200-light', width: 720, height: 450, colorScheme: 'light' as const },
  { name: 'zoom200-dark', width: 720, height: 450, colorScheme: 'dark' as const }
]

test('restored Header language selects and consecutive action are edition-neutral at every required viewport', async () => {
  mkdirSync(artifacts, { recursive: true })
  const personal = await captureEdition('personal')
  const commercial = await captureEdition('commercial')
  expect([...commercial.keys()]).toEqual([...personal.keys()])
  for (const [name, actual] of commercial) {
    const expected = personal.get(name)
    expect(expected, `missing Personal ${name}`).toBeTruthy()
    expect(actual.dom, `${name} DOM`).toBe(expected!.dom)
    expect(actual.ax, `${name} AX`).toBe(expected!.ax)
    expect(actual.png.equals(expected!.png), `${name} controls PNG`).toBe(true)
  }
})

async function captureEdition(edition: Edition): Promise<Map<string, Capture>> {
  buildEdition(edition)
  const userData = mkdtempSync(join(tmpdir(), `jido-header-return-${edition}-`))
  const { app, page, networkRequests } = await launchEdition(edition, userData)
  const captures = new Map<string, Capture>()
  try {
    await completeSetup(page)
    const header = page.locator('[data-language-shared-root="header"]')
    const meeting = page.getByLabel('相手の言語')
    const mine = page.getByLabel('自分の言語')
    await expect(header).toBeVisible()
    expect(await header.getByRole('combobox').evaluateAll((elements) => elements.map((element) =>
      element.parentElement?.querySelector(':scope > span')?.textContent?.trim()))).toEqual(['相手の言語', '自分の言語'])
    await expect(meeting).toHaveValue('en')
    await expect(mine).toHaveValue('ja')
    expect(await meeting.getByRole('option', { name: '日本語' }).evaluate((option) => (option as HTMLOptionElement).disabled)).toBe(true)
    expect(await mine.getByRole('option', { name: '英語' }).evaluate((option) => (option as HTMLOptionElement).disabled)).toBe(true)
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
      await expect(header).toBeVisible()
      await expect(meeting).toBeVisible()
      await expect(mine).toBeVisible()
      await expect(interpret).toBeVisible()
      const geometry = await page.evaluate(() => {
        const controls = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] select')]
        const labels = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] label > span')]
        const main = document.querySelector<HTMLElement>('.main-region')?.getBoundingClientRect()
        const languageSelects = [...document.querySelectorAll<HTMLElement>('[data-language-shared-root="header"] select')]
        const requiredElements: Array<readonly [string, HTMLElement | undefined]> = [
          ['.listen-toggle', document.querySelector<HTMLElement>('.listen-toggle') ?? undefined],
          ['.live-switch', document.querySelector<HTMLElement>('.live-switch') ?? undefined],
          ['header meeting select', languageSelects[0]],
          ['header self select', languageSelects[1]],
          ['.billing-header-button', document.querySelector<HTMLElement>('.billing-header-button') ?? undefined],
          ['.settings-btn', document.querySelector<HTMLElement>('.settings-btn') ?? undefined],
          ['.interpret-btn', document.querySelector<HTMLElement>('.interpret-btn') ?? undefined],
          ['.draft', document.querySelector<HTMLElement>('.draft') ?? undefined],
          ['.send', document.querySelector<HTMLElement>('.send') ?? undefined]
        ]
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
            hit: hit === element || element.contains(hit)
          }
        })()] : [])
        return {
          width: document.documentElement.scrollWidth,
          viewport: innerWidth,
          viewportHeight: innerHeight,
          mainLeft: main?.left,
          mainRight: main?.right,
          controls: controls.map((element) => {
            const rect = element.getBoundingClientRect()
            return { left: rect.left, right: rect.right, height: rect.height }
          }),
          labels: labels.map((element) => ({ text: element.textContent?.trim(), visible: element.getBoundingClientRect().height > 0 })),
          required
        }
      })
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
        expect(control.left).toBeGreaterThanOrEqual(0)
        expect(control.right).toBeLessThanOrEqual(variant.width)
        expect(control.height).toBeGreaterThanOrEqual(36)
      }
      expect(geometry.required.map((item) => item.selector)).toEqual([
        '.listen-toggle',
        '.live-switch',
        'header meeting select',
        'header self select',
        '.billing-header-button',
        '.settings-btn',
        '.interpret-btn',
        '.draft',
        '.send'
      ])
      for (const item of geometry.required) {
        expect(item.left, `${variant.name} ${item.selector} left`).toBeGreaterThanOrEqual(0)
        expect(item.right, `${variant.name} ${item.selector} right`).toBeLessThanOrEqual(variant.width)
        expect(item.top, `${variant.name} ${item.selector} top`).toBeGreaterThanOrEqual(0)
        expect(item.bottom, `${variant.name} ${item.selector} bottom`).toBeLessThanOrEqual(geometry.viewportHeight)
        expect(item.width, `${variant.name} ${item.selector} width`).toBeGreaterThanOrEqual(28)
        expect(item.height, `${variant.name} ${item.selector} height`).toBeGreaterThanOrEqual(28)
        expect(item.hit, `${variant.name} ${item.selector} hit target`).toBe(true)
      }

      const directory = join(artifacts, edition)
      mkdirSync(directory, { recursive: true })
      await page.screenshot({ path: join(directory, `header-${variant.name}-viewport.png`) })
      const png = await header.screenshot({ path: join(directory, `header-${variant.name}-controls.png`) })
      captures.set(variant.name, {
        dom: (await header.evaluate((element) => element.outerHTML)).replace(/\saria-busy="[^"]*"/gu, ''),
        ax: await header.ariaSnapshot(),
        png
      })
    }
    await page.setViewportSize({ width: 900, height: 592 })
    await page.locator('button.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    const settingsScroll = settings.locator('.modal-scroll-content')
    await expect(settings).toBeVisible()
    const headings = await settingsScroll.locator('h3,h4').allTextContents()
    expect(headings[0]).toBe('処理モード')
    expect(headings.at(-1)).toBe('言語')
    const [scrollBox, searchBox] = await Promise.all([
      settingsScroll.boundingBox(),
      settings.getByRole('searchbox', { name: '言語を検索' }).boundingBox()
    ])
    expect(scrollBox && searchBox && searchBox.y >= scrollBox.y + scrollBox.height,
      `${edition} language search starts below the operational settings`).toBe(true)
    const settingsDirectory = join(artifacts, edition)
    await page.screenshot({ path: join(settingsDirectory, 'settings-important-first-900x592.png') })
    await settingsScroll.evaluate((element) => { element.scrollTop = element.scrollHeight })
    await page.screenshot({ path: join(settingsDirectory, 'settings-language-last-900x592.png') })
    expect(networkRequests).toEqual([])
    expect(app.windows()).toHaveLength(1)
    return captures
  } finally {
    await app.close()
  }
}

async function completeSetup(page: Page): Promise<void> {
  await expect(page.locator('[data-language-shared-root="setup"]')).toBeVisible()
  const primary = page.getByRole('radio', { name: /日本語/u })
  if (!await primary.isChecked()) await primary.click()
  await page.getByRole('button', { name: '次へ' }).click()
  const english = page.getByRole('checkbox', { name: /英語/u })
  if (!await english.isChecked()) await english.click()
  await page.getByRole('button', { name: '次へ' }).click()
  await page.getByLabel('相手の言語').selectOption('en')
  await page.getByLabel('会議開始時の機能').selectOption('listen')
  await page.getByRole('button', { name: '設定を完了' }).click()
  await expect(page.locator('[data-language-shared-root="header"]')).toBeVisible()
}

function buildEdition(edition: Edition): void {
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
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
