import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const root = process.cwd()
const nodeBin = dirname(process.execPath)
const electronVite = [
  join(root, 'node_modules/.bin/electron-vite'),
  join(root, '../../node_modules/.bin/electron-vite')
].find(existsSync) ?? join(root, 'node_modules/.bin/electron-vite')
const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex')
const personalAx = new Map<'empty-controls' | 'active-transcript', string>()

const remote = {
  id: 'visual-remote',
  speaker: 'S1',
  lang: 'en',
  text: 'We will ship the revised proposal by Friday.',
  isFinal: true,
  startMs: 1_000,
  translationStates: { ja: 'running' }
}

const me = {
  id: 'visual-me',
  speaker: 'me',
  lang: 'ja',
  text: '了解しました。費用と日程も今日中に確認します。',
  isFinal: true,
  startMs: 2_000,
  translations: { en: 'Understood. I will confirm the cost and schedule today.' },
  translationStates: { en: 'done' }
}

function commercialAuthority(directory: string): NodeJS.ProcessEnv {
  const publishableKey = 'sb_publishable_transcript_visual_fixture'
  const shared = {
    releaseTargetId: 'commercial-live-initial',
    endpointClass: 'live',
    apiOrigin: 'https://relay.example.test',
    supabaseOrigin: 'https://auth.example.test',
    credentialIssuerId: 'project_transcript_visual_fixture',
    stripeAccountRef: 'account_transcript_visual_fixture',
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

test.describe.configure({ mode: 'serial' })

for (const edition of ['personal', 'commercial'] as const) {
  test(`${edition}: transcript format and speaker controls survive all visual states`, async () => {
    test.setTimeout(150_000)
    execFileSync(electronVite, ['build'], {
      cwd: root,
      env: { ...process.env, PATH: `${nodeBin}:${process.env.PATH ?? ''}`, JIDO_EDITION: edition },
      stdio: 'inherit'
    })

    const userData = mkdtempSync(join(tmpdir(), `jido-${edition}-transcript-display-`))
    writeFileSync(join(userData, 'settings.json'), `${JSON.stringify({ uiLanguage: 'ja' })}\n`)
    writeFileSync(join(userData, 'language-preferences-v2.json'), `${JSON.stringify({
      schemaVersion: 2,
      revision: 1,
      selfLanguage: 'ja',
      otherLanguage: 'en',
      selfLanguageSource: 'user',
      v1MtimeAtMigration: null
    })}\n`)
    const networkRequests: string[] = []
    const app = await electron.launch({
      args: [`--user-data-dir=${userData}`, join(root, 'out/main/index.js')],
      env: {
        ...process.env,
        ...(edition === 'commercial' ? commercialAuthority(userData) : {}),
        PATH: `${nodeBin}:${process.env.PATH ?? ''}`,
        NODE_ENV: 'test',
        JIDO_EDITION: edition,
        JIDO_E2E: '1',
        JIDO_E2E_UI_LANGUAGE: 'ja',
        JIDO_E2E_UI_PARITY: '1',
        JIDO_E2E_COMMERCIAL_UI_PREVIEW: edition === 'commercial' ? '1' : '0',
        JIDO_PROCESSING_MODE: 'local'
      }
    })

    try {
      const page = await app.firstWindow()
      page.on('request', (request) => {
        if (/^https?:/u.test(request.url())) networkRequests.push(request.url())
      })
      await expect(page.locator('.cockpit')).toBeVisible()
      const format = page.getByRole('group', { name: '発言ログの表示形式' })
      const speakers = page.getByRole('group', { name: '発言ログの発話者' })
      await expect(format.getByRole('button')).toHaveCount(2)
      await expect(speakers.getByRole('button')).toHaveCount(3)
      await expect(page.getByRole('button', { name: '訳＋原文' })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: '両方' })).toHaveAttribute('aria-pressed', 'true')
      const emptyControlsAx = await page.locator('.transcript-display-controls').ariaSnapshot()
      if (edition === 'personal') personalAx.set('empty-controls', emptyControlsAx)
      else expect(emptyControlsAx).toBe(personalAx.get('empty-controls'))

      const output = join(root, 'test-results/ui-ux/transcript-display')
      mkdirSync(output, { recursive: true })

      await page.setViewportSize({ width: 320, height: 900 })
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
      await expect(page.getByText(/「● 開始」/u)).toBeVisible()
      await assertControlGeometry(page, `${edition}-empty-light-320`)
      await page.screenshot({
        path: join(output, `${edition}-empty-light-320x900.png`), animations: 'disabled'
      })

      await app.evaluate(({ BrowserWindow }, payload) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('listen:transcript', payload)
      }, remote)
      await page.setViewportSize({ width: 934, height: 811 })
      await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' })
      await expect(page.getByText(/日本語訳を生成中/u)).toBeVisible()
      await assertControlGeometry(page, `${edition}-loading-dark-934`)
      await page.screenshot({
        path: join(output, `${edition}-loading-dark-934x811.png`), animations: 'disabled'
      })

      await app.evaluate(({ BrowserWindow }, payload) => {
        const window = BrowserWindow.getAllWindows()[0]
        window?.webContents.send('listen:translation', {
          segmentId: 'visual-remote',
          lang: 'ja',
          text: '金曜日までに修正版の提案書を送付します。',
          done: true,
          state: 'done'
        })
        window?.webContents.send('listen:transcript', payload)
      }, me)
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.locator('[data-seg-id="visual-remote"] .seg-body > div'))
        .toHaveText(['金曜日までに修正版の提案書を送付します。', remote.text])
      await expect(page.locator('[data-speaker="remote"]')).toBeVisible()
      await expect(page.locator('[data-speaker="me"]')).toBeVisible()
      await assertControlGeometry(page, `${edition}-active-dark-1440`)
      await page.screenshot({
        path: join(output, `${edition}-active-dark-1440x900.png`), animations: 'disabled'
      })

      const original = page.getByRole('button', { name: '原文', exact: true })
      await page.getByRole('button', { name: '訳＋原文' }).focus()
      await page.keyboard.press('Tab')
      await expect(original).toBeFocused()
      await page.keyboard.press('Space')
      await expect(original).toHaveAttribute('aria-pressed', 'true')
      const meOnly = page.getByRole('button', { name: '自分のみ' })
      await meOnly.focus()
      await page.keyboard.press('Space')
      await expect(meOnly).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('[data-speaker="remote"]')).toHaveCount(0)
      await expect(page.locator('[data-speaker="me"]')).toBeVisible()

      await expect.poll(() => {
        const settings = JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as {
          transcriptDisplay?: unknown
        }
        return settings.transcriptDisplay
      }).toEqual({ format: 'original', speakers: 'me' })

      await page.reload()
      await expect(page.getByRole('button', { name: '原文', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.getByRole('button', { name: '自分のみ' })).toHaveAttribute('aria-pressed', 'true')

      await page.getByRole('button', { name: '訳＋原文' }).click()
      await page.getByRole('button', { name: '両方' }).click()
      await app.evaluate(({ BrowserWindow }, payload) => {
        const window = BrowserWindow.getAllWindows()[0]
        for (const segment of payload) window?.webContents.send('listen:transcript', segment)
      }, [
        { ...remote, translations: { ja: '金曜日までに修正版の提案書を送付します。' }, translationStates: { ja: 'done' } },
        me
      ])
      await page.setViewportSize({ width: 320, height: 900 })
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
      await expect(page.locator('[data-speaker="remote"]')).toBeVisible()
      await expect(page.locator('[data-speaker="me"]')).toBeVisible()
      await assertControlGeometry(page, `${edition}-active-light-320`)
      const activeTranscriptAx = await page.locator('.listen').ariaSnapshot()
      if (edition === 'personal') personalAx.set('active-transcript', activeTranscriptAx)
      else expect(activeTranscriptAx).toBe(personalAx.get('active-transcript'))
      await page.screenshot({
        path: join(output, `${edition}-active-light-320x900.png`), animations: 'disabled'
      })

      expect(networkRequests).toEqual([])
      expect(app.windows()).toHaveLength(1)
    } finally {
      await app.close()
    }
  })
}

async function assertControlGeometry(page: Page, label: string): Promise<void> {
  const geometry = await page.locator('.transcript-display-controls').evaluate((container) => ({
    documentWidth: document.documentElement.scrollWidth,
    viewportWidth: innerWidth,
    controls: [...container.querySelectorAll<HTMLElement>('button')].map((button) => {
      const rect = button.getBoundingClientRect()
      const centerX = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2))
      const centerY = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))
      const hit = document.elementFromPoint(centerX, centerY)
      return { left: rect.left, right: rect.right, width: rect.width, height: rect.height, hit: hit === button || button.contains(hit) }
    })
  }))
  expect(geometry.documentWidth, `${label}: document width`).toBeLessThanOrEqual(geometry.viewportWidth)
  for (const control of geometry.controls) {
    expect(control.left, `${label}: left`).toBeGreaterThanOrEqual(0)
    expect(control.right, `${label}: right`).toBeLessThanOrEqual(geometry.viewportWidth)
    expect(control.width, `${label}: width`).toBeGreaterThanOrEqual(28)
    expect(control.height, `${label}: height`).toBeGreaterThanOrEqual(28)
    expect(control.hit, `${label}: hit`).toBe(true)
  }
}
