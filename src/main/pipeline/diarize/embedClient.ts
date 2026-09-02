import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import readline from 'node:readline'
import { config } from '../../config'

interface PendingRequest {
  resolve: (embedding: number[] | null) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface HelperMessage {
  ready?: boolean
  dim?: number
  id?: string | number | null
  embedding?: unknown
  error?: unknown
}

const HELPER_TERM_GRACE_MS = 100
const HELPER_KILL_CONFIRM_MS = 1_000

export interface EmbedClientOptions {
  helper: string
  modelPath: string
  timeoutMs: number
}

/** sherpa-onnx native addonをElectron mainから隔離する1行JSON client。 */
export class EmbedClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private readyPromise: Promise<void> | null = null
  private pending = new Map<string, PendingRequest>()
  private sequence = 0
  private starting: Promise<boolean> | null = null
  private restartUsed = false
  private disabled = false
  private closing = false
  private stopping: Promise<void> | null = null

  constructor(private readonly opts: EmbedClientOptions) {}

  async start(): Promise<boolean> {
    if (this.stopping) await this.stopping
    if (this.disabled) return false
    if (this.starting) return this.starting
    const operation = this.startWithRetry()
    this.starting = operation
    try {
      return await operation
    } finally {
      if (this.starting === operation) this.starting = null
    }
  }

  private async startWithRetry(): Promise<boolean> {
    try {
      await this.ensureStarted()
      return true
    } catch {
      if (!this.restartUsed) {
        this.restartUsed = true
        await this.stopChild(new Error('speaker embedding helper failed during startup'))
        try {
          await this.ensureStarted()
          return true
        } catch {
          // 二度目の起動失敗で、このListen session中は恒久的にS?へデグレードする。
        }
      }
      await this.disable()
      return false
    }
  }

  async embed(pcm: Buffer): Promise<number[] | null> {
    if (this.disabled) return null
    if (!(await this.start())) return null
    try {
      return await this.request(pcm)
    } catch {
      if (!this.restartUsed) {
        this.restartUsed = true
        await this.stopChild(new Error('speaker embedding helper stopped'))
        if (await this.start()) {
          try {
            return await this.request(pcm)
          } catch {
            // 再起動後も失敗した場合は以降の発話も即座にS?へ解放する。
          }
        }
      }
      await this.disable()
      return null
    }
  }

  async close(): Promise<void> {
    this.closing = true
    this.disabled = true
    await this.stopChild(new Error('speaker embedding client closed'))
  }

