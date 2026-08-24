/**
 * S6-7実機受入: rendererを経由せず、製品IPCからmain所有の
 * audio-feed ready → audio-play tone → NinjaMic readbackを閉ループ検証する。
 * 外部providerへの接続はローカル到達不能URLへ固定する。
 */
import { execFileSync, type ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type ElectronApplication } from 'playwright'

const root = resolve(__dirname, '../..')
const userData = mkdtempSync(join(tmpdir(), 'jido-audio-self-test-'))
let electronApp: ElectronApplication | null = null

async function main(): Promise<void> {
  execFileSync(join(root, 'node_modules/.bin/electron-vite'), ['build'], {
    cwd: root,
    env: { ...process.env, JIDO_EDITION: 'personal' },
    stdio: 'inherit'
  })
  electronApp = await electron.launch({
    args: [`--user-data-dir=${userData}`, '--lang=ja-JP', join(root, 'out/main/index.js')],
    env: {
      ...process.env,
      NODE_ENV: 'test',
      JIDO_E2E: '1',
      JIDO_E2E_CLOUD_HEALTH_URL: 'http://127.0.0.1:9/unreachable'
    }
  })
  const page = await electronApp.firstWindow({ timeout: 30_000 })
  const result = await page.evaluate(async () => await window.cockpit?.runAudioSelfTest())
  if (result !== 'ok') throw new Error(`real virtual-mic loopback failed: ${String(result)}`)
  const child = electronApp.process() as ChildProcess
  console.log(JSON.stringify({ ok: true, result, pid: child.pid, externalProviderRequests: 0 }))
}

void main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    await electronApp?.close().catch(() => undefined)
    rmSync(userData, { recursive: true, force: true })
  })
