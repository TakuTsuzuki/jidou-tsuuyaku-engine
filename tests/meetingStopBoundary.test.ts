import { beforeEach, expect, it, vi } from 'vitest'
import type { AppStatus } from '@shared/types'
import { createEpochRegistry } from '../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator, type MeetingStartContext } from '../src/main/runtime/MeetingRuntimeCoordinator'

// Exercise the production IPC body and FIFO; hardware and billing effects are
// controllable ports so no profile, microphone or cloud service is accessed.
const ports = vi.hoisted(() => ({
  runtime: null as MeetingRuntimeCoordinator | null,
  restore: vi.fn(),
  status: { listening: false } as AppStatus,
  listenStop: vi.fn(),
  relayStop: vi.fn(),
  standalone: false,
  speakStop: vi.fn()
}))
vi.mock('electron', () => ({ app: {}, shell: {}, systemPreferences: {} }))
vi.mock('../src/main/config', () => ({ config: {} }))
vi.mock('../src/main/debugServer', () => ({}))
vi.mock('../src/main/listen', () => ({}))
vi.mock('../src/main/speak', () => ({}))
vi.mock('../src/main/credentials', () => ({}))
vi.mock('../src/main/helperProcesses', () => ({}))
vi.mock('../src/main/pipeline/llm', () => ({}))
vi.mock('../src/main/speak/audioRoute', () => ({}))
vi.mock('../src/main/audio/diagnostics', () => ({}))
vi.mock('../src/main/language/LanguageBootstrap', () => ({}))
vi.mock('../src/main/language/translationFeatureStart', () => ({}))
vi.mock('../src/main/audio/startRecordingCore', () => ({
  // Exercise the production prepare/drain callbacks without device preparation.
  startRecordingCore: async (_input: unknown, deps: { prepareMeeting(): void }) => {
    deps.prepareMeeting()
    return ports.status
  }
}))
vi.mock('../src/main/runtime/compositionState', () => ({
  get meetingRuntime() { return ports.runtime },
  listen: {
    getStatus: () => ports.status,
    stop: () => ports.listenStop(),
    hasStandaloneSpeech: () => ports.standalone,
    hasOpenNote: () => false,
    setInitialCapabilitySelection: vi.fn(),
    setSessionStamp: vi.fn()
  },
  speak: { stopForMeetingEnd: () => ports.speakStop(), phaseNow: () => 'idle' },
  languageRuntime: { endMeeting: vi.fn() },
  setPrepareFeatureStart: () => {},
  setRefreshSimultaneousGuard: () => {},
  refreshSimultaneousGuard: () => {},
  commercialUiPreviewRun: false
}))
vi.mock('../src/main/runtime/BillingRuntime', () => ({
  restoreDefaultProcessingMode: () => ports.restore(),
  applyPendingProcessingMode: vi.fn(),
  relay: { stopMeeting: () => ports.relayStop() },
  simultaneousIntent: {},
  boostCloudActive: () => false,
  publishSimultaneousRuntime: () => {}
}))
import { startListening, stopListening } from '../src/main/runtime/AudioRuntime'

beforeEach(() => {
  ports.status = { listening: false } as AppStatus
  ports.restore.mockReset().mockResolvedValue(undefined)
  ports.listenStop.mockReset()
  ports.relayStop.mockReset().mockResolvedValue(undefined)
  ports.standalone = false
  ports.speakStop.mockReset().mockResolvedValue(undefined)
})

it('S60-8 meeting start awaits old standalone speech and journal closure before activation', async () => {
  const runtime = ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
  ports.standalone = true
  let finish!: () => void
  const order: string[] = []
  ports.speakStop.mockImplementation(() => {
    order.push('cancel-speech')
    return new Promise<void>(resolve => { finish = resolve })
  })
  ports.listenStop.mockImplementation(async () => {
    order.push('close-journal')
    ports.standalone = false
    return ports.status
  })
  const starting = startListening()
  await vi.waitFor(() => expect(ports.speakStop).toHaveBeenCalledOnce())
  expect(runtime.currentToken()).toBeNull()
  expect(ports.listenStop).toHaveBeenCalledOnce()
  finish()
  await starting
  expect(order).toEqual(['cancel-speech', 'close-journal'])
  expect(runtime.currentToken()).not.toBeNull()
})

