import { describe, expect, it, vi } from 'vitest'
import { createEpochRegistry } from '../../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator } from '../../src/main/runtime/MeetingRuntimeCoordinator'
import { RecordingCoordinator, type RecordingAuthorization } from '../../src/main/runtime/RecordingCoordinator'
import { UtteranceScope } from '../../src/main/runtime/UtteranceScope'
import { bindSpeechTerminalOutcome } from '../../src/main/kernel/outcome'
import { decodeNinjaMicWriterDiagnosticsV1 } from '../../src/main/audio/NinjaMicWriterDiagnostics'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

describe('0.3 P10/P20 meeting lifecycle', () => {
  it('serializes Start and returns typed StaleEpoch for a competing creator', async () => {
    const epochs = createEpochRegistry()
    const first = MeetingRuntimeCoordinator.create(epochs, 'meeting-a', null, {})
    expect(first.ok).toBe(true)
    const second = MeetingRuntimeCoordinator.create(epochs, 'meeting-a', null, {})
    expect(second).toMatchObject({ ok: false, code: 'StaleEpoch', expectedCurrentEpoch: 1 })
  })

  it('seals admission, flushes queued finals, finalizes artifacts, then invalidates', async () => {
    const calls: string[] = []
    const epochs = createEpochRegistry()
    const opened = MeetingRuntimeCoordinator.create(epochs, 'meeting-a', null, {
      quiesceSources: async () => { calls.push('quiesce') },
      drainData: async () => { calls.push('drain') },
      finalizeRecording: async () => { calls.push('recording') },
      finalizeArtifacts: async () => { calls.push('artifact'); return { kind: 'complete', issues: [] } },
      releaseResources: async () => { calls.push('release') }
    })
    if (!opened.ok) throw new Error('open failed')
    expect(opened.coordinator.admitUtterance('u1').ok).toBe(true)
    const result = await opened.coordinator.stop('user')
    expect(result).toMatchObject({ state: 'Stopped', disposition: 'stopped' })
    expect(calls).toEqual(['quiesce', 'drain', 'recording', 'artifact', 'release'])
    expect(opened.coordinator.admitUtterance('u2')).toMatchObject({ ok: false, reason: 'sealed' })
    expect(epochs.canCommit(opened.coordinator.token)).toBe(false)
  })

  it('seals utterance admission synchronously while stop is draining', async () => {
    const gate = deferred<void>()
    const epochs = createEpochRegistry()
    const opened = MeetingRuntimeCoordinator.create(epochs, 'stopping-meeting', null, {
      drainData: () => gate.promise
    })
    if (!opened.ok) throw new Error('open failed')
    const stopping = opened.coordinator.stop('logout')
    expect(opened.coordinator.admitUtterance('late-during-stop')).toMatchObject({
      ok: false,
      reason: 'sealed'
    })
    gate.resolve()
    await expect(stopping).resolves.toMatchObject({ artifact: { kind: 'complete', issues: [] } })
  })

  it('concurrent Stop callers share one barrier', async () => {
    const gate = deferred<void>()
    const epochs = createEpochRegistry()
    const opened = MeetingRuntimeCoordinator.create(epochs, 'm', null, { drainData: () => gate.promise })
    if (!opened.ok) throw new Error('open failed')
    const a = opened.coordinator.stop('user')
    const b = opened.coordinator.stop('quit')
    expect(a).toBe(b)
    gate.resolve()
    await expect(a).resolves.toMatchObject({ state: 'Stopped' })
  })

  it('invalidates and releases even when quiesce/drain fail', async () => {
    const epochs = createEpochRegistry(); const released = vi.fn()
    const opened = MeetingRuntimeCoordinator.create(epochs, 'failure-meeting', null, {
      quiesceSources: async () => { throw new Error('tap') },
      drainData: async () => { throw new Error('stt') },
      releaseResources: released
    })
    if (!opened.ok) throw new Error('open failed')
    await expect(opened.coordinator.stop('quit')).resolves.toMatchObject({ state: 'Failed', disposition: 'failed' })
    expect(epochs.canCommit(opened.coordinator.token)).toBe(false)
    expect(released).toHaveBeenCalledOnce()
  })

  it('uses one total deadline, invalidates, and reaches typed Failed even when a phase never settles', async () => {
    const epochs = createEpochRegistry()
    const released = vi.fn()
    const opened = MeetingRuntimeCoordinator.create(epochs, 'timeout-meeting', null, {
      stopTotalDeadlineMs: 15,
      abortNonessential: () => new Promise<void>(() => undefined),
      releaseResources: released
    })
    if (!opened.ok) throw new Error('open failed')
    const started = Date.now()
    await expect(opened.coordinator.stop('reset')).resolves.toMatchObject({
      state: 'Failed',
      artifact: { kind: 'failed' }
    })
    expect(Date.now() - started).toBeLessThan(250)
    expect(epochs.canCommit(opened.coordinator.token)).toBe(false)
    expect(released).toHaveBeenCalledOnce()
  })
})

