import { randomUUID } from 'node:crypto'
import { PTT_DOUBLE_TAP_MS, PTT_HOLD_MS } from '../shared/ptt'
import {
  SHORTCUT_ACTIONS, carbonShortcut, decodeShortcut, isShortcutAction, shortcutIdentity,
  type ModifierKey, type ShortcutAction, type ShortcutBindings, type ShortcutSnapshot, type ShortcutUpdateResult
} from '../shared/shortcuts'

export type ShortcutNativeEvent =
  | { event: 'key'; bindingId: string; phase: 'down' | 'up' }
  | { event: 'modifier'; key: ModifierKey; phase: 'down' | 'up' | 'combo' }
  | { event: 'reset'; reason?: string }
export type ShortcutExecution = 'tap' | 'hold-start' | 'hold-end' | 'cancel'
export interface ShortcutServicePort { request(command: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> }
interface Ports {
  service: ShortcutServicePort
  bindings: ShortcutBindings
  save: (bindings: ShortcutBindings) => void
  run: (action: ShortcutAction, execution: ShortcutExecution) => void
  changed: (snapshot: ShortcutSnapshot) => void
  capture: (value: { token: string; key: ModifierKey }) => void
  launchAtLogin?: () => boolean
  legacyAssignmentsChanged?: () => boolean
}
type HeldModifier = { action?: ShortcutAction; combo: boolean; captured: boolean; started: boolean; downAt: number; timer?: ReturnType<typeof setTimeout> }

/** A burst while a transition is pending represents one user action, never a queued toggle. */
export class MeetingShortcutToggle {
  private flight: Promise<unknown> | null = null
  constructor(private readonly shouldStop: () => boolean, private readonly start: () => Promise<unknown>, private readonly stop: () => Promise<unknown>) {}
  run(): Promise<unknown> {
    if (this.flight) return this.flight
    this.flight = Promise.resolve().then(() => this.shouldStop() ? this.stop() : this.start())
      .finally(() => { this.flight = null })
    return this.flight
  }
}

/** Registration and persistence have one owner. Candidate failure never removes a working key. */
export class ShortcutController {
  private bindings: ShortcutBindings
  private availability: ShortcutSnapshot['availability'] = { meeting: 'disabled', speak: 'disabled', cancel: 'disabled', captions: 'disabled' }
  private ids = new Map<ShortcutAction, string>()
  private down = new Set<string>()
  private modifiers = new Map<ModifierKey, HeldModifier>()
  private taps = new Map<ModifierKey, number>()
  private lease: { owner: number; token: string } | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
  private monitorReady = false
  private monitorReason: string | undefined
  private generation = 0
  private nativeEpoch = 0
  private monitorEpoch = 0

