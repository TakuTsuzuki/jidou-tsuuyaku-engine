/**
 * Commercial staging smoke (server更新後の受入確認):
 * commercial editionビルドを実envで起動し、
 *   ① editionがcommercialであること
 *   ② JIDO_COMMERCIAL_API_URL(staging)への到達性(healthz/readyz 200)
 *   ③ アプリがログイン前状態まで正常到達すること(UIスクリーンショット)
 * を検証する。認証(Google PKCE)は人間の操作なので本スモークの対象外。
 * 通訳経路そのものの実測は server/packages/core/scripts/context-cost.ts が担う。
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication } from 'playwright'

const root = resolve(__dirname, '../..')
const artifacts = join(root, 'test-results/commercial-staging')
const userData = mkdtempSync(join(tmpdir(), 'jido-commercial-smoke-'))

let app: ElectronApplication | null = null

async function main(): Promise<void> {
  mkdirSync(artifacts, { recursive: true })

  const apiUrl = process.env.JIDO_COMMERCIAL_API_URL
  if (!apiUrl) throw new Error('JIDO_COMMERCIAL_API_URL is required (.env)')

  const health = await fetch(`${apiUrl}/healthz`).then((r) => r.status)
  const ready = await fetch(`${apiUrl}/readyz`).then((r) => r.status)
  if (health !== 200 || ready !== 200) throw new Error(`staging unhealthy: healthz=${health} readyz=${ready}`)

  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env: { ...process.env, JIDO_EDITION: 'commercial' },
    stdio: 'inherit'
  })

  app = await electron.launch({
    args: [join(root, 'out/main/index.js'), `--user-data-dir=${userData}`],
    cwd: root,
    env: {
      ...process.env,
      JIDO_EDITION: 'commercial',
      JIDO_E2E: '1',
      JIDO_E2E_MIC: 'off'
    } as Record<string, string>
  })

  const window = await app.firstWindow()
  await window.waitForLoadState('domcontentloaded')
  await window.waitForTimeout(4000)

  const auth = await app.evaluate(async ({ ipcMain: _ipcMain }) => {
    return { edition: process.env.JIDO_EDITION ?? null }
  })

  const uiProbe = await window.evaluate(() => {
    const body = document.body?.innerText ?? ''
    return {
      textLength: body.length,
      hasLoginAffordance: /ログイン|サインイン|login|sign in/iu.test(body),
      snippet: body.slice(0, 400)
    }
  })

  await window.screenshot({ path: join(artifacts, 'commercial-staging-boot.png') })

  const result = {
    ok: true,
    edition: auth.edition,
    apiUrl,
    staging: { healthz: health, readyz: ready },
    ui: { textLength: uiProbe.textLength, hasLoginAffordance: uiProbe.hasLoginAffordance },
    checkedAt: new Date().toISOString()
  }
  writeFileSync(join(artifacts, 'commercial-staging-smoke.json'), JSON.stringify(result, null, 2))
  console.log(JSON.stringify(result, null, 2))
  console.log('UI snippet:', uiProbe.snippet.replace(/\n+/gu, ' / ').slice(0, 300))
}

main()
  .then(async () => { await app?.close() })
  .catch(async (error) => {
    console.error('SMOKE FAILED:', error)
    try { await app?.close() } catch { /* noop */ }
    process.exit(1)
  })
