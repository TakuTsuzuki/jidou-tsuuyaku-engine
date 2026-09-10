import { describe, expect, it, vi } from 'vitest'
import { MeetingIdleController } from '../src/main/runtime/MeetingIdleController'

const setup = () => {
  let now = 0
  let listening = true
  let busy = false
  const stop = vi.fn(async () => { listening = false })
  const onStopped = vi.fn()
  const controller = new MeetingIdleController({ quietMs: 5_000, warningMs: 3_000,
    now: () => now, listening: () => listening, busy: () => busy, stop, onStopped })
  return { controller, stop, onStopped, time: (value: number) => { now = value },
    listen: (value: boolean) => { listening = value }, busy: (value: boolean) => { busy = value } }
}

describe('S60-7 main inactivity effects', () => {
  it('ends once only after the entire warning grace, even when no renderer exists', async () => {
    const t = setup(); t.controller.tick(); t.time(5_000); t.controller.tick()
    expect(t.controller.snapshot()).toMatchObject({ kind: 'warning', remainingSeconds: 3 })
    t.time(7_999); t.controller.tick(); expect(t.stop).not.toHaveBeenCalled()
    t.time(8_000); t.controller.tick(); t.controller.tick()
    expect(t.stop).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(t.controller.snapshot()).toBeNull())
    expect(t.onStopped).toHaveBeenCalledOnce()
  })
  it('input audio and explicit continuation reset grace; silent frames do not', async () => {
    const t = setup(); t.controller.tick(); t.time(5_000); t.controller.tick()
    t.controller.observeInputLevel(0)
    expect(t.controller.snapshot()?.kind).toBe('warning')
    t.controller.observeInputLevel(1_000)
    expect(t.controller.snapshot()).toBeNull()
    t.time(10_000); t.controller.tick()
    const warning = t.controller.snapshot()!
    await t.controller.respond({ id: warning.id, action: 'continue' })
    t.time(14_999); t.controller.tick(); expect(t.controller.snapshot()).toBeNull()
    await expect(t.controller.respond({ id: warning.id, action: 'stop' })).rejects.toThrow()
    expect(t.stop).not.toHaveBeenCalled()
  })
  it('defers while a consecutive utterance is busy and rejects malformed commands', async () => {
    const t = setup(); t.controller.tick(); t.busy(true); t.time(8_000); t.controller.tick()
    expect(t.controller.snapshot()).toBeNull()
    t.busy(false); t.time(13_000); t.controller.tick()
    expect(t.controller.snapshot()?.kind).toBe('warning')
    await expect(t.controller.respond({ id: 1, action: 'other' })).rejects.toThrow()
    await expect(t.controller.respond({ id: NaN, action: 'stop' })).rejects.toThrow()
    expect(t.stop).not.toHaveBeenCalled()
  })
  it('exposes failed termination and permits retry without ending a new meeting', async () => {
    const t = setup(); t.stop.mockRejectedValueOnce(new Error('close failed'))
    t.controller.tick(); t.time(5_000); t.controller.tick()
    const warning = t.controller.snapshot()!
    await expect(t.controller.respond({ id: warning.id, action: 'stop' })).rejects.toThrow('close failed')
    expect(t.controller.snapshot()?.kind).toBe('failed')
    expect(t.onStopped).not.toHaveBeenCalled()
    await t.controller.respond({ id: warning.id, action: 'stop' })
    expect(t.stop).toHaveBeenCalledTimes(2)
    expect(t.controller.snapshot()).toBeNull()
    expect(t.onStopped).toHaveBeenCalledOnce()
    t.listen(true); t.controller.tick()
    await expect(t.controller.respond({ id: warning.id, action: 'stop' })).rejects.toThrow()
    expect(t.stop).toHaveBeenCalledTimes(2)
  })
  it('resume resets grace and a previous stop cannot announce completion over a new meeting', async () => {
    const t = setup(); t.controller.tick(); t.time(5_000); t.controller.tick()
    t.time(7_000); t.controller.resetGrace()
    t.time(8_000); t.controller.tick()
    expect(t.controller.snapshot()).toBeNull()
    expect(t.stop).not.toHaveBeenCalled()
    t.time(12_000); t.controller.tick()
    const warning = t.controller.snapshot()!
    let finish!: () => void
    t.stop.mockImplementation(() => new Promise<void>(resolve => { finish = resolve }))
    const stopped = t.controller.respond({ id: warning.id, action: 'stop' })
    t.listen(false); t.controller.setListening(false)
    t.listen(true); t.controller.setListening(true)
    finish(); await stopped
    expect(t.onStopped).not.toHaveBeenCalled()
    expect(t.controller.snapshot()).toBeNull()
  })

  it('keeps normal Stop cleanup failure retryable after listening becomes false', async () => {
    const t = setup(); t.controller.tick(); t.time(5_000); t.controller.tick()
    const warning = t.controller.snapshot()!
    const id = t.controller.beginExternalStop()!
    expect(id).toBeGreaterThan(warning.id)
    t.listen(false)
    t.controller.finishExternalStop(id, true)
    expect(t.controller.snapshot()).toEqual({ kind: 'failed', id })
    expect(t.stop).not.toHaveBeenCalled()
    expect(t.onStopped).not.toHaveBeenCalled()
    await t.controller.respond({ id, action: 'stop' })
    expect(t.stop).toHaveBeenCalledOnce()
    expect(t.controller.snapshot()).toBeNull()
    expect(t.onStopped).not.toHaveBeenCalled()
    t.listen(true); t.controller.tick(); t.time(10_000); t.controller.tick()
    const next = t.controller.snapshot()!
    expect(next.id).toBeGreaterThan(id)
    await t.controller.respond({ id: next.id, action: 'stop' })
    expect(t.onStopped).toHaveBeenCalledOnce()
  })

  it('does not announce normal manual Stop as a silence timeout', () => {
    const t = setup()
    const id = t.controller.beginExternalStop()!
    expect(t.controller.snapshot()).toEqual({ kind: 'stopping', id })
    t.listen(false)
    t.controller.finishExternalStop(id, false)
    expect(t.controller.snapshot()).toBeNull()
    expect(t.onStopped).not.toHaveBeenCalled()
  })

  it.each([false, true])('ignores external completion over the latest new meeting (error: %s)', error => {
    const t = setup()
    const id = t.controller.beginExternalStop()!
    t.listen(false); t.controller.setListening(false)
    t.listen(true) // No tick before the old callback; finish must sync the latest input state.
    t.controller.finishExternalStop(id, error)
    expect(t.controller.snapshot()).toBeNull()
    t.time(5_000); t.controller.tick()
    const latest = t.controller.snapshot()!
    expect(latest.kind).toBe('warning')
    expect(latest.id).toBeGreaterThan(id)
    t.controller.finishExternalStop(id, true)
    expect(t.controller.snapshot()).toEqual(latest)
  })

  it('retains the existing async stop owner when its effect enters the regular Stop route', async () => {
    const t = setup(); t.controller.tick(); t.time(5_000); t.controller.tick()
    const warning = t.controller.snapshot()!
    let release!: () => void
    t.stop.mockImplementation(async () => {
      expect(t.controller.beginExternalStop()).toBeNull()
      await new Promise<void>(resolve => { release = resolve })
      t.listen(false)
    })
    const pending = t.controller.respond({ id: warning.id, action: 'stop' })
    t.time(100_000); t.controller.tick()
    expect(t.stop).toHaveBeenCalledOnce()
    expect(t.controller.snapshot()).toEqual({ kind: 'stopping', id: warning.id })
    release(); await pending
    expect(t.controller.snapshot()).toBeNull()
    expect(t.onStopped).toHaveBeenCalledOnce()
  })

})
