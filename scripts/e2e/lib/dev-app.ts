import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, symlinkSync, type WriteStream } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { WHISPER_MODEL_FILENAME } from '../../../src/main/pipeline/stt/WhisperModelManager'

const execFileAsync = promisify(execFile)

export const E2E_BASE_URL = 'http://127.0.0.1:8299'

export class DevApp {
  private log = ''
  /** JIDO_E2E_DEVLOG=path でdevアプリ全ログをファイルへ保存(失敗調査用) */
  private readonly logFile: WriteStream | null = process.env.JIDO_E2E_DEVLOG
    ? createWriteStream(process.env.JIDO_E2E_DEVLOG, { flags: 'a' })
    : null

  constructor(private readonly child: ChildProcess) {
    child.stdout?.on('data', (chunk: Buffer | string) => this.collectLog(chunk))
    child.stderr?.on('data', (chunk: Buffer | string) => this.collectLog(chunk))
  }

  get exitCode(): number | null | undefined {
    return this.child.exitCode
  }

  tailLog(lines = 80): string {
    return this.log.split('\n').slice(-lines).join('\n')
  }

  async waitUntilReady(userData: string, timeoutMs = 60_000): Promise<void> {
    const deadline = Date.now() + timeoutMs
    let lastError = 'not ready'
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null && this.child.exitCode !== undefined) {
        throw new Error(`dev process exited (${this.child.exitCode})\n${this.tailLog()}`)
      }
      try {
        const response = await fetch(`${E2E_BASE_URL}/state`, {
          signal: AbortSignal.timeout(3_000)
        })
        if (response.ok) {
          // The journal is asynchronous; debug HTTP can be ready before its
          // first write. Require isolation evidence within the same deadline.
          if (existsSync(join(userData, 'process-lifecycle.ndjson'))) return
          lastError = 'E2E userData isolation is not confirmed; refusing audio injection'
        } else {
          lastError = `GET /state returned ${response.status}`
        }
      } catch (error) {
        lastError = (error as Error).message
      }
      await delay(250)
    }
    throw new Error(`debug API did not become ready in ${timeoutMs}ms: ${lastError}\n${this.tailLog()}`)
  }

  async stop(): Promise<void> {
    if (!this.child.pid || this.child.exitCode !== null) return
    await fetch(`${E2E_BASE_URL}/listen-stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
      signal: AbortSignal.timeout(5_000)
    }).catch(() => undefined)

    // electron-vite配下だけを終了する。共有whisper-serverは次のA/B runでも再利用する。
    // 子孫探索はpgrepで行う。/bin/psはsetuid rootのためseatbelt配下(test:e2e:local:offline)で
    // exec自体がEPERMになり、旧実装は掃除を丸ごとスキップしてElectronを孤児化させていた
    // (実地: offline実行後に8299をElectronが塞ぎ続け、後続runがpreflightで全滅)
    try {
      const targets: Array<{ pid: number; name: string }> = []
      const queue: number[] = [this.child.pid]
      const seen = new Set<number>(queue)
      while (queue.length > 0) {
        const parent = queue.shift()!
        const stdout = await execFileAsync('/usr/bin/pgrep', ['-lP', String(parent)])
          .then((r) => r.stdout)
          .catch(() => '') // 子なしはexit 1
        for (const line of stdout.split('\n')) {
          const match = line.trim().match(/^(\d+)\s+(.*)$/)
          if (!match) continue
          const pid = Number(match[1])
          if (seen.has(pid)) continue
          seen.add(pid)
          queue.push(pid)
          targets.push({ pid, name: match[2] })
        }
      }
      for (const target of targets.reverse()) {
        if (target.name.includes('whisper-server')) continue
        try {
          process.kill(target.pid, 'SIGKILL')
        } catch {
          // already exited
        }
      }
    } catch {
      // pgrepが使えない場合もnpm親プロセスの終了は試みる
    }

    this.child.kill('SIGTERM')
    await Promise.race([
      new Promise<void>((resolve) => this.child.once('exit', () => resolve())),
      delay(3_000)
    ])
    if (this.child.exitCode === null) this.child.kill('SIGKILL')
  }

  private collectLog(chunk: Buffer | string): void {
    this.log += chunk.toString()
    this.logFile?.write(chunk.toString())
    if (this.log.length > 100_000) this.log = this.log.slice(-100_000)
  }
}

export async function assertDebugPortFree(): Promise<void> {
  try {
    const response = await fetch(`${E2E_BASE_URL}/state`, {
      signal: AbortSignal.timeout(500)
    })
    if (response.ok) throw new Error(`debug API is already running at ${E2E_BASE_URL}`)
  } catch (error) {
    if ((error as Error).message.includes('already running')) throw error
  }
}

export async function startDevApp(
  root: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 60_000
): Promise<DevApp> {
  await assertDebugPortFree()
  // electron-vite replaces ELECTRON_CLI_ARGS with its own parsed CLI tail.
  // Pass isolation through argv; an inherited env value silently used the
  // owner's real history in an actual local run.
  const userData = mkdtempSync(join(tmpdir(), 'jido-e2e-'))
  mkdirSync(join(userData, 'models'))
  symlinkSync(join(root, 'data/models', WHISPER_MODEL_FILENAME), join(userData, 'models', WHISPER_MODEL_FILENAME))
  const child = spawn('npm', ['run', 'dev', '--', '--', `--user-data-dir=${userData}`], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const app = new DevApp(child)
  try {
    await app.waitUntilReady(userData, timeoutMs)
    console.log(`[startup] isolated userData: ${userData}`)
    return app
  } catch (error) {
    await app.stop()
    throw error
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