describe('0.3 P22 utterance epochs and delivery semantics', () => {
  it('rejects reverse-order completion from an invalidated utterance', () => {
    const epochs = createEpochRegistry()
    const meeting = epochs.openExpected({ kind: 'meeting', resourceId: 'm' }, null)
    if (!meeting.ok) throw new Error('meeting open failed')
    const old = UtteranceScope.create(epochs, meeting.token, 'u', null)
    if (!old.ok) throw new Error('utterance open failed')
    old.scope.cancel()
    const current = UtteranceScope.create(epochs, meeting.token, 'u', old.scope.token.epoch)
    if (!current.ok) throw new Error('second utterance open failed')
    expect(old.scope.commitStage('translation', { text: '古い訳' })).toMatchObject({ ok: false, code: 'StaleEpoch' })
    expect(current.scope.commitStage('translation', { text: '新しい訳' })).toMatchObject({ ok: true })
  })

  it('does not call unrouted virtual-mic audio delivered', () => {
    expect(bindSpeechTerminalOutcome('u1', { kind: 'undelivered', lastFact: 'none', reason: 'no-route' })).toEqual({
      effectKey: 'u1', kind: 'undelivered', lastFact: 'none', reason: 'no-route'
    })
    expect(bindSpeechTerminalOutcome('u1', {
      kind: 'driver-progress-observed', playbackGeneration: 2, playedFrames: 480,
      ownerClientId: 7, ownerGeneration: 9, ownerProcessId: 1234,
      committedFrameCounterBefore: '100', committedFrameCounterAfter: '580',
      committedFramesObserved: '480', confirmation: 'payload-uncorrelated'
    })).toMatchObject({
      effectKey: 'u1', kind: 'driver-progress-observed', committedFramesObserved: '480', confirmation: 'payload-uncorrelated'
    })
  })

  it('fails closed on an unknown adapter fact', () => {
    expect(bindSpeechTerminalOutcome('u1', { kind: 'future-success' } as never)).toEqual({
      effectKey: 'u1', kind: 'failed', retryable: false, reason: 'invariant-violation'
    })
  })
})

describe('0.3 P24 recording authorization and OFF barrier', () => {
  const auth = (meetingId = 'm'): RecordingAuthorization => ({
    meetingId, policyVersion: 'recording-v1', locale: 'ja-JP', storageMode: 'local',
    providerMode: 'none', attestedAt: '2026-08-28T00:00:00.000Z'
  })

  it('defaults OFF and refuses missing or mismatched authorization', async () => {
    const coordinator = new RecordingCoordinator({ meetingId: 'm', meetingEpoch: 1, policyVersion: 'recording-v1', openWriter: vi.fn() })
    await expect(coordinator.enable(null)).resolves.toMatchObject({ ok: false, reason: 'authorization-required' })
    await expect(coordinator.enable(auth('other'))).resolves.toMatchObject({ ok: false, reason: 'meeting-mismatch' })
    expect(coordinator.snapshot().state).toBe('Off')
  })

  it('atomically detaches all channels before awaiting close and re-enable uses new parts', async () => {
    const closeGates = new Map<string, ReturnType<typeof deferred<void>>>()
    const writes: string[] = []
    const coordinator = new RecordingCoordinator({
      meetingId: 'm', meetingEpoch: 1, policyVersion: 'recording-v1',
      openWriter: async (part) => {
        const gate = deferred<void>(); closeGates.set(`${part.recordingEpoch}:${part.channel}`, gate)
        return { append: () => writes.push(`${part.recordingEpoch}:${part.channel}`), close: () => gate.promise }
      }
    })
    await expect(coordinator.enable(auth())).resolves.toMatchObject({ ok: true, partNumber: 1 })
    expect(coordinator.append('remote', new Uint8Array([1]))).toBe(true)
    const stopping = coordinator.disable(false)
    expect(coordinator.append('remote', new Uint8Array([2]))).toBe(false)
    for (const gate of closeGates.values()) gate.resolve()
    await expect(stopping).resolves.toMatchObject({ ok: true, state: 'Off' })
    await expect(coordinator.enable(auth())).resolves.toMatchObject({ ok: true, partNumber: 2 })
    expect(writes).toEqual(['1:remote'])
  })
})

describe('0.3 P23 NinjaMicWriterDiagnosticsV1 production decoder', () => {
  it('decodes the frozen 32-byte little-endian layout fieldwise', () => {
    const bytes = new Uint8Array(32)
    const view = new DataView(bytes.buffer)
    view.setUint32(0, 1, true); view.setUint32(4, 32, true); view.setUint32(8, 2, true)
    view.setUint32(12, 7, true); view.setUint32(16, 9, true); view.setInt32(20, 1234, true)
    view.setBigUint64(24, 0x0102030405060708n, true)
    expect(decodeNinjaMicWriterDiagnosticsV1(bytes)).toEqual({
      abiVersion: 1, byteSize: 32, phase: 'Retiring', ownerClientId: 7,
      ownerGeneration: 9, ownerProcessId: 1234, committedFrameCounter: 0x0102030405060708n
    })
  })

  it('rejects wrong size, ABI and enum rather than raw-casting partial bytes', () => {
    expect(() => decodeNinjaMicWriterDiagnosticsV1(new Uint8Array(31))).toThrow('byte-size')
    const bytes = new Uint8Array(32); const view = new DataView(bytes.buffer)
    view.setUint32(0, 2, true); view.setUint32(4, 32, true)
    expect(() => decodeNinjaMicWriterDiagnosticsV1(bytes)).toThrow('abi-version')
    view.setUint32(0, 1, true); view.setUint32(8, 99, true)
    expect(() => decodeNinjaMicWriterDiagnosticsV1(bytes)).toThrow('phase')
  })
})
