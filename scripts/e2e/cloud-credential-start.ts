/**
 * Non-acceptance mock regression for the user-reported sequence:
 * local -> save a new API key -> automatic cloud selection -> Start.
 *
 * Uses a dummy key, a loopback-only cloud-health probe and localWhisper as the
 * STT transport, so no external provider request or paid API call is made.
 * This fixture-backed check must never be reported as LE2E-07 acceptance.
 */
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect } from '@playwright/test'
import { _electron as electron, type ElectronApplication } from 'playwright'
import { catalogFixture } from '../../tests/fixtures/languageCatalog'

const root = resolve(__dirname, '../..')
const artifacts = join(root, 'test-results/runtime-audio')
const userData = mkdtempSync(join(tmpdir(), 'jido-cloud-credential-'))
if (process.argv.includes('--leave-open')) {
  throw new Error('mock-provider E2E app must not be left open as a product window')
}
const directCatalog = {
  ...catalogFixture,
  capabilities: catalogFixture.capabilities.map((capability) =>
    capability.path === 'relay' ? { ...capability, id: capability.id.replace(/:relay$/u, ':direct'), path: 'direct' as const } : capability
  )
}

let app: ElectronApplication | null = null
let localProviderRequests = 0
let localProbeRequests = 0

async function main(): Promise<void> {
  mkdirSync(artifacts, { recursive: true })
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env: { ...process.env, JIDO_EDITION: 'personal' },
    stdio: 'inherit'
  })

  const probe = createServer((request, response) => {
    localProbeRequests += 1
    if (request.method === 'POST' && request.url?.includes('/chat/completions')) {
      localProviderRequests += 1
      request.resume()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: 'chatcmpl-local-e2e',
        object: 'chat.completion',
        created: 0,
        model: 'local-e2e',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }
      }))
      return
    }
    response.writeHead(204)
    response.end()
  })
  await new Promise<void>((resolveReady) => probe.listen(0, '127.0.0.1', resolveReady))
  const address = probe.address()
  if (!address || typeof address === 'string') throw new Error('probe did not bind')

  try {
    // Runtime fixture injection is accepted only under the three-part gate:
    // JIDO_E2E=1 && NODE_ENV=test && !app.isPackaged.
    const runtimeEnv: Record<string, string> = {
      ...process.env,
      NODE_ENV: 'test',
      JIDO_E2E: '1',
      JIDO_E2E_LANGUAGE_LOCALE: 'ja-JP',
      JIDO_E2E_CLOUD_HEALTH_URL: `http://127.0.0.1:${address.port}/health`,
      OPENAI_BASE_URL: `http://127.0.0.1:${address.port}/v1`,
      JIDO_STT_ENGINE: 'localWhisper',
      JIDO_LANGUAGE_FIXTURE: JSON.stringify(directCatalog)
    }
    // The test must prove the GUI save transition rather than inherit a real
    // credential from the shell. The dummy value is entered only through UI.
    delete runtimeEnv.OPENAI_API_KEY
    app = await electron.launch({
      cwd: userData,
      args: [`--user-data-dir=${userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')],
      env: runtimeEnv
    })
    const page = await app.firstWindow({ timeout: 30_000 })
    await page.locator('[data-language-shared-root="header"]').waitFor({ timeout: 30_000 })
    const initialPair = await page.evaluate(() => ({
      self: (document.querySelector('select[aria-label="自分の言語"]') as HTMLSelectElement | null)?.value,
      other: (document.querySelector('select[aria-label="相手の言語"]') as HTMLSelectElement | null)?.value
    }))
    const fixtureLanguages = new Set(['en', 'ja', 'zh-Hans', 'ko'])
    if (
      !initialPair.self || !initialPair.other ||
      !fixtureLanguages.has(initialPair.self) || !fixtureLanguages.has(initialPair.other) ||
      initialPair.self === initialPair.other
    ) {
      throw new Error(`invalid V2 header pair: ${JSON.stringify(initialPair)}`)
    }

    await page.locator('.settings-btn').click()
    const settings = page.getByRole('dialog', { name: '設定' })
    await settings.getByRole('radio', { name: /^ローカル/u }).check()
    await page.waitForFunction(async () => (await window.cockpit?.getSettings())?.processingMode === 'local')

    await settings.locator('input[type="password"]').fill('sk-e2e-dummy-never-sent')
    await settings.getByRole('button', { name: '保存', exact: true }).click()
    await page.waitForFunction(async () => {
      const value = await window.cockpit?.getSettings()
      return value?.hasOpenaiKey === true && value.processingMode === 'cloud'
    })
    await page.waitForFunction(async () => {
      const value = await window.cockpit?.getStatus()
      // 旧 AppStatus.processingMode/cloudActive は processingState(root 処理モード状態モデル)へ統合済み
      return value?.processingState.kind === 'boost_active'
    })
    await expect(settings.getByRole('radio', { name: /^クラウド/u })).toBeChecked({ timeout: 10_000 })

    // S6-7/S32-4: 実効cloudの診断表示と、長い説明で操作が画面外へ
    // 押し出されないことを実Electronで固定する。模擬providerアプリは残さない。
    await page.setViewportSize({ width: 1_118, height: 450 })
    await settings.locator('button', { hasText: '診断を開く' }).click()
    const guide = page.getByText('音声セットアップ', { exact: true }).locator('..')
    await expect(guide.getByText(/OpenAI Realtime transcription/u)).toBeVisible()
    await expect(guide.getByText(/接続できない場合のみローカルWhisper/u)).toBeVisible()
    const layout = await guide.evaluate((element) => {
      const modal = element as HTMLElement
      const scroll = modal.querySelector<HTMLElement>('.modal-scroll-content')
      const actions = modal.querySelector<HTMLElement>('.modal-actions')
      if (!scroll || !actions) throw new Error('setup guide layout boundary missing')
      const modalRect = modal.getBoundingClientRect()
      const actionsRect = actions.getBoundingClientRect()
      return {
        viewportHeight: window.innerHeight,
        modalTop: modalRect.top,
        modalBottom: modalRect.bottom,
        actionsBottom: actionsRect.bottom,
        actionsHeight: actionsRect.height,
        scrollable: scroll.scrollHeight > scroll.clientHeight
      }
    })
    if (
      layout.modalTop < 0 ||
      layout.modalBottom > layout.viewportHeight ||
      layout.actionsBottom > layout.viewportHeight ||
      layout.actionsHeight < 28 ||
      !layout.scrollable
    ) {
      throw new Error(`setup guide clipped: ${JSON.stringify(layout)}`)
    }
    const setupScreenshot = join(artifacts, 'setup-guide-cloud.png')
    await page.screenshot({ path: setupScreenshot })
    await guide.getByRole('button', { name: '閉じる', exact: true }).click()

    const start = page.getByRole('button', { name: '● 開始', exact: true })
    await start.click()
    await page.getByRole('button', { name: '■ 停止', exact: true }).waitFor({ timeout: 15_000 })
    const runtime = await page.evaluate(async () => await window.cockpit?.getStatus())
    if (!runtime?.listening || runtime.processingState.kind !== 'boost_active') {
      throw new Error(`cloud start state mismatch: ${JSON.stringify(runtime)}`)
    }
    await page.screenshot({ path: join(artifacts, 'cloud-credential-start.png') })
    await page.getByRole('button', { name: '■ 停止', exact: true }).click()
    await start.waitFor({ timeout: 15_000 })

    console.log(JSON.stringify({
      ok: true,
      savedMode: 'cloud',
      cloudActive: true,
      startReachedListening: true,
      externalProviderRequests: 0,
      localProviderRequests,
      localProbeRequests,
      fixtureBackedNonAcceptance: true,
      setupScreenshot,
      screenshot: join(artifacts, 'cloud-credential-start.png')
    }))
  } finally {
    probe.close()
  }
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await app?.close().catch(() => undefined)
    rmSync(userData, { recursive: true, force: true })
  })
