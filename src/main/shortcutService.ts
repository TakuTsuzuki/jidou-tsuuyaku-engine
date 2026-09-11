import type { ChildProcess } from 'node:child_process'
import { MODIFIER_KEYS } from '../shared/shortcuts'
import type { ShortcutNativeEvent, ShortcutServicePort } from './shortcutController'

type Reply = { ok: boolean; reason?: string }
/** Native replies contain only key identifiers/status, never typed text or application preferences. */
export class NativeShortcutService implements ShortcutServicePort {
  private child: ChildProcess | null = null
  private starting: Promise<ChildProcess> | null = null
  private pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private sequence = 0
  private disposed = false
  constructor(private readonly spawn: () => Promise<ChildProcess>, private readonly onEvent: (event: ShortcutNativeEvent) => void) {}
  private unavailable(): Error { return new Error('shortcut_service_unavailable') }
  private disconnect(child: ChildProcess): void {
    if (this.child !== child) return
    this.child = null
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(this.unavailable()) }
    this.pending.clear()
    if (!this.disposed) this.onEvent({ event: 'reset', reason: 'disconnected' })
  }
  private ensure(): Promise<ChildProcess> {
    if (this.disposed) return Promise.reject(this.unavailable())
    if (this.child) return Promise.resolve(this.child)
    if (this.starting) return this.starting
    this.starting = this.spawn().then(child => {
      if (this.disposed) { child.kill(); throw this.unavailable() }
      this.child = child
      let buffer = ''
      child.stdout?.on('data', (chunk: Buffer) => {
        if (this.child !== child) return
        buffer += chunk.toString('utf8')
        if (buffer.length > 16_384) { this.disconnect(child); child.kill(); return }
        for (let newline = buffer.indexOf('\n'); newline >= 0; newline = buffer.indexOf('\n')) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1)
          let message: Record<string, unknown>
          try { message = JSON.parse(line) } catch { continue }
          if (!message || typeof message !== 'object' || Array.isArray(message)) continue
          if (typeof message.id === 'number' && typeof message.ok === 'boolean') {
            const request = this.pending.get(message.id)
            if (!request) continue
            this.pending.delete(message.id); clearTimeout(request.timer)
            request.resolve({ ok: message.ok, ...(typeof message.reason === 'string' ? { reason: message.reason.slice(0, 100) } : {}) })
          } else if (message.event === 'key' && typeof message.bindingId === 'string' && message.bindingId.length <= 128 &&
            (message.phase === 'down' || message.phase === 'up')) {
            this.onEvent({ event: 'key', bindingId: message.bindingId, phase: message.phase })
          } else if (message.event === 'modifier' && MODIFIER_KEYS.includes(message.key as typeof MODIFIER_KEYS[number]) &&
            (message.phase === 'down' || message.phase === 'up' || message.phase === 'combo')) {
            this.onEvent({ event: 'modifier', key: message.key as typeof MODIFIER_KEYS[number], phase: message.phase })
          } else if (message.event === 'reset') {
            this.onEvent({ event: 'reset', ...(typeof message.reason === 'string' ? { reason: message.reason.slice(0, 100) } : {}) })
          }
        }
      })
      child.on('exit', () => this.disconnect(child))
      child.on('error', () => this.disconnect(child))
      child.stdin?.on('error', () => this.disconnect(child))
      return child
    }).finally(() => { this.starting = null })
    return this.starting
  }
  async request(command: Record<string, unknown>): Promise<Reply> {
    const child = await this.ensure()
    if (this.disposed || child !== this.child || !child.stdin) throw this.unavailable()
    const id = ++this.sequence
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => { this.disconnect(child); child.kill() }, 3_000)
      this.pending.set(id, { resolve, reject, timer })
      child.stdin!.write(JSON.stringify({ ...command, id }) + '\n', error => {
        if (error) { this.disconnect(child); child.kill() }
      })
    })
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const child = this.child
    if (child) { this.disconnect(child); child.kill() }
  }
}
