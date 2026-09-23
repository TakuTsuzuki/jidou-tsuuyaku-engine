import { describe, expect, it, vi } from 'vitest'
import { IDLE_LOCAL_LANES, processingPresentation, type BoostEntry } from '@shared/processingState'
import { BoostReconciler, type BoostPorts } from '../src/main/boost/reconciler'

const drainMicrotasks = async () => { for (let i = 0; i < 60; i++) await Promise.resolve() }
const terminal: BoostEntry = { kind: 'unavailable', reason: 'verification_failed', retry: 'bounded' }

describe('S66-4 U6 entry resolution yields to external facts', () => {
  it.each(['refreshEntry', 'kick', 'fact', 'boostPressed'] as const)('%s permits one new attempt after checking settles', async (signal) => {
    const resolveEntry = vi.fn(async (): Promise<BoostEntry> => ({ kind: 'checking' }))
    let mode: 'local' | 'cloud' = 'cloud'
    const ports: BoostPorts = {
      resolveEntry, applyProvider: async () => { mode = 'local'; return mode }, startSession: async () => ({ kind: 'absent' }),
      stopSession: async () => {}, runCleanup: async () => {}, lanes: () => IDLE_LOCAL_LANES,
      providerMode: () => mode, speakIdle: () => true, publish: () => {}
    }
    const machine = new BoostReconciler(ports, { laneReadiness: () => ({ stt: false, minutes: false }) })
    try {
      machine.start()
      await drainMicrotasks()
      expect(resolveEntry).toHaveBeenCalledTimes(1)
      expect(machine.pending()).toBe(0)
      expect(machine.currentFacts()).toMatchObject({ entry: terminal, entryResolving: false })
      expect(processingPresentation(machine.snapshot()).boostBusy).toBe(false)
      // A macrotask must run even when every port response is an already-resolved checking Promise.
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      if (signal === 'fact') machine.applyFact({ accountEpoch: 1 })
      else machine[signal]()
      await drainMicrotasks()
      expect(resolveEntry).toHaveBeenCalledTimes(2)
      expect(machine.pending()).toBe(0)
      resolveEntry.mockResolvedValue({ kind: 'ready', proofRevision: 'hydrated', checkedAt: 'now' })
      machine.refreshEntry()
      await machine.settled()
      expect(resolveEntry).toHaveBeenCalledTimes(3)
      expect(machine.currentFacts().entry.kind).toBe('ready')
    } finally {
      // Stop the pre-fix loop even when an assertion fails; never hang the test runner.
      resolveEntry.mockResolvedValue(terminal)
      machine.reportEntry(terminal)
      await drainMicrotasks()
    }
  })

  it('coalesces refreshes received in flight and preserves a later authoritative entry fact', async () => {
    let finish!: (entry: BoostEntry) => void
    const resolveEntry = vi.fn(() => new Promise<BoostEntry>(resolve => { finish = resolve }))
    const ports: BoostPorts = {
      resolveEntry, applyProvider: async () => 'local', startSession: async () => ({ kind: 'absent' }),
      stopSession: async () => {}, runCleanup: async () => {}, lanes: () => IDLE_LOCAL_LANES,
      providerMode: () => 'local', speakIdle: () => true, publish: () => {}
    }
    const machine = new BoostReconciler(ports, { laneReadiness: () => ({ stt: false, minutes: false }) })
    machine.start()
    machine.refreshEntry()
    machine.kick('hydrated')
    expect(resolveEntry).toHaveBeenCalledTimes(1)
    finish({ kind: 'checking' })
    await drainMicrotasks()
    expect(resolveEntry).toHaveBeenCalledTimes(2)
    finish({ kind: 'checking' })
    await machine.settled()
    expect(machine.pending()).toBe(0)
    expect(resolveEntry).toHaveBeenCalledTimes(2)
    const ready: BoostEntry = { kind: 'ready', proofRevision: 'external', checkedAt: 'now' }
    machine.reportEntry(ready)
    await machine.settled()
    expect(machine.currentFacts().entry).toEqual(ready)
    expect(resolveEntry).toHaveBeenCalledTimes(2)
  })
})
