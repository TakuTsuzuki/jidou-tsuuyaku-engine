import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { ChildProcess } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import { NativeShortcutService } from '../src/main/shortcutService'

function child() {
  return Object.assign(new EventEmitter(), { stdout: new PassThrough(), stdin: new PassThrough(), kill: vi.fn() })
}
describe('S60-8 native shortcut transport', () => {
  it('single-flights process startup and matches split, out-of-order replies to their requests', async () => {
    const proc = child(); const spawn = vi.fn(async () => proc as unknown as ChildProcess)
    const service = new NativeShortcutService(spawn, vi.fn())
    const first = service.request({ op: 'register' }); const second = service.request({ op: 'unregister' })
    await vi.waitFor(() => expect(proc.stdin.readableLength).toBeGreaterThan(0))
    const commands = proc.stdin.read().toString().trim().split('\n').map((line: string) => JSON.parse(line))
    proc.stdout.write(JSON.stringify({ id: commands[1].id, ok: false, reason: 'registration-failed' }) + '\n')
    const reply = JSON.stringify({ id: commands[0].id, ok: true })
    proc.stdout.write(reply.slice(0, 4)); proc.stdout.write(reply.slice(4) + '\n')
    expect(await first).toEqual({ ok: true })
    expect(await second).toEqual({ ok: false, reason: 'registration-failed' })
    expect(spawn).toHaveBeenCalledOnce(); service.dispose()
  })
  it('rejects pending requests and cancels held input when the helper exits', async () => {
    const proc = child(); const event = vi.fn()
    const service = new NativeShortcutService(async () => proc as unknown as ChildProcess, event)
    const pending = service.request({ op: 'register' }); const observed = pending.catch(error => error.message)
    await vi.waitFor(() => expect(proc.stdin.readableLength).toBeGreaterThan(0))
    proc.emit('exit', 1)
    expect(await observed).toBe('shortcut_service_unavailable')
    expect(event).toHaveBeenCalledWith({ event: 'reset', reason: 'disconnected' }); service.dispose()
  })
  it('drops malformed events and shuts down an unbounded native output stream', async () => {
    const proc = child(); const event = vi.fn()
    const service = new NativeShortcutService(async () => proc as unknown as ChildProcess, event)
    const pending = service.request({ op: 'register' }); const observed = pending.catch(() => 'failed')
    await vi.waitFor(() => expect(proc.stdin.readableLength).toBeGreaterThan(0))
    proc.stdout.write('{"event":"modifier","key":"arbitrary","phase":"down"}\n')
    expect(event).not.toHaveBeenCalled()
    proc.stdout.write('x'.repeat(16385))
    expect(await observed).toBe('failed'); expect(proc.kill).toHaveBeenCalledOnce(); service.dispose()
  })
  it('does not start or send work after disposal', async () => {
    const spawn = vi.fn(); const service = new NativeShortcutService(spawn, vi.fn())
    service.dispose()
    await expect(service.request({ op: 'register' })).rejects.toThrow('shortcut_service_unavailable')
    expect(spawn).not.toHaveBeenCalled()
  })
})