  constructor(private readonly ports: Ports) { this.bindings = structuredClone(ports.bindings) }
  snapshot(): ShortcutSnapshot {
    return { bindings: structuredClone(this.bindings), availability: { ...this.availability }, launchAtLogin: this.ports.launchAtLogin?.() ?? false,
      ...(this.ports.legacyAssignmentsChanged ? { legacyAssignmentsChanged: this.ports.legacyAssignmentsChanged() } : {}) }
  }
  private publish(): void { if (!this.disposed) this.ports.changed(this.snapshot()) }
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.then(() => undefined, () => undefined)
    return next
  }
  private request(command: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }> {
    return this.ports.service.request(command).catch(() => ({ ok: false, reason: 'unavailable' }))
  }
  async monitorModifiers(): Promise<boolean> {
    if (this.monitorReady) return true
    const epoch = this.monitorEpoch
    const result = await this.request({ op: 'monitor-modifiers', enabled: true })
    if (epoch !== this.monitorEpoch || this.disposed) return false
    this.monitorReady = result.ok && !this.disposed
    this.monitorReason = result.reason
    for (const action of SHORTCUT_ACTIONS) {
      if (this.bindings[action]?.kind === 'modifier') {
        this.availability[action] = this.monitorReady ? 'ready' : result.reason === 'permission-denied' ? 'permission-required' : 'unavailable'
      }
    }
    this.publish()
    return this.monitorReady
  }
  start(): Promise<void> {
    return this.serial(async () => {
      if (this.disposed) return
      for (const action of SHORTCUT_ACTIONS) {
        const binding = this.bindings[action]
        if (!binding) { this.availability[action] = 'disabled'; continue }
        if (binding.kind === 'modifier') { await this.monitorModifiers(); continue }
        const id = this.ids.get(action) ?? `${action}:${++this.generation}`
        const epoch = this.nativeEpoch
        const result = await this.request({ op: 'register', bindingId: id, ...carbonShortcut(binding) })
        if (this.disposed) return
        this.ids.set(action, id)
        this.availability[action] = result.ok && epoch === this.nativeEpoch ? 'ready' : 'unavailable'
      }
      this.publish()
    })
  }
  update(action: unknown, candidate: unknown): Promise<ShortcutUpdateResult> {
    return this.serial(async () => {
      const result = decodeShortcut(action, candidate)
      if (!result.ok || !isShortcutAction(action)) return { ok: false, reason: result.ok ? 'invalid' : result.reason, snapshot: this.snapshot() }
      if (this.disposed) return { ok: false, reason: 'unavailable', snapshot: this.snapshot() }
      const binding = result.binding
      const conflict = binding && SHORTCUT_ACTIONS.find(other => other !== action && shortcutIdentity(this.bindings[other]) === shortcutIdentity(binding))
      if (conflict) return { ok: false, reason: 'duplicate', conflict, snapshot: this.snapshot() }
      const previous = this.bindings[action]
      const same = JSON.stringify(previous) === JSON.stringify(binding)
      if (same && (!binding || this.availability[action] === 'ready')) return { ok: true, snapshot: this.snapshot() }
      const oldId = this.ids.get(action)
      const candidateId = same && oldId ? oldId : `${action}:${++this.generation}`
      const epoch = this.nativeEpoch
      const registration = binding?.kind === 'key'
        ? await this.request({ op: 'register', bindingId: candidateId, ...carbonShortcut(binding) })
        : binding?.kind === 'modifier' ? { ok: await this.monitorModifiers() } : { ok: true }
      if (!registration.ok || this.disposed || epoch !== this.nativeEpoch || (binding?.kind === 'modifier' && !this.monitorReady)) {
        if (registration.ok && binding?.kind === 'key') await this.request({ op: 'unregister', bindingId: candidateId })
        return { ok: false, reason: binding?.kind === 'modifier' && this.monitorReason === 'permission-denied' ? 'permission-required' : 'unavailable', snapshot: this.snapshot() }
      }
      const next = { ...this.bindings, [action]: binding }
      try { this.ports.save(structuredClone(next)) } catch {
        if (binding?.kind === 'key' && candidateId !== oldId) await this.request({ op: 'unregister', bindingId: candidateId })
        return { ok: false, reason: 'save-failed', snapshot: this.snapshot() }
      }
      // Retire dispatch ownership before unregistering: delayed events from the old key are inert.
      this.cancelGestures()
      this.bindings = next
      if (binding?.kind === 'key') this.ids.set(action, candidateId)
      else this.ids.delete(action)
      this.availability[action] = binding ? 'ready' : 'disabled'
      if (oldId && oldId !== this.ids.get(action)) await this.request({ op: 'unregister', bindingId: oldId })
      this.publish()
      return { ok: true, snapshot: this.snapshot() }
    })
  }
  isCapturing(): boolean { return !!this.lease }
  beginCapture(owner: number): string {
    if (this.disposed || (this.lease && this.lease.owner !== owner)) throw new Error('shortcut_capture_busy')
    this.cancelGestures()
    this.lease = { owner, token: randomUUID() }
    return this.lease.token
  }
  endCapture(owner: number, token?: string): void {
    if (!this.lease || this.lease.owner !== owner || (token !== undefined && token !== this.lease.token)) return
    this.lease = null
    this.taps.clear()
    // Keep held-key tracking until UP; releasing the capture must never execute its last key.
  }
  private cancelGestures(): void {
    for (const state of this.modifiers.values()) {
      if (state.timer) clearTimeout(state.timer)
      if (state.started && state.action) this.ports.run(state.action, 'cancel')
      state.started = false
      state.combo = true
    }
    this.taps.clear()
  }
  handle(event: ShortcutNativeEvent): void {
    if (this.disposed) return
    if (event.event === 'reset') {
      this.cancelGestures(); this.modifiers.clear(); this.down.clear()
      if (!event.reason) return // Native gesture reset does not revoke OS registrations.
      this.monitorEpoch += 1
      this.monitorReady = false
      this.monitorReason = event.reason
      if (event.reason === 'disconnected') this.nativeEpoch += 1
      for (const action of SHORTCUT_ACTIONS) {
        const binding = this.bindings[action]
        if (binding && (binding.kind === 'modifier' || event.reason === 'disconnected')) {
          this.availability[action] = event.reason === 'permission-denied' ? 'permission-required' : 'unavailable'
        }
      }
      this.publish()
      return
    }
    if (event.event === 'key') {
      if (event.phase === 'up') { this.down.delete(event.bindingId); return }
      if (this.down.has(event.bindingId)) return
      this.down.add(event.bindingId)
      if (this.lease) return
      const action = SHORTCUT_ACTIONS.find(candidate => this.ids.get(candidate) === event.bindingId)
      if (action && this.availability[action] === 'ready') this.ports.run(action, 'tap')
      return
    }
    const held = this.modifiers.get(event.key)
    if (event.phase === 'combo') {
      this.taps.delete(event.key)
      if (held) {
        held.combo = true
        if (held.timer) clearTimeout(held.timer)
        if (held.started && held.action) this.ports.run(held.action, 'cancel')
        held.started = false
      }
      return
    }
    if (event.phase === 'down') {
      if (held) return
      const action = SHORTCUT_ACTIONS.find(candidate => {
        const binding = this.bindings[candidate]
        return binding?.kind === 'modifier' && binding.key === event.key && this.availability[candidate] === 'ready'
      })
      const state: HeldModifier = { action, combo: false, captured: !!this.lease, started: false, downAt: performance.now() }
      this.modifiers.set(event.key, state)
      const binding = action ? this.bindings[action] : null
      if (!this.lease && action && binding?.kind === 'modifier' && binding.gesture === 'hold') {
        state.timer = setTimeout(() => {
          if (this.disposed || this.lease || state.combo || this.modifiers.get(event.key) !== state) return
          state.started = true
          this.ports.run(action, 'hold-start')
        }, PTT_HOLD_MS)
      }
      return
    }
    if (!held) return
    this.modifiers.delete(event.key)
    if (held.timer) clearTimeout(held.timer)
    if (this.lease) {
      // A key combined with another modifier/letter is not a standalone candidate.
      if (!held.combo) this.ports.capture({ token: this.lease.token, key: event.key })
      return
    }
    if (held.combo || held.captured || !held.action) return
    const binding = this.bindings[held.action]
    if (binding?.kind !== 'modifier') return
    if (held.started) { this.ports.run(held.action, 'hold-end'); return }
    if (binding.gesture === 'hold') return
    const now = performance.now()
    if (now - held.downAt >= PTT_HOLD_MS) { this.taps.delete(event.key); return }
    if (binding.gesture === 'tap') { this.ports.run(held.action, 'tap'); return }
    const last = this.taps.get(event.key)
    if (last !== undefined && now - last <= PTT_DOUBLE_TAP_MS) {
      this.taps.delete(event.key)
      this.ports.run(held.action, 'tap')
    } else this.taps.set(event.key, now)
  }
  dispose(): void {
    if (this.disposed) return
    this.cancelGestures()
    this.disposed = true
    this.lease = null
    this.modifiers.clear(); this.down.clear(); this.ids.clear()
  }
}