  private ensureStarted(): Promise<void> {
    if (this.readyPromise) return this.readyPromise
    if (this.disabled || this.closing) return Promise.reject(new Error('speaker embedding disabled'))

    const nodePath = config.diarize.nodePath
    if (process.env.JIDO_DEBUG === '1') {
      console.log(`[dbg] speaker-embed starting NODE_PATH=${nodePath}`)
    }
    const child = spawn(process.execPath, [this.opts.helper, this.opts.modelPath], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: nodePath },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    this.child = child
    child.stderr.on('data', () => {})

    let settleReady: ((error?: Error) => void) | undefined
    const ready = new Promise<void>((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => finish(new Error('speaker embedding helper ready timeout')), this.opts.timeoutMs)
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        settleReady = undefined
        if (error) reject(error)
        else resolve()
      }
      settleReady = finish
    })
    this.readyPromise = ready
    let becameReady = false
    void ready.then(
      () => {
        becameReady = true
      },
      () => {}
    )

    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('line', (line) => this.handleLine(line, nodePath, settleReady))
    const failed = (error: Error): void => {
      settleReady?.(error)
      if (this.child !== child) return
      this.child = null
      this.readyPromise = null
      // ready後のcrashに対して次の起動を「許可する1回の再起動」として数える。
      if (becameReady) this.restartUsed = true
      this.rejectPending(error)
    }
    child.once('error', failed)
    child.once('exit', (code, signal) => {
      failed(new Error(`speaker embedding helper exited (${code ?? signal ?? 'unknown'})`))
    })
    return ready
  }

  private handleLine(
    line: string,
    nodePath: string,
    settleReady?: (error?: Error) => void
  ): void {
    let message: HelperMessage
    try {
      message = JSON.parse(line) as HelperMessage
    } catch {
      return
    }
    if (message.ready !== undefined) {
      if (message.ready && Number.isInteger(message.dim) && (message.dim ?? 0) > 0) {
        if (process.env.JIDO_DEBUG === '1') {
          console.log(`[dbg] speaker-embed ready dim=${message.dim} NODE_PATH=${nodePath}`)
        }
        settleReady?.()
      } else {
        const error = String(message.error ?? 'speaker embedding helper failed')
        if (process.env.JIDO_DEBUG === '1') {
          console.log(`[dbg] speaker-embed unavailable NODE_PATH=${nodePath} error=${error}`)
        }
        settleReady?.(new Error(error))
      }
      return
    }
    if (message.id === undefined || message.id === null) return
    const id = String(message.id)
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (message.error !== undefined) {
      // 音声窓単位の失敗。helper自体は生存しているため再起動せず当該発話だけS?にする。
      pending.resolve(null)
      return
    }
    if (!Array.isArray(message.embedding) || !message.embedding.every(Number.isFinite)) {
      pending.reject(new Error('invalid speaker embedding response'))
      return
    }
    pending.resolve(message.embedding as number[])
  }

  private async request(pcm: Buffer): Promise<number[] | null> {
    const child = this.child
    if (!child || child.exitCode !== null) throw new Error('speaker embedding helper is not running')
    const id = String(++this.sequence)
    return new Promise<number[] | null>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error('speaker embedding timeout'))
      }, this.opts.timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin.write(`${JSON.stringify({ id, pcm: pcm.toString('base64') })}\n`, (error) => {
        if (!error) return
        const pending = this.pending.get(id)
        if (!pending) return
        this.pending.delete(id)
        clearTimeout(pending.timer)
        pending.reject(error)
      })
    })
  }

  private stopChild(error: Error): Promise<void> {
    if (this.stopping) return this.stopping
    const operation = this.stopOwnedChild(error)
    this.stopping = operation
    void operation.then(() => {
      if (this.stopping === operation) this.stopping = null
    }, () => {
      if (this.stopping === operation) this.stopping = null
    })
    return operation
  }

  private async stopOwnedChild(error: Error): Promise<void> {
    const child = this.child
    this.rejectPending(error)
    this.readyPromise = null
    if (!child) return

    // S59/AP-62: keep ownership of this exact generation until OS exit/close.
    // Retry cannot start while `stopping` is pending. stdin EOF and TERM give
    // the protocol parent a graceful edge; a native/hung child is fenced by a
    // bounded KILL. Embeddings are replayable and fail open to S?.
    child.stdin.end()
    if (this.isChildRunning(child)) child.kill('SIGTERM')
    if (!(await this.waitForChildStop(child, HELPER_TERM_GRACE_MS))) {
      child.kill('SIGKILL')
      if (!(await this.waitForChildStop(child, HELPER_KILL_CONFIRM_MS))) {
        throw new Error('speaker embedding helper did not exit after SIGKILL')
      }
    }
    if (this.child === child) this.child = null
  }

  private isChildRunning(child: ChildProcessWithoutNullStreams): boolean {
    return this.child === child && child.exitCode === null && child.signalCode === null
  }

  private waitForChildStop(
    child: ChildProcessWithoutNullStreams,
    timeoutMs: number
  ): Promise<boolean> {
    if (!this.isChildRunning(child)) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      let settled = false
      const finish = (stopped: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.off('exit', onStop)
        child.off('close', onStop)
        resolve(stopped)
      }
      const onStop = (): void => finish(true)
      const timer = setTimeout(() => finish(!this.isChildRunning(child)), timeoutMs)
      child.once('exit', onStop)
      child.once('close', onStop)
    })
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private async disable(): Promise<void> {
    this.disabled = true
    await this.stopChild(new Error('speaker embedding disabled'))
  }
}
