import { describe, expect, it, vi } from 'vitest'
import { createEpochRegistry } from '../../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator, type MeetingStartContext } from '../../src/main/runtime/MeetingRuntimeCoordinator'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

describe('P10/P20: coalesce only adjacent meeting commands', () => {
  it('retains Stop completion work when another Stop already owns the drain', async () => {
    const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
    const draining = deferred(), finish = deferred()
    await coordinator.start(async ({ activate }) => {
      activate({ drainData: () => { draining.resolve(); return finish.promise } })
    })
    const first = coordinator.stop('logout')
    await draining.promise
    const cleanup = vi.fn(async () => {})
    const second = coordinator.stop('user', cleanup)
    expect(coordinator.stop('user', cleanup)).toBe(second)
    finish.resolve()
    await Promise.all([first, second])
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('does not poison later commands when idle Stop completion fails', async () => {
    const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
    const stopped = coordinator.stop('user', async () => { throw new Error('mode-cleanup-failed') })
    const failed = expect(stopped).rejects.toThrow('mode-cleanup-failed')
    const restarted = coordinator.start(async ({ activate }) => { activate({}) })
    await Promise.all([failed, restarted])
    expect(coordinator.state()).toBe('Active')
  })

  it('honors Start after a pending Start was superseded by Stop', async () => {
    const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
    const entered = deferred(), finish = deferred()
    const initial = coordinator.start(async ({ activate, canCommit }) => {
      activate({})
      entered.resolve()
      await finish.promise
      return canCommit()
    })
    await entered.promise
    const stopped = coordinator.stop('user')
    const startAgain = vi.fn(async ({ activate, canCommit }: MeetingStartContext) => {
      if (!canCommit()) return false
      activate({})
      return true
    })
    const restarted = coordinator.start(startAgain)
    finish.resolve()
    await Promise.all([initial, stopped, restarted])
    expect(await initial).toBe(false)
    expect(await restarted).toBe(true)
    expect(startAgain).toHaveBeenCalledOnce()
    expect(coordinator.state()).toBe('Active')
  })

  it('honors the final Stop in Stop → Start → Stop', async () => {
    const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
    const draining = deferred(), finish = deferred()
    await coordinator.start(async ({ activate }) => {
      activate({ drainData: () => { draining.resolve(); return finish.promise } })
    })
    const firstStop = coordinator.stop('user')
    await draining.promise
    const restarted = coordinator.start(async ({ activate, canCommit }) => {
      if (!canCommit()) return false
      activate({})
      return true
    })
    const finalStop = coordinator.stop('user')
    finish.resolve()
    await Promise.all([firstStop, restarted, finalStop])
    expect(await restarted).toBe(false)
    expect(coordinator.state()).toBe('Stopped')
    expect(coordinator.currentToken()).toBeNull()
  })

  it('does not lose the final reset in Reset → Stop → Reset', async () => {
    const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
    await coordinator.start(async ({ activate }) => { activate({}) })
    const resetting = deferred(), finish = deferred()
    const firstReset = coordinator.reset(async () => {
      resetting.resolve()
      await finish.promise
    })
    await resetting.promise
    const stopped = coordinator.stop('user')
    const lastEffect = vi.fn(async (canCommit: () => boolean) => { expect(canCommit()).toBe(true) })
    const lastReset = coordinator.reset(lastEffect)
    finish.resolve()
    await Promise.all([firstReset, stopped, lastReset])
    expect(lastEffect).toHaveBeenCalledOnce()
    expect(coordinator.state()).toBe('Stopped')
  })
})