it('S60-8 Stop without a meeting still closes the standalone speech record', async () => {
  ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
  ports.standalone = true
  ports.listenStop.mockImplementation(async () => {
    ports.standalone = false
    return ports.status
  })
  await stopListening()
  expect(ports.speakStop).toHaveBeenCalledOnce()
  expect(ports.listenStop).toHaveBeenCalledOnce()
})

it.each([false, true])('S60-7 still stops relay after Listen rejects, preserving both failures (relay fails: %s)', async (relayFails) => {
  const runtime = ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
  const order: string[] = []
  const currentIssue = { stage: 'remote-flush', kind: 'timeout', reason: 'provider-terminal-timeout' } as const
  ports.status = { ...ports.status, lastMeetingOutcome: {
    kind: 'failed', issues: [{ stage: 'artifact', kind: 'error', reason: 'previous-meeting-failure' }]
  } }
  ports.listenStop.mockImplementation(async () => {
    order.push('listen')
    if (relayFails) ports.status = { ...ports.status, lastMeetingOutcome: { kind: 'incomplete', issues: [currentIssue] } }
    throw new Error('synthetic listen finalization failure')
  })
  ports.relayStop.mockImplementation(async () => {
    order.push('relay')
    if (relayFails) throw new Error('synthetic relay stop failure')
  })
  await startListening()
  const status = await stopListening()
  expect(order).toEqual(['listen', 'relay'])
  expect(runtime.state()).toBe('Failed')
  expect(runtime.hasPendingCleanup()).toBe(true)
  expect(status.lastMeetingOutcome?.kind).toBe('failed')
  expect(status.lastMeetingOutcome?.issues).toEqual(expect.arrayContaining([
    ...(relayFails ? [currentIssue] : []),
    { stage: 'drain', kind: 'error', reason: 'listen-stop:synthetic listen finalization failure' },
    ...(relayFails ? [{ stage: 'release', kind: 'error', reason: 'relay-stop:synthetic relay stop failure' }] : [])
  ]))
})

it('S60-7 relay cleanup failure preserves the incomplete Listen finalization', async () => {
  ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
  const issue = { stage: 'remote-flush', kind: 'timeout', reason: 'provider-terminal-timeout' } as const
  ports.listenStop.mockResolvedValue({ ...ports.status, lastMeetingOutcome: { kind: 'incomplete', issues: [issue] } })
  ports.relayStop.mockRejectedValue(new Error('synthetic relay stop failure'))
  await startListening()
  const status = await stopListening()
  expect(status.lastMeetingOutcome).toMatchObject({ kind: 'failed', issues: expect.arrayContaining([
    issue, expect.objectContaining({ kind: 'error', reason: expect.stringContaining('synthetic relay stop failure') })
  ]) })
  expect(ports.runtime.hasPendingCleanup()).toBe(true)
})

it('S60-7 a terminal close issue requires retry; translation-only failure does not', async () => {
  for (const stage of ['remote-close', 'my-close', 'translation'] as const) {
    const runtime = ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
    ports.listenStop.mockResolvedValue({ ...ports.status, lastMeetingOutcome: {
      kind: 'failed', issues: [{ stage, kind: 'error', reason: 'synthetic failure' }]
    } })
    await startListening()
    const status = await stopListening()
    expect(status.lastMeetingOutcome?.kind).toBe('failed')
    expect(runtime.hasPendingCleanup()).toBe(stage !== 'translation')
  }
})

it('S47/S61: the next meeting waits for the previous Stop mode cleanup', async () => {
  const runtime = ports.runtime = new MeetingRuntimeCoordinator(createEpochRegistry())
  let release!: () => void
  const cleanup = new Promise<void>(resolve => { release = resolve })
  let entered!: () => void
  const cleaning = new Promise<void>(resolve => { entered = resolve })
  ports.restore.mockImplementation(() => { entered(); return cleanup })
  await runtime.start(async ({ activate }) => { activate({}) })
  const stopped = stopListening()
  const next = vi.fn(async ({ activate }: MeetingStartContext) => { activate({}) })
  const restarted = runtime.start(next)
  await cleaning
  // Allow any already-queued Start to run while cleanup remains blocked.
  await new Promise(resolve => setTimeout(resolve, 0))
  const startsBeforeCleanup = next.mock.calls.length
  release()
  await Promise.all([stopped, restarted])
  expect(startsBeforeCleanup).toBe(0)
  expect(next).toHaveBeenCalledOnce()
  expect(runtime.state()).toBe('Active')
})
