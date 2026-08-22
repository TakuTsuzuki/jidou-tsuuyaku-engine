/**
 * UI parity runs must stay deterministic and I/O-free. Other E2E runs are
 * allowed to exercise the real macOS audio path; using the broad JIDO_E2E
 * flag here previously made a button-driven runtime smoke silently audio-less.
 */
export function shouldStartSystemAudioTap(
  tapActive: boolean,
  languageUiParityRun: boolean
): boolean {
  return !tapActive && !languageUiParityRun
}

export interface CaptureTapHandle {
  readonly ready: Promise<boolean>
  stop(): void
}

export type CaptureTapStartResult =
  | { readonly ok: true; readonly changed: boolean }
  | {
      readonly ok: false
      readonly reason: 'permission_denied' | 'tap_ready_timeout' | 'tap_start_failed' | 'stale'
    }

export class CaptureTapLifecycle {
  private handle: CaptureTapHandle | null = null
  private generation = 0

  constructor(
    private readonly deps: {
      readonly ensurePermission: () => Promise<boolean>
      readonly startTap: () => CaptureTapHandle
      readonly timeoutMs: number
    }
  ) {}

  active(): boolean {
    return this.handle !== null
  }

  async start(): Promise<CaptureTapStartResult> {
    if (this.handle) return { ok: true, changed: false }
    const generation = ++this.generation
    if (!(await this.deps.ensurePermission())) {
      return { ok: false, reason: 'permission_denied' }
    }
    if (generation !== this.generation) return { ok: false, reason: 'stale' }
    let handle: CaptureTapHandle
    try {
      handle = this.deps.startTap()
    } catch {
      return { ok: false, reason: 'tap_start_failed' }
    }
    this.handle = handle
    let ready = false
    let rejected = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    try {
      ready = await Promise.race([
        handle.ready,
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), this.deps.timeoutMs)
        })
      ])
    } catch {
      rejected = true
    } finally {
      if (timeout !== null) clearTimeout(timeout)
    }
    if (generation !== this.generation || this.handle !== handle) {
      handle.stop()
      return { ok: false, reason: 'stale' }
    }
    if (!ready) {
      handle.stop()
      this.handle = null
      return { ok: false, reason: rejected ? 'tap_start_failed' : 'tap_ready_timeout' }
    }
    return { ok: true, changed: true }
  }

  restart(): Promise<CaptureTapStartResult> {
    this.stop()
    return this.start()
  }

  stop(): void {
    this.generation++
    const handle = this.handle
    this.handle = null
    handle?.stop()
  }
}
