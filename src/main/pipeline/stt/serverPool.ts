import { spawn, type ChildProcess } from 'node:child_process'

/**
 * S1-9: whisper-serverのチャンネル別プロセスプール。
 * whisper-serverは/inference全体を単一mutexで直列化するため、単一プロセス共有では
 * 自分chのpartial推論が相手chのfinalを数秒〜十数秒ブロックする(「自分が話すと
 * 相手の書き起こしが落ちる」実地バグの主因)。相手ch専用と自分ch/Speak共用の
 * 2プロセスへ分離し、相手chの推論が他レーンに一切ブロックされないことを保証する。
 */
export type WhisperChannel = 'remote' | 'my'

export interface WhisperPoolConfig {
  serverBin: string
  modelPath: string
  threads: number
  /** チャンネル→ポート(config.localWhisper.ports に集約) */
  ports: Record<WhisperChannel, number>
}

const servers = new Map<number, ChildProcess>()

/**
 * S1-5: プロセスが生きていてもポートが死んでいれば再起動する(外部killや異常終了への耐性)。
 * S1-5改: 別プロセス(前回起動・E2E)のサーバが既にポートで応答するなら再利用する。
 * 盲目的にspawnするとbindできない子が応答待ちのまま蓄積する(実地で15プロセスのリーク)。
 */
export async function ensureServer(cfg: WhisperPoolConfig, channel: WhisperChannel): Promise<number> {
  const port = cfg.ports[channel]
  const existing = servers.get(port)
  if (existing && existing.exitCode === null) {
    if (await isPortAlive(port)) return port
    existing.kill()
    servers.delete(port)
  }
  if (await isPortAlive(port)) return port
  const child = spawn(
    cfg.serverBin,
    [
      '-m', cfg.modelPath,
      '--port', String(port),
      '-t', String(cfg.threads),
      '--no-fallback', // temperature fallback無効(レイテンシ優先)
      '-bs', '1' // greedy(レイテンシ優先)
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  child.stderr?.on('data', () => {})
  child.on('exit', () => {
    if (servers.get(port) === child) servers.delete(port)
  })
  servers.set(port, child)
  await waitForPort(port, 30_000)
  return port
}

/** アプリ終了時に呼ぶ(main/index.tsのwill-quit) */
export function stopAllServers(): void {
  for (const child of servers.values()) child.kill()
  servers.clear()
}

/** S20-11: ベンチがこのプロセス所有のserver PIDをRSS計測へ使う。外部再利用時はnull。 */
export function managedServerPid(
  cfg: WhisperPoolConfig,
  channel: WhisperChannel
): number | null {
  return servers.get(cfg.ports[channel])?.pid ?? null
}

export async function isPortAlive(port: number): Promise<boolean> {
  try {
    await fetch(`http://127.0.0.1:${port}/`, {
      method: 'GET',
      signal: AbortSignal.timeout(1000)
    })
    return true
  } catch {
    return false
  }
}

async function waitForPort(port: number, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isPortAlive(port)) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`whisper-server did not start on port ${port} within ${timeoutMs}ms`)
}
