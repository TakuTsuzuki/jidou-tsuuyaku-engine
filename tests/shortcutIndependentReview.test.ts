import { describe, expect, it, vi } from 'vitest'
import { ShortcutController, type ShortcutNativeEvent } from '../src/main/shortcutController'
import type { ShortcutBindings } from '../src/shared/shortcuts'

const key = (code: string) => ({ kind: 'key', code, modifiers: ['command'] } as const)
const bindings: ShortcutBindings = { meeting: key('Digit6'), speak: key('Digit7'), cancel: null, captions: null }

describe('S60-8 independent shortcut failure boundaries', () => {
  it('does not replace a working key when permission loss overtakes the monitor success continuation', async () => {
    let finishMonitor!: (reply: { ok: boolean }) => void
    const save = vi.fn()
    const request = vi.fn((command: Record<string, unknown>) => command.op === 'monitor-modifiers'
      ? new Promise<{ ok: boolean }>((resolve) => { finishMonitor = resolve })
      : Promise.resolve({ ok: true }))
    const controller = new ShortcutController({ service: { request }, bindings, save, run: vi.fn(), changed: vi.fn(), capture: vi.fn() })
    try {
      await controller.start()
      request.mockClear()
      const updating = controller.update('speak', { kind: 'modifier', key: 'fn', gesture: 'tap' })
      await vi.waitFor(() => expect(finishMonitor).toBeTypeOf('function'))
      // A native stdout chunk can contain the success reply followed by permission loss.
      // The reset is delivered synchronously before the await continuation of that reply.
      finishMonitor({ ok: true })
      controller.handle({ event: 'reset', reason: 'permission-denied' })
      expect(await updating).toMatchObject({ ok: false })
      expect(save).not.toHaveBeenCalled()
      expect(controller.snapshot().bindings.speak).toEqual(key('Digit7'))
      expect(controller.snapshot().availability.speak).toBe('ready')
      expect(request.mock.calls.some(([command]) => command.op === 'unregister')).toBe(false)
    } finally { controller.dispose() }
  })

  it('does not disable still-registered keys when unregistering a held old key emits a gesture reset', async () => {
    const registered = new Map<string, number>()
    let deliver: (event: ShortcutNativeEvent) => void = () => {}
    let resetOnUnregister = false
    const request = vi.fn(async (command: Record<string, unknown>) => {
      if (command.op === 'register') registered.set(String(command.bindingId), Number(command.keyCode))
      if (command.op === 'unregister') {
        registered.delete(String(command.bindingId))
        // Native ShortcutInputState.unregister emits this when the retired key is held.
        if (resetOnUnregister) deliver({ event: 'reset' })
      }
      return { ok: true }
    })
    const run = vi.fn()
    const controller = new ShortcutController({ service: { request }, bindings, save: vi.fn(), run, changed: vi.fn(), capture: vi.fn() })
    deliver = (event) => controller.handle(event)
    try {
      await controller.start()
      const oldId = [...registered].find(([, code]) => code === 26)![0]
      const capture = controller.beginCapture(1)
      controller.handle({ event: 'key', bindingId: oldId, phase: 'down' })
      controller.endCapture(1, capture)
      resetOnUnregister = true
      expect(await controller.update('speak', key('Digit8'))).toMatchObject({ ok: true })
      expect(controller.snapshot().availability).toMatchObject({ meeting: 'ready', speak: 'ready' })
      const newId = [...registered].find(([, code]) => code === 28)![0]
      controller.handle({ event: 'key', bindingId: newId, phase: 'down' })
      expect(run).toHaveBeenCalledExactlyOnceWith('speak', 'tap')
    } finally { controller.dispose() }
  })
})
