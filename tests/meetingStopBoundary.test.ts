import { expect, it, vi } from 'vitest'
import { createEpochRegistry } from '../src/main/kernel/epoch'
import { MeetingRuntimeCoordinator, type MeetingStartContext } from '../src/main/runtime/MeetingRuntimeCoordinator'

// Exercise the production IPC body and FIFO; hardware and billing effects are
// controllable ports so no profile, microphone or cloud service is accessed.
const ports = vi.hoisted(() => ({
  runtime: null as MeetingRuntimeCoordinator | null,
  restore: vi.fn(),
  status: { listening: false }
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
vi.mock('../src/main/runtime/compositionState', () => ({
  get meetingRuntime() { return ports.runtime },
  listen: { getStatus: () => ports.status },
  setPrepareFeatureStart: () => {},
  commercialUiPreviewRun: false
}))
vi.mock('../src/main/runtime/BillingRuntime', () => ({
  restoreDefaultProcessingMode: () => ports.restore(),
  simultaneousIntent: {},
  boostCloudActive: () => false,
  publishSimultaneousRuntime: () => {}
}))
import { stopListening } from '../src/main/runtime/AudioRuntime'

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
