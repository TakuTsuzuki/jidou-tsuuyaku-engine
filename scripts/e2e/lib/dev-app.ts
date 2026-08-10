import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const E2E_BASE_URL = 'http://127.0.0.1:8299'

export class DevApp {
  private log = ''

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

  async waitUntilReady(timeoutMs = 60_000): Promise<void> {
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
        if (response.ok) return
        lastError = `GET /state returned ${response.status}`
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
    try {
      const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,command='])
      const rows = stdout
        .split('\n')
        .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
        .filter((match): match is RegExpMatchArray => !!match)
        .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }))
      const descendants = new Set<number>([this.child.pid])
      let changed = true
      while (changed) {
        changed = false
        for (const row of rows) {
          if (descendants.has(row.ppid) && !descendants.has(row.pid)) {
            descendants.add(row.pid)
            changed = true
          }
        }
      }
      const targets = rows
        .filter((row) => row.pid !== this.child.pid && descendants.has(row.pid))
        .filter((row) => !row.command.includes('whisper-server'))
        .reverse()
      for (const target of targets) {
        try {
          process.kill(target.pid, 'SIGKILL')
        } catch {
          // already exited
        }
      }
    } catch {
      // psが使えない場合もnpm親プロセスの終了は試みる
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
  const child = spawn('npm', ['run', 'dev'], {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const app = new DevApp(child)
  try {
    await app.waitUntilReady(timeoutMs)
    return app
  } catch (error) {
    await app.stop()
    throw error
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
