import { _electron as electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CORE_LANGUAGE_IDS } from '../../src/shared/coreLanguages'
import { catalogFixture } from '../fixtures/languageCatalog'
import { REVIEWED_CORE_LANGUAGE_PRESENTATION } from '../fixtures/coreLanguagePresentation'

const root = process.cwd()
const node20Bin = dirname(process.execPath)
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')

function liveAuthorityFixture(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_commercial_header_visual_fixture'
  const shared = {
    releaseTargetId: 'commercial-live-initial',
    endpointClass: 'live',
    apiOrigin: 'https://relay.example.test',
    supabaseOrigin: 'https://auth.example.test',
    credentialIssuerId: 'project_visual_fixture',
    stripeAccountRef: 'account_visual_fixture',
    providerCredentialRef: 'keychain:visual/provider',
    operatorCredentialRef: 'keychain:visual/operator',
    stripeCredentialRef: 'keychain:visual/stripe'
  }
  const rootAuthority = `${JSON.stringify({
    status: 'configured',
    commercialLive: {
      ...shared,
      dependencyProfileSemanticLabel: 'commercial-sandbox-initial',
      stripeMode: 'live'
    }
  })}\n`
  const serverAuthority = `${JSON.stringify({
    schemaVersion: '1.0.0',
    ...shared,
    supabaseAnonKeySha256: sha256(publishableKey)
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

test("Commercial UI preview exposes Cloud, simultaneous delivery and mode-aware runway without external effects", async () => {
  test.setTimeout(120_000)
  execFileSync(electronVite, ['build'], {
    cwd: root,
    env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'commercial' },
    stdio: 'inherit'
  })

  const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-header-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'ja',
    otherLanguage: 'en',
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  })}\n`)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      ...liveAuthorityFixture(userData),
      PATH: `${node20Bin}:${process.env.PATH ?? ''}`,
      NODE_ENV: 'test',
      JIDO_EDITION: 'commercial',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_E2E_COMMERCIAL_UI_PREVIEW: '1',
      JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture),
      JIDO_E2E_HEADER_ISSUE: '1'
    }
  })
  try {
    const page = await app.firstWindow()
    const header = page.locator('.headerbar')
    await expect(header).toBeVisible()
    await expect(header.locator('[data-commercial-header-status]')).toHaveCount(0)
    await expect(header.locator('.billing-header-button')).toHaveCount(0)
    await expect(header.locator('.header-service-state')).toHaveText('開始すると端末内で処理します')
    await expect(page.locator('header .status')).not.toContainText('ログイン後に利用状況')
    await expect(page.locator('header .status')).not.toContainText('モード:')
    await expect(page.locator('header .status')).not.toContainText('クラウド利用:')
    await expect(page.locator('header')).not.toContainText(/Command failed|\/Users\/private|diagnostics ABI/u)
    const issue = page.getByRole('button', { name: '一部機能に問題があります。詳細を確認' })
    await expect(issue).toBeVisible()
    await issue.click()
    const setup = page.getByRole('dialog', { name: '音声セットアップ' })
    await expect(setup).toContainText('AI音声の出力を確認できません')
    await expect(setup).not.toContainText(/Command failed|\/Users\/private|diagnostics ABI/u)
    await setup.getByRole('button', { name: '閉じる' }).click()

    const simultaneous = page.getByRole('switch', { name: '同時通訳' })
    await expect(simultaneous).toHaveCount(0)
    await page.getByRole('button', { name: 'クラウド' }).click()
    const initialBoostDialog = page.getByRole('dialog', { name: 'クラウドを使いますか？' })
    await expect(initialBoostDialog).toBeVisible()
    await initialBoostDialog.getByRole('button', { name: 'この会議で使う' }).click()
    await expect(initialBoostDialog).toHaveCount(0)
    await expect(simultaneous).toHaveCount(1)
    await expect(simultaneous).toBeDisabled()
    await expect(page.locator('header')).not.toContainText('音声を保存')
    await expect(page.locator('header')).toContainText('同時通訳')
    await expect(page.locator('.header-overflow-button')).toBeVisible()
    await expect(page.locator('button.settings-btn').locator('svg')).toHaveCount(1)

    await page.getByRole('button', { name: '● 開始', exact: true }).click()
    await expect(simultaneous).toBeEnabled()
    await simultaneous.click()
    await expect(simultaneous).toBeChecked()
    await expect(page.getByRole('button', { name: 'クラウド' })).toContainText('残り約33分')

    const output = join(root, 'test-results/ui-ux/commercial-header')
    mkdirSync(output, { recursive: true })
    for (const viewport of [
      { name: 'desktop', width: 1440, height: 900, colorScheme: 'dark' as const },
      { name: 'desktop-light', width: 1440, height: 900, colorScheme: 'light' as const },
      { name: 'compact', width: 934, height: 811, colorScheme: 'dark' as const },
      { name: 'reflow', width: 320, height: 900, colorScheme: 'dark' as const }
    ]) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      await page.emulateMedia({ colorScheme: viewport.colorScheme, reducedMotion: 'reduce' })
      if (viewport.width <= 420) await expect(page.locator('.cockpit')).toHaveClass(/is-compact/u)
      await expect(page.locator('.headerbar')).toBeVisible()
      const geometry = await page.locator('.headerbar').evaluate((header) => {
        const controls = [...header.querySelectorAll<HTMLElement>('button, select, .simultaneous-toggle')]
          .filter((element) => element.getBoundingClientRect().width > 0)
        const boxes = controls.map((element) => {
          const rect = element.getBoundingClientRect()
          return { element, rect }
        })
        const overlaps: string[] = []
        for (let left = 0; left < boxes.length; left += 1) {
          for (let right = left + 1; right < boxes.length; right += 1) {
            const a = boxes[left]
            const b = boxes[right]
            const width = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left)
            const height = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top)
            if (width > 1 && height > 1 && !a.element.contains(b.element) && !b.element.contains(a.element)) {
              overlaps.push(`${a.element.textContent?.trim()} <> ${b.element.textContent?.trim()}`)
            }
          }
        }
        return {
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
          headerHeight: header.getBoundingClientRect().height,
          overlaps,
          controls: controls.map((element) => {
            const rect = element.getBoundingClientRect()
            const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2))
            const y = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
            const hit = document.elementFromPoint(x, y)
            return {
              name: element.getAttribute('aria-label') ?? element.getAttribute('title') ?? element.innerText,
              left: rect.left,
              right: rect.right,
              width: rect.width,
              height: rect.height,
              hit: hit === element || element.contains(hit)
            }
          })
        }
      })
      expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth)
      expect(geometry.headerHeight).toBeLessThan(viewport.height * 0.42)
      expect(geometry.overlaps, `${viewport.name}:header overlaps`).toEqual([])
      for (const control of geometry.controls) {
        expect(control.left, `${viewport.name}:${control.name}:left`).toBeGreaterThanOrEqual(0)
        expect(control.right, `${viewport.name}:${control.name}:right`).toBeLessThanOrEqual(geometry.viewportWidth)
        expect(control.width, `${viewport.name}:${control.name}:width`).toBeGreaterThanOrEqual(28)
        expect(control.height, `${viewport.name}:${control.name}:height`).toBeGreaterThanOrEqual(28)
        expect(control.hit, `${viewport.name}:${control.name}:hit`).toBe(true)
      }
      await page.screenshot({
        path: join(output, `${viewport.name}-${viewport.width}x${viewport.height}.png`),
        animations: 'disabled'
      })
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page.getByRole('button', { name: 'アカウント', exact: true }).click()
    // eye review 2026-09-13: the account hero (plan label, pricing note) was subtracted; sign-in shows as the logout action
    await expect(page.getByRole('button', { name: 'サインアウト' })).toBeVisible()
    await page.screenshot({
      path: join(output, 'commercial-account-settings-1440x900.png'),
      animations: 'disabled'
    })
    const accountTypography = await page.getByRole('dialog', { name: '設定' }).evaluate((dialog) => ({
      heading: Number.parseFloat(getComputedStyle(dialog.querySelector('.settings-panel h2')!).fontSize),
      body: [...dialog.querySelectorAll<HTMLElement>('*')]
        .filter((element) => element.getClientRects().length > 0)
        .filter((element) => [...element.childNodes].some((node) =>
          node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())
        ))
        .map((element) => ({
          text: element.textContent?.trim().slice(0, 80) ?? '',
          size: Number.parseFloat(getComputedStyle(element).fontSize)
        }))
    }))
    expect(accountTypography.heading).toBeGreaterThanOrEqual(24)
    expect(accountTypography.body.length).toBeGreaterThan(0)
    expect(
      accountTypography.body.filter(({ size }) => size < 13),
      'Settings must not hide meaning in text smaller than 13px'
    ).toEqual([])

    await page.setViewportSize({ width: 320, height: 900 })
    await expect(page.locator('.cockpit')).toHaveClass(/is-compact/u)
    const compactSettings = page.getByRole('dialog', { name: '設定' })
    expect(await compactSettings.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth + 1)).toBe(true)
    await expect.poll(() => compactSettings.evaluate((dialog) => {
      const nav = dialog.querySelector<HTMLElement>('.settings-nav')!
      const current = nav.querySelector<HTMLElement>('[aria-current="page"]')!
      const navRect = nav.getBoundingClientRect()
      const currentRect = current.getBoundingClientRect()
      return current.textContent?.trim() === 'アカウント' &&
        currentRect.left >= navRect.left && currentRect.right <= navRect.right
    })).toBe(true)
    await page.screenshot({
      path: join(output, 'commercial-account-settings-320x900.png'),
      animations: 'disabled'
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.getByRole('button', { name: 'チケットを買う…', exact: true }).click()
    const pricing = page.getByRole('dialog', { name: 'Boostチケット' })
    await expect(pricing.getByRole('heading', { name: 'Boostチケット', exact: true })).toBeVisible()
    // owner-11 (beta, 2026-09-13): this sheet sells Boost tickets only; tips and 「パワーアップ」 have their own small sheets
    await expect(pricing.getByRole('heading', { name: 'Boostチケット' })).toBeVisible()
    await expect(pricing.getByLabel('1,000円', { exact: true })).toBeVisible()
    await expect(pricing.getByRole('button', { name: '購入は正式提供の開始後に' })).toBeDisabled()
    await expect(pricing.getByText('投げ銭', { exact: true })).toHaveCount(0)
    await expect(pricing.getByText('月額', { exact: true })).toHaveCount(0)
    await expect(pricing.getByText('Pro', { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-ticket-chip]')).toHaveCount(1)
    await expect(pricing.getByText('プレビュー · 購入不可', { exact: true })).toBeVisible()
    await expect(pricing.getByRole('button', { name: /Stripe/u })).toHaveCount(0)
    await page.screenshot({
      path: join(output, 'commercial-pricing-preview-1440x900.png'),
      animations: 'disabled'
    })
    const pricingTypography = await pricing.evaluate((sheet) => ({
      heading: Number.parseFloat(getComputedStyle(sheet.querySelector(':scope > h2')!).fontSize),
      body: [...sheet.querySelectorAll<HTMLElement>('*')]
        .filter((element) => element.getClientRects().length > 0)
        .filter((element) => [...element.childNodes].some((node) =>
          node.nodeType === Node.TEXT_NODE && Boolean(node.textContent?.trim())
        ))
        .map((element) => ({
          text: element.textContent?.trim().slice(0, 80) ?? '',
          size: Number.parseFloat(getComputedStyle(element).fontSize)
        }))
    }))
    expect(pricingTypography.heading).toBeGreaterThanOrEqual(24)
    expect(pricingTypography.body.length).toBeGreaterThan(0)
    expect(
      pricingTypography.body.filter(({ size }) => size < 13),
      'Pricing must not hide meaning in text smaller than 13px'
    ).toEqual([])

    await page.setViewportSize({ width: 320, height: 900 })
    await expect(page.locator('.cockpit')).toHaveClass(/is-compact/u)
    expect(await pricing.evaluate((sheet) => sheet.scrollWidth <= sheet.clientWidth + 1)).toBe(true)
    await page.screenshot({
      path: join(output, 'commercial-pricing-preview-320x900.png'),
      animations: 'disabled'
    })
    await page.setViewportSize({ width: 1440, height: 900 })
    await pricing.getByRole('button', { name: '閉じる' }).click()
    await expect(page.getByRole('button', { name: 'サインアウト' })).toBeVisible()
    await page.getByRole('button', { name: '一般', exact: true }).click()
    const confirmPreference = page.getByRole('checkbox', { name: /クラウド利用前に確認/u })
    await expect(confirmPreference).toBeChecked()
    await page.screenshot({
      path: join(output, 'commercial-general-settings-1440x900.png'),
      animations: 'disabled'
    })
    await page.getByRole('button', { name: '設定を閉じる' }).click()

    const boostOff = page.getByRole('button', { name: 'クラウド' })
    await boostOff.click()
    await expect(page.getByRole('switch', { name: '同時通訳' })).toHaveCount(0)
    await page.getByRole('button', { name: 'クラウド' }).click()
    const boostDialog = page.getByRole('dialog', { name: 'クラウドを使いますか？' })
    await expect(boostDialog).toBeVisible()
    const skipConfirmation = boostDialog.getByRole('checkbox', { name: /次回からこの確認を省略/u })
    await skipConfirmation.check()
    await page.screenshot({
      path: join(output, 'commercial-boost-confirm-1440x900.png'),
      animations: 'disabled'
    })
    await boostDialog.getByRole('button', { name: 'この会議で使う' }).click()
    await expect(boostDialog).toHaveCount(0)
    await page.getByRole('button', { name: 'クラウド' }).click()
    // The switch is aria-busy while the lane returns to local; wait for it before toggling again.
    await expect(page.getByRole('button', { name: 'クラウド' })).toBeEnabled({ timeout: 20_000 })
    await page.getByRole('button', { name: 'クラウド' }).click()
    await expect(boostDialog).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'クラウド' })).toBeVisible()

    const selfLanguageBefore = await page.getByLabel('自分の言語').inputValue()
    const otherLanguageBefore = await page.getByLabel('相手の言語').inputValue()
    await page.getByRole('button', { name: '設定', exact: true }).click()
    await page.getByRole('combobox', { name: 'アプリの表示言語' }).selectOption('en')
    const englishSettings = page.getByRole('dialog', { name: 'Settings' })
    await expect(englishSettings).toBeVisible()
    await expect(page.getByLabel('My language')).toHaveValue(selfLanguageBefore)
    await expect(page.getByLabel('Other language')).toHaveValue(otherLanguageBefore)
    await englishSettings.getByRole('button', { name: 'Account', exact: true }).click()
    await expect(englishSettings.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await page.screenshot({
      path: join(output, 'commercial-account-signed-in-en-1440x900.png'),
      animations: 'disabled'
    })

    await englishSettings.getByRole('button', { name: 'Sign out' }).click()
    await expect(englishSettings.getByRole('heading', { name: 'Account', exact: true })).toBeVisible()
    await expect(englishSettings.getByRole('button', { name: 'Sign in with browser' })).toBeVisible()
    const signedOutHeader = page.locator('.headerbar')
    await expect(signedOutHeader.getByText('On-device processing')).toBeVisible()
    // Settings makes the background inert by design, so inspect the rendered
    // header state without asking the accessibility tree for an inert control.
    await expect(signedOutHeader.locator('[data-commercial-header-status]')).toHaveCount(0)
    await expect(signedOutHeader.locator('.billing-header-button')).toHaveCount(0)
    await expect(signedOutHeader.getByText(/min left/u)).toHaveCount(0)
    await expect(signedOutHeader.locator('.listen-toggle')).toContainText('Start')
    await expect(signedOutHeader.getByText('Using allowance')).toHaveCount(0)
    await expect(signedOutHeader.locator('.simultaneous-toggle')).toHaveCount(0)
    await page.screenshot({
      path: join(output, 'commercial-account-signed-out-en-1440x900.png'),
      animations: 'disabled'
    })

    await englishSettings.getByRole('button', { name: 'Close settings' }).click()
    await page.getByRole('button', { name: 'Cloud' }).click()
    // S37-A1: the reason stands in the sidebar foot and focus moves to its one sign-in button; nothing covers the meeting.
    const sidebarFoot = page.locator('[data-sidebar-foot]')
    const signIn = sidebarFoot.getByRole('button', { name: 'Sign in with browser' })
    await expect(sidebarFoot).toContainText('Sign in to use Cloud.')
    await expect(signIn).toBeFocused()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await page.screenshot({
      path: join(output, 'commercial-boost-login-en-1440x900.png'),
      animations: 'disabled'
    })
    await signIn.click()
    await expect(signIn).toHaveCount(0)

    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const signedInSettings = page.getByRole('dialog', { name: 'Settings' })
    await signedInSettings.getByRole('button', { name: 'Account', exact: true }).click()
    await expect(signedInSettings.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await signedInSettings.getByRole('button', { name: 'Buy tickets…' }).click()
    const englishPricing = page.getByRole('dialog', { name: 'Boost tickets' })
    await expect(englishPricing.getByRole('heading', { name: 'Boost tickets', exact: true })).toBeVisible()
    await expect(englishPricing.getByText('¥1,000', { exact: true })).toBeVisible()
    await page.screenshot({
      path: join(output, 'commercial-pricing-preview-en-1440x900.png'),
      animations: 'disabled'
    })
    await page.setViewportSize({ width: 320, height: 900 })
    await expect(page.locator('.cockpit')).toHaveClass(/is-compact/u)
    expect(await englishPricing.evaluate((sheet) => sheet.scrollWidth <= sheet.clientWidth + 1)).toBe(true)
    await page.screenshot({
      path: join(output, 'commercial-pricing-preview-en-320x900.png'),
      animations: 'disabled'
    })
  } finally {
    await app.close()
  }
})

