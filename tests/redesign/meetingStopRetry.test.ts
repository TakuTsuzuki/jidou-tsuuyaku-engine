import { afterEach, expect, it, vi } from 'vitest'
import { createEpochRegistry } from '../../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator, type MeetingRuntimeDeps } from '../../src/main/runtime/MeetingRuntimeCoordinator'
import type { MeetingFinalizationOutcome } from '../../src/shared/types'

afterEach(() => { vi.useRealTimers() })

it.each([
  ['abort', 'abortNonessential'], ['quiesce', 'quiesceSources'],
  ['drain', 'drainData'], ['release', 'releaseResources']
] as const)('S60-7 retries failed %s while retaining the old cleanup owner', async (stage, operation) => {
  const epochs = createEpochRegistry()
  const coordinator = new MeetingRuntimeCoordinator(epochs)
  const deps = {
    abortNonessential: vi.fn(async () => {}),
    quiesceSources: vi.fn(async () => {}),
    drainData: vi.fn(async () => {}),
    finalizeRecording: vi.fn(async () => {}),
    finalizeArtifacts: vi.fn(async (): Promise<MeetingFinalizationOutcome> => ({ kind: 'complete', issues: [] })),
    releaseResources: vi.fn(async () => {})
  }
  deps[operation].mockRejectedValueOnce(new Error('synthetic cleanup failure'))
  await coordinator.start(async ({ activate }) => { activate(deps) })
  const oldToken = coordinator.currentToken()!
  const first = await coordinator.stop('user')
  expect(first?.artifact).toMatchObject({ kind: 'failed', issues: [
    { stage, kind: 'error', reason: 'synthetic cleanup failure' }
  ] })
  expect(coordinator.hasPendingCleanup()).toBe(true)
  expect(epochs.canCommit(oldToken)).toBe(false)
  const nextStart = vi.fn(async () => {})
  const nextReset = vi.fn(async () => {})
  await expect(coordinator.start(nextStart)).rejects.toThrow('meeting-cleanup-pending')
  await expect(coordinator.reset(nextReset)).rejects.toThrow('meeting-cleanup-pending')
  expect(nextStart).not.toHaveBeenCalled()
  expect(nextReset).not.toHaveBeenCalled()
  expect(coordinator.admitUtterance('late').ok).toBe(false)

  const retry = coordinator.stop('user')
  expect(coordinator.stop('user')).toBe(retry)
  await expect(retry).resolves.toMatchObject({ state: 'Stopped', artifact: { kind: 'complete', issues: [] } })
  expect(coordinator.hasPendingCleanup()).toBe(false)
  for (const name of ['abortNonessential', 'quiesceSources', 'drainData', 'finalizeRecording', 'releaseResources'] as const) {
    expect(deps[name]).toHaveBeenCalledTimes(name === operation ? 2 : 1)
  }
  await coordinator.start(async ({ activate }) => { activate({}) })
  expect(coordinator.currentToken()?.epoch).toBe(oldToken.epoch + 1)
})

it.each(['incomplete', 'failed'] as const)('S60-7 an artifact-only %s does not retain input cleanup', async (kind) => {
  const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
  const artifact: MeetingFinalizationOutcome = {
    kind, issues: [{ stage: 'translation', kind: kind === 'failed' ? 'error' : 'timeout', reason: 'synthetic translation issue' }]
  }
  await coordinator.start(async ({ activate }) => { activate({ finalizeArtifacts: () => artifact }) })
  expect((await coordinator.stop('user'))?.artifact).toEqual(artifact)
  expect(coordinator.hasPendingCleanup()).toBe(false)
  expect(await coordinator.stop('user')).toBeNull()
  await coordinator.start(async ({ activate }) => { activate({}) })
  expect(coordinator.state()).toBe('Active')
})

it('S60-7 reuses a timed-out cleanup promise instead of overlapping cleanup attempts', async () => {
  vi.useFakeTimers()
  const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
  let finish!: () => void
  const pending = new Promise<void>(resolve => { finish = resolve })
  const quiesce = vi.fn(() => pending)
  await coordinator.start(async ({ activate }) => { activate({ stopTotalDeadlineMs: 10, quiesceSources: quiesce }) })
  const first = coordinator.stop('user')
  await vi.advanceTimersByTimeAsync(11)
  expect((await first)?.artifact.kind).toBe('failed')
  expect(coordinator.hasPendingCleanup()).toBe(true)
  const retry = coordinator.stop('user')
  await vi.advanceTimersByTimeAsync(0)
  expect(quiesce).toHaveBeenCalledOnce()
  finish()
  await expect(retry).resolves.toMatchObject({ state: 'Stopped', artifact: { kind: 'complete', issues: [] } })
  expect(coordinator.hasPendingCleanup()).toBe(false)
})

it('S60-7 rereads the final outcome after a rejected drain is successfully retried', async () => {
  const coordinator = new MeetingRuntimeCoordinator(createEpochRegistry())
  let outcome: MeetingFinalizationOutcome = { kind: 'complete', issues: [] }
  const drainData = vi.fn(async () => {
    outcome = { kind: 'complete', issues: [] }
    if (drainData.mock.calls.length === 1) {
      outcome = { kind: 'failed', issues: [{ stage: 'release', kind: 'error', reason: 'relay-stop:synthetic' }] }
      throw new AggregateError([new Error('synthetic')], 'meeting-stop-incomplete')
    }
  })
  const deps: MeetingRuntimeDeps = { drainData, finalizeArtifacts: () => outcome }
  await coordinator.start(async ({ activate }) => { activate(deps) })
  expect((await coordinator.stop('user'))?.artifact.kind).toBe('failed')
  const retry = await coordinator.stop('user')
  expect(retry?.artifact).toEqual({ kind: 'complete', issues: [] })
  expect(coordinator.hasPendingCleanup()).toBe(false)
})
