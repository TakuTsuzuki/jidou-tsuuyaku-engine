import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { config } from '../config'

export type LlamaServerConfig = typeof config.localLlm

let child: ChildProcess | null = null
let starting: Promise<void> | null = null

/** S20-3: llama-serverの/healthがready(HTTP 200)かを確認する。 */
export async function isLlamaAlive(port = config.localLlm.port): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1000)
    })
    return res.status === 200
  } catch {
    return false
  }
}

/**
 * S20-3: 既存プロセスを再利用し、死んでいる時だけllama-serverを起動する。
 * 同時呼び出しは単一の起動Promiseへ合流する。
 */
export async function ensureLlamaServer(cfg: LlamaServerConfig = config.localLlm): Promise<void> {
  if (await isLlamaAlive(cfg.port)) return
  if (starting) return starting
  starting = startServer(cfg).finally(() => {
    starting = null
  })
  return starting
}

async function startServer(cfg: LlamaServerConfig): Promise<void> {
  if (!existsSync(cfg.serverBin)) {
    throw new Error(`llama-serverがありません: ${cfg.serverBin} (npm run setup:llama)`)
  }
  if (!existsSync(cfg.modelPath)) {
    throw new Error(`ローカルLLMモデルがありません: ${cfg.modelPath} (npm run setup:llama)`)
  }

  const spawned = spawn(
    cfg.serverBin,
    [
      '-m',
      cfg.modelPath,
      '--port',
      String(cfg.port),
      '-c',
      String(cfg.ctxSize),
      '--parallel',
      String(cfg.parallel),
      '-t',
      String(cfg.threads),
      '--no-webui',
      '--jinja'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  )
  child = spawned
  spawned.stderr?.resume()

  let spawnError: Error | null = null
  spawned.once('error', (err) => {
    spawnError = err
  })

  const deadline = Date.now() + cfg.startupTimeoutMs
  try {
    while (Date.now() < deadline) {
      if (spawnError) throw spawnError
      if (spawned.exitCode !== null) {
        throw new Error(`llama-serverが準備前に終了しました(exit ${spawned.exitCode})`)
      }
      if (await isLlamaAlive(cfg.port)) return
      await delay(250)
    }
    throw new Error(`llama-serverの起動が${cfg.startupTimeoutMs}ms以内に完了しませんでした`)
  } catch (err) {
    if (child === spawned) child = null
    if (spawned.exitCode === null) spawned.kill('SIGTERM')
    throw err
  }
}

/** S20-3: このプロセスがspawnしたllama-serverだけを停止する(外部既存serverは所有しない)。 */
export function stopLlamaServer(): void {
  const running = child
  child = null
  if (running?.exitCode === null) running.kill('SIGTERM')
}

/** S20-11: ベンチがこのプロセス所有のllama PIDをRSS計測へ使う。外部再利用時はnull。 */
export function managedLlamaServerPid(): number | null {
  return child?.pid ?? null
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