test('Personal header stays composed at the actual 1280x640 owner window', async () => {
  test.setTimeout(120_000)
  execFileSync(electronVite, ['build'], {
    cwd: root,
    env: { ...process.env, PATH: `${node20Bin}:${process.env.PATH ?? ''}`, JIDO_EDITION: 'personal' },
    stdio: 'inherit'
  })

  const userData = mkdtempSync(join(tmpdir(), 'jido-personal-header-'))
  writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'en',
    otherLanguage: 'ja',
    selfLanguageSource: 'user',
    v1MtimeAtMigration: null
  })}\n`)
  const app = await electron.launch({
    args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      PATH: `${node20Bin}:${process.env.PATH ?? ''}`,
      NODE_ENV: 'test',
      JIDO_EDITION: 'personal',
      JIDO_E2E: '1',
      JIDO_E2E_UI_LANGUAGE: 'ja',
      JIDO_E2E_UI_PARITY: '1',
      JIDO_PROCESSING_MODE: 'local',
      JIDO_LANGUAGE_FIXTURE: JSON.stringify(catalogFixture)
    }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 640 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const header = page.locator('.headerbar')
    await expect(header).toBeVisible()
    await expect(header.getByRole('button', { name: '料金と利用状況' })).toHaveCount(0)
    await expect(header.locator('.header-service-state')).toHaveText('開始すると端末内で処理します')

    const geometry = await header.evaluate((element) => {
      const rect = (selector: string): DOMRect => {
        const target = element.querySelector<HTMLElement>(selector)
        if (!target) throw new Error(`missing ${selector}`)
        return target.getBoundingClientRect()
      }
      const start = rect('.listen-toggle')
      const settings = rect('.settings-btn')
      const languages = rect('.language-header-controls')
      const status = rect('.status')
      const controls = [...element.querySelectorAll<HTMLElement>('button, select')].map((control) => {
        const box = control.getBoundingClientRect()
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom }
      })
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        headerHeight: element.getBoundingClientRect().height,
        start: { top: start.top, bottom: start.bottom },
        settings: { top: settings.top, bottom: settings.bottom },
        languages: { top: languages.top, bottom: languages.bottom },
        status: { top: status.top, bottom: status.bottom },
        controls
      }
    })
    expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewportWidth)
    expect(Math.abs(geometry.settings.top - geometry.start.top)).toBeLessThanOrEqual(2)
    expect(geometry.languages.top).toBeGreaterThanOrEqual(geometry.start.bottom)
    const startCenter = (geometry.start.top + geometry.start.bottom) / 2
    const statusCenter = (geometry.status.top + geometry.status.bottom) / 2
    expect(Math.abs(statusCenter - startCenter)).toBeLessThanOrEqual(2)
    expect(geometry.headerHeight).toBeLessThanOrEqual(118)
    for (const control of geometry.controls) {
      expect(control.left).toBeGreaterThanOrEqual(0)
      expect(control.right).toBeLessThanOrEqual(geometry.viewportWidth)
    }

    const output = join(root, 'test-results/ui-ux/commercial-header')
    mkdirSync(output, { recursive: true })
    await page.screenshot({
      path: join(output, 'personal-owner-window-1280x640.png'),
      animations: 'disabled'
    })

    const language = header.locator('[data-language-shared-root="header"]')
    const self = language.getByLabel('自分の言語')
    const other = language.getByLabel('相手の言語')
    expect(await self.locator('option').allTextContents()).toEqual(
      REVIEWED_CORE_LANGUAGE_PRESENTATION.map(({ endonym }) => endonym)
    )
    // S69-1: the partner select says which languages Boost sharpens (Apple speech unsupported: hi/id/vi/ar)
    expect(await other.locator('option').allTextContents()).toEqual([
      '選択してください',
      ...REVIEWED_CORE_LANGUAGE_PRESENTATION.map(({ endonym, id }) =>
        ['hi', 'id', 'vi', 'ar'].includes(id) ? `${endonym}（Boostで聞き取り強化）` : endonym)
    ])

    for (const [index, selfLanguage] of CORE_LANGUAGE_IDS.entries()) {
      const otherLanguage = CORE_LANGUAGE_IDS[(index + 1) % CORE_LANGUAGE_IDS.length]
      await expect(self, `${selfLanguage}: speaker selector becomes writable`).toBeEnabled()
      await self.selectOption(selfLanguage)
      await expect(self, `${selfLanguage}: speaker selection is committed`).toHaveValue(selfLanguage)
      await expect(self).toBeEnabled()
      await expect(other).toBeEnabled()
      await other.selectOption(otherLanguage)
      await expect(other, `${selfLanguage}→${otherLanguage}: meeting language is committed`).toHaveValue(otherLanguage)
      await expect(other).toBeEnabled()
      await expect(language.locator('.language-runtime-error')).toHaveCount(0)
    }

    await page.setViewportSize({ width: 320, height: 900 })
    await expect(page.locator('.cockpit')).toHaveClass(/is-compact/u)
    const narrowGeometry = await language.evaluate((element) => {
      const controls = [...element.querySelectorAll<HTMLElement>('select')]
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
        controls: controls.map((control) => {
          const rect = control.getBoundingClientRect()
          const hit = document.elementFromPoint(
            Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2)),
            Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
          )
          return {
            left: rect.left,
            right: rect.right,
            height: rect.height,
            hit: hit === control || control.contains(hit)
          }
        })
      }
    })
    expect(narrowGeometry.documentWidth).toBeLessThanOrEqual(narrowGeometry.viewportWidth)
    for (const control of narrowGeometry.controls) {
      expect(control.left).toBeGreaterThanOrEqual(0)
      expect(control.right).toBeLessThanOrEqual(narrowGeometry.viewportWidth)
      expect(control.height).toBeGreaterThanOrEqual(28)
      expect(control.hit).toBe(true)
    }
    await page.screenshot({
      path: join(output, 'personal-arabic-speaker-320x900.png'),
      animations: 'disabled'
    })

    await page.setViewportSize({ width: 1280, height: 640 })
    await expect(self).toBeEnabled()
    await self.selectOption('en')
    await expect(self).toHaveValue('en')
    await expect(other).toBeEnabled()
    await other.selectOption('en')
    await expect(other).toHaveValue('en')
    await page.locator('button.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('button', { name: '言語' }).click()
    await expect(settings.getByText(
      '同じ言語では通訳せず、録音・文字起こし・議事録を続けます。'
    )).toBeVisible()
    await expect(settings.locator('.local-translation-readiness')).toHaveCount(0)
    await page.screenshot({
      path: join(output, 'personal-english-minutes-mode-1280x640.png'),
      animations: 'disabled'
    })
  } finally {
    await app.close()
  }
})
