import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ensureServer,
  isPortAlive,
  managedServerProcess,
  managedServerPid,
  stopAllServers,
  type WhisperPoolConfig
} from '../src/main/pipeline/stt/serverPool'

/**
 * S1-5改2: 非所有whisper-serverの乗っ取り。
 * 実地2026-08-10: 異常終了で孤児化した3日前のwhisper-server(旧リポジトリパス起動)が
 * ポートを占拠し、アプリが黙って相乗り→古いビルド・設定で書き起こされる事故。
 * 「非所有サーバはkillして自前でspawnし直す」ことを機構で保証する。
 */

// 他テスト・実サービス(8178/8179)と衝突しない試験用ポート
const PORT_TAKEOVER = 18763
const PORT_FRESH = 18764
const PORT_NO_TAKEOVER = 18765

const SERVER_JS = `
const http = require('node:http')
const portIdx = process.argv.indexOf('--port')
const port = Number(process.argv[portIdx + 1])
http.createServer((_req, res) => res.end(process.env.FAKE_BODY ?? 'OWNED')).listen(port, '127.0.0.1')
`

function makeFakeWhisperBin(dir: string): string {
  const serverJs = join(dir, 'fake-whisper.js')
  writeFileSync(serverJs, SERVER_JS)
  const bin = join(dir, 'fake-whisper.sh')
  writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${serverJs}" "$@"\n`)
  chmodSync(bin, 0o755)
  return bin
}

function startSquatter(port: number): ChildProcess {
  return spawn(process.execPath, ['-e', SERVER_JS, '--', '--port', String(port)], {
    env: { ...process.env, FAKE_BODY: 'SQUATTER' },
    stdio: 'ignore'
  })
}

async function waitFor(cond: () => Promise<boolean> | boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cond()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('condition not met in time')
}

async function bodyOf(port: number): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })
  return res.text()
}

const cfg = (port: number): WhisperPoolConfig => ({
  serverBin: makeFakeWhisperBin(mkdtempSync(join(tmpdir(), 'fake-whisper-'))),
  modelPath: '/dev/null',
  threads: 1,
  ports: { remote: port, my: port },
  inferenceTimeoutMs: 30_000
})

let squatter: ChildProcess | null = null

afterEach(() => {
  stopAllServers()
  if (squatter && squatter.exitCode === null) squatter.kill('SIGKILL')
  squatter = null
})

describe('S1-5改2: whisperポートの非所有サーバ乗っ取り', () => {
  it('ポートを占拠する非所有サーバをkillし、自前サーバへ置き換える', async () => {
    squatter = startSquatter(PORT_TAKEOVER)
    await waitFor(() => isPortAlive(PORT_TAKEOVER), 5_000)
    expect(await bodyOf(PORT_TAKEOVER)).toBe('SQUATTER')

    const poolCfg = cfg(PORT_TAKEOVER)
    await ensureServer(poolCfg, 'remote')

    expect(await bodyOf(PORT_TAKEOVER)).toBe('OWNED')
    expect(managedServerPid(poolCfg, 'remote')).not.toBeNull()
    expect(managedServerProcess(poolCfg, 'remote')?.pid)
      .toBe(managedServerPid(poolCfg, 'remote'))
    // シグナル死はexitCodeでなくsignalCodeに載る
    await waitFor(() => squatter!.exitCode !== null || squatter!.signalCode !== null, 3_000)
  }, 15_000)

  it('自プロセス所有のサーバは殺さず再利用する(spawnし直さない)', async () => {
    const poolCfg = cfg(PORT_FRESH)
    await ensureServer(poolCfg, 'remote')
    const firstPid = managedServerPid(poolCfg, 'remote')
    expect(firstPid).not.toBeNull()

    await ensureServer(poolCfg, 'remote')
    expect(managedServerPid(poolCfg, 'remote')).toBe(firstPid)
    expect(await bodyOf(PORT_FRESH)).toBe('OWNED')
  }, 15_000)

  it('空きポートには普通にspawnする', async () => {
    const poolCfg = cfg(PORT_FRESH)
    await ensureServer(poolCfg, 'my')
    expect(await bodyOf(PORT_FRESH)).toBe('OWNED')
  }, 15_000)

  it('回帰runnerは非所有portをkillせずREDへ閉じる', async () => {
    squatter = startSquatter(PORT_NO_TAKEOVER)
    await waitFor(() => isPortAlive(PORT_NO_TAKEOVER), 5_000)

    const poolCfg = { ...cfg(PORT_NO_TAKEOVER), allowPortTakeover: false }
    await expect(ensureServer(poolCfg, 'remote')).rejects.toThrow('already in use')

    expect(await bodyOf(PORT_NO_TAKEOVER)).toBe('SQUATTER')
    expect(managedServerPid(poolCfg, 'remote')).toBeNull()
    expect(managedServerProcess(poolCfg, 'remote')).toBeNull()
    expect(squatter.exitCode).toBeNull()
    expect(squatter.signalCode).toBeNull()
  }, 15_000)
})
