import { execFile, spawn, type ChildProcess } from 'node:child_process'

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
  /** 1回の/inference上限。超過は既存の再取得+1回retryへ合流する。 */
  inferenceTimeoutMs: number
  /** 回帰runnerは動作中アプリのport/PIDに作用しないためfalseに固定する。 */
  allowPortTakeover?: boolean
}

interface ServerEntry {
  child: ChildProcess | null
  pending: Promise<number> | null
}

const servers = new Map<number, ServerEntry>()

/**
 * S1-5: プロセスが生きていてもポートが死んでいれば再起動する(外部killや異常終了への耐性)。
 * S1-5改2: 非所有サーバは再利用せず乗っ取る(kill→自前spawn)。
 * 旧「応答するなら再利用」(S1-5改)は、異常終了で孤児化した過去起動のwhisper-server
 * (古いビルド・古いモデル設定の可能性がある)へ黙って相乗りし、原因不明の品質劣化を
 * 起こした(実地2026-08-10: 3日前の旧リポジトリパスのサーバがポートを占拠)。
 * 乗っ取り方式なら孤児は次回起動時に自己修復され、盲目spawnのbind失敗リーク
 * (実地で15プロセスの蓄積)も起こらない。
 */
export function ensureServer(cfg: WhisperPoolConfig, channel: WhisperChannel): Promise<number> {
  const port = cfg.ports[channel]
  let entry = servers.get(port)
  if (entry?.pending) return entry.pending
  if (!entry) {
    entry = { child: null, pending: null }
    servers.set(port, entry)
  }
  const owned = entry
  const checkActive = (): void => {
    if (servers.get(port) !== owned) throw new Error('whisper-server startup cancelled')
  }
  // Reserve the lane before the first readiness probe, including health checks on an existing child.
  owned.pending = (async () => {
    const existing = owned.child
    if (existing && existing.exitCode === null && existing.signalCode === null) {
      const alive = await isPortAlive(port)
      checkActive()
      if (alive) return port
      owned.child = null
      existing.kill()
    }
    const occupied = await isPortAlive(port)
    checkActive()
    if (occupied) {
      if (cfg.allowPortTakeover === false) throw new Error(`port ${port} is already in use`)
      await takeoverPort(port, checkActive)
      checkActive()
    }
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
    owned.child = child
    let failure: Error | null = null
    child.stderr?.on('data', () => {})
    child.on('error', (error) => { failure = error })
    child.on('exit', () => {
      failure ??= new Error('whisper-server exited before becoming ready')
      if (servers.get(port) === owned && owned.child === child) servers.delete(port)
    })
    await waitForPort(port, 30_000, () => {
      checkActive()
      if (failure) throw failure
    })
    return port
  })().catch((error) => {
    if (servers.get(port) === owned) {
      servers.delete(port)
      owned.child?.kill()
    }
    throw error
  }).finally(() => { owned.pending = null })
  return owned.pending
}

/** アプリ終了時に呼ぶ(main/index.tsのwill-quit) */
export function stopAllServers(): void {
  const entries = [...servers.values()]
  servers.clear()
  for (const entry of entries) entry.child?.kill()
}

/** OWNER端末回帰gateがPID再利用を跨がず、自分の子processだけを待つためのhandle。 */
export function managedServerProcess(
  cfg: WhisperPoolConfig,
  channel: WhisperChannel
): ChildProcess | null {
  return servers.get(cfg.ports[channel])?.child ?? null
}

/** S20-11: ベンチがこのプロセス所有のserver PIDをRSS計測へ使う。外部再利用時はnull。 */
export function managedServerPid(
  cfg: WhisperPoolConfig,
  channel: WhisperChannel
): number | null {
  return servers.get(cfg.ports[channel])?.child?.pid ?? null
}

/**
 * S1-5改2: ポートを占拠している非所有プロセスを止めて解放を待つ。
 * SIGTERM→猶予→SIGKILLの2段階。自プロセスは対象外(誤爆防止)。
 */
async function takeoverPort(port: number, checkActive: () => void): Promise<void> {
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    const owners = await listPortOwners(port)
    checkActive()
    for (const pid of owners) {
      if (pid === process.pid) continue
      try {
        process.kill(pid, signal)
      } catch {
        // 既に死んでいる・権限なし: 解放待ちで判定する
      }
    }
    const deadline = Date.now() + (signal === 'SIGTERM' ? 3_000 : 2_000)
    while (Date.now() < deadline) {
      const alive = await isPortAlive(port)
      checkActive()
      if (!alive) return
      await new Promise((r) => setTimeout(r, 100))
    }
  }
  throw new Error(`port ${port} is held by another process and could not be reclaimed`)
}

async function listPortOwners(port: number): Promise<number[]> {
  const stdout = await new Promise<string>((resolve) => {
    execFile(
      '/usr/sbin/lsof',
      ['-t', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN'],
      (_err, out) => resolve(typeof out === 'string' ? out : '')
    )
  })
  return stdout
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => Number.isInteger(pid) && pid > 0)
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

async function waitForPort(port: number, timeoutMs: number, checkActive: () => void): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    checkActive()
    const alive = await isPortAlive(port)
    checkActive()
    if (alive) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`whisper-server did not start on port ${port} within ${timeoutMs}ms`)
}
