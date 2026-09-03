import { _electron as electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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

test('Commercial header separates actions from state and remains composed at release widths', async () => {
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
      JIDO_E2E_UI_PARITY: '1',
      JIDO_PROCESSING_MODE: 'local'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.getByRole('button', { name: 'ログイン', exact: true }).waitFor()
    const summary = page.locator('[data-commercial-header-status]')
    await expect(summary.getByRole('button')).toHaveCount(1)
    await expect(summary.locator('.badge')).toHaveCount(0)
    await expect(summary.locator('[data-commercial-cloud-availability]')).toHaveText('ローカル処理')
    await expect(summary.locator('[data-commercial-cloud-availability]')).toHaveAttribute(
      'data-commercial-cloud-availability', 'login-required'
    )
    await expect(page.locator('header .status')).not.toContainText('ログイン後に利用状況')
    await expect(page.locator('header .status')).not.toContainText('モード:')
    await expect(page.locator('header .status')).not.toContainText('クラウド利用:')

    await expect(page.getByRole('switch')).toHaveCount(0)
    await expect(page.locator('header')).not.toContainText('音声を保存')
    await expect(page.locator('header')).not.toContainText('同時通訳')
    await expect(page.locator('.header-overflow-button')).toBeVisible()
    await expect(page.locator('button.settings-btn').locator('svg')).toHaveCount(1)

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
      await expect(page.locator('.headerbar')).toBeVisible()
      const geometry = await page.locator('.headerbar').evaluate((header) => {
        const controls = [...header.querySelectorAll<HTMLElement>('button, select')]
        return {
          documentWidth: document.documentElement.scrollWidth,
          viewportWidth: innerWidth,
          headerHeight: header.getBoundingClientRect().height,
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
      JIDO_E2E_UI_PARITY: '1',
      JIDO_PROCESSING_MODE: 'local'
    }
  })
  try {
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 640 })
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
    const header = page.locator('.headerbar')
    await expect(header).toBeVisible()
    await expect(header.getByRole('button', { name: '料金と利用状況' })).toHaveCount(0)
    await expect(header.locator('.header-service-state')).toHaveText('ローカル処理')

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
  } finally {
    await app.close()
  }
})
