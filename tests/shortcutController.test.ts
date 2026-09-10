import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ShortcutController, MeetingShortcutToggle } from '../src/main/shortcutController'
import type { ShortcutBindings } from '../src/shared/shortcuts'

const empty: ShortcutBindings = { meeting: null, speak: null, cancel: null, captions: null }
const key = (code = 'Digit7') => ({ kind: 'key', code, modifiers: ['command'] } as const)
function fixture(bindings: ShortcutBindings = { ...empty, speak: key() }) {
  const registered = new Set<string>()
  const request = vi.fn(async (command: Record<string, unknown>) => {
    if (command.op === 'register') registered.add(String(command.bindingId))
    if (command.op === 'unregister') registered.delete(String(command.bindingId))
    return { ok: true }
  })
  const run = vi.fn()
  const save = vi.fn()
  const changed = vi.fn()
  const controller = new ShortcutController({ service: { request }, bindings, run, save, changed, capture: vi.fn() })
  return { controller, request, run, save, changed, registered }
}
beforeEach(() => vi.useRealTimers())
describe('S60-8 meeting shortcut transitions', () => {
  it('does not queue an opposite transition while start/stop is unresolved', async () => {
    let resolve!: () => void
    let active = false
    const start = vi.fn(() => new Promise<void>(done => { resolve = () => { active = true; done() } }))
    const stop = vi.fn(async () => { active = false })
    const toggle = new MeetingShortcutToggle(() => active, start, stop)
    const first = toggle.run(); const repeat = toggle.run()
    expect(first).toBe(repeat)
    await Promise.resolve(); expect(start).toHaveBeenCalledOnce()
    resolve(); await first; expect(stop).not.toHaveBeenCalled()
    await toggle.run(); expect(stop).toHaveBeenCalledOnce()
  })
  it('retries failed cleanup instead of admitting a new meeting, and remains usable after rejection', async () => {
    let cleanupPending = true
    const start = vi.fn(async () => {})
    const stop = vi.fn().mockRejectedValueOnce(new Error('cleanup')).mockImplementationOnce(async () => { cleanupPending = false })
    const toggle = new MeetingShortcutToggle(() => cleanupPending, start, stop)
    await expect(toggle.run()).rejects.toThrow('cleanup')
    await toggle.run(); expect(start).not.toHaveBeenCalled()
    await toggle.run(); expect(start).toHaveBeenCalledOnce()
  })
})
describe('S60-8 shortcut registration and execution ownership', () => {
  it('keeps the old registration and preference when OS registration fails', async () => {
    const f = fixture(); await f.controller.start()
    const old = [...f.registered][0]
    f.request.mockImplementationOnce(async () => ({ ok: false }))
    expect(await f.controller.update('speak', key('Digit8'))).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(f.save).not.toHaveBeenCalled()
    expect(f.registered.has(old)).toBe(true)
    expect(f.controller.snapshot().bindings.speak).toEqual(key())
  })
  it('releases the candidate and keeps the prior binding if persistence fails', async () => {
    const f = fixture(); await f.controller.start(); const old = [...f.registered][0]
    f.save.mockImplementation(() => { throw new Error('disk full') })
    expect(await f.controller.update('speak', key('Digit8'))).toMatchObject({ ok: false, reason: 'save-failed' })
    expect([...f.registered]).toEqual([old])
  })
  it('validates duplicates and malformed inputs before performing native effects', async () => {
    const f = fixture(); await f.controller.start(); f.request.mockClear()
    expect(await f.controller.update('meeting', key())).toMatchObject({ ok: false, reason: 'duplicate', conflict: 'speak' })
    expect(await f.controller.update('speak', { kind: 'key', code: 'KeyQ', modifiers: ['command'] })).toMatchObject({ ok: false, reason: 'reserved' })
    expect(await f.controller.update('not-an-action', key())).toMatchObject({ ok: false, reason: 'invalid' })
    expect(f.request).not.toHaveBeenCalled()
  })
  it('serializes conflicting simultaneous updates and keeps one owner', async () => {
    const f = fixture(empty); await f.controller.start()
    const results = await Promise.all([f.controller.update('meeting', key()), f.controller.update('speak', key())])
    expect(results.map(r => r.ok)).toEqual([true, false])
    expect(f.registered.size).toBe(1)
  })
  it('ignores repeated down and orphan up, then accepts a fresh press', async () => {
    const f = fixture(); await f.controller.start(); const bindingId = [...f.registered][0]
    f.controller.handle({ event: 'key', bindingId, phase: 'up' })
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    expect(f.run).toHaveBeenCalledTimes(1)
    f.controller.handle({ event: 'key', bindingId, phase: 'up' })
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    expect(f.run).toHaveBeenCalledTimes(2)
  })
  it('mutes during capture and waits for held keys to be released after capture ends', async () => {
    const f = fixture(); await f.controller.start(); const bindingId = [...f.registered][0]
    const token = f.controller.beginCapture(1)
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    f.controller.endCapture(2, token) // unrelated renderer cannot release the capture lease
    f.controller.endCapture(1, 'stale')
    expect(f.controller.isCapturing()).toBe(true)
    f.controller.endCapture(1, token)
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    expect(f.run).not.toHaveBeenCalled()
    f.controller.handle({ event: 'key', bindingId, phase: 'up' })
    f.controller.handle({ event: 'key', bindingId, phase: 'down' })
    expect(f.run).toHaveBeenCalledOnce()
  })
  it('does not run a retired registration after a successful change', async () => {
    const f = fixture(); await f.controller.start(); const old = [...f.registered][0]
    await f.controller.update('speak', key('Digit8'))
    f.controller.handle({ event: 'key', bindingId: old, phase: 'down' })
    expect(f.run).not.toHaveBeenCalled()
  })
  it('ignores events and in-flight commits after disposal', async () => {
    const f = fixture(empty); await f.controller.start()
    let finish!: (value: { ok: boolean }) => void
    f.request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const update = f.controller.update('meeting', key()); await Promise.resolve()
    f.controller.dispose(); finish({ ok: true })
    expect(await update).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(f.save).not.toHaveBeenCalled()
  })
})
describe('S60-8 modifier gesture boundaries', () => {
  it('double tap has a bounded window, ignores repeats and resets when another key joins', async () => {
    vi.useFakeTimers()
    const f = fixture({ ...empty, speak: { kind: 'modifier', key: 'fn', gesture: 'double-tap' } }); await f.controller.start()
    const event = (phase: 'down' | 'up' | 'combo') => f.controller.handle({ event: 'modifier', key: 'fn', phase })
    event('down'); event('down'); event('up'); vi.advanceTimersByTime(401); event('down'); event('up')
    expect(f.run).not.toHaveBeenCalled()
    event('down'); event('combo'); event('up'); event('down'); event('up')
    expect(f.run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(10); event('down'); event('up')
    expect(f.run).toHaveBeenCalledOnce()
  })
  it('hold only starts at the threshold, and release/reset has one matching terminal action', async () => {
    vi.useFakeTimers()
    const f = fixture({ ...empty, speak: { kind: 'modifier', key: 'fn', gesture: 'hold' } }); await f.controller.start()
    const event = (phase: 'down' | 'up' | 'combo') => f.controller.handle({ event: 'modifier', key: 'fn', phase })
    event('down'); vi.advanceTimersByTime(349); event('up'); vi.advanceTimersByTime(1000)
    expect(f.run).not.toHaveBeenCalled()
    event('down'); vi.advanceTimersByTime(350)
    expect(f.run).toHaveBeenLastCalledWith('speak', 'hold-start')
    f.controller.handle({ event: 'reset', reason: 'monitor-disabled' }); event('up')
    expect(f.run.mock.calls).toEqual([['speak', 'hold-start'], ['speak', 'cancel']])
    expect(f.controller.snapshot().availability.speak).toBe('unavailable')
  })
  it('permission denial rejects the modifier candidate while ordinary combos keep working', async () => {
    const f = fixture(); await f.controller.start()
    f.request.mockImplementationOnce(async () => ({ ok: false, reason: 'permission-denied' }))
    expect(await f.controller.update('speak', { kind: 'modifier', key: 'fn', gesture: 'tap' })).toMatchObject({ ok: false, reason: 'permission-required' })
    expect(f.controller.snapshot().availability.speak).toBe('ready')
  })
})
