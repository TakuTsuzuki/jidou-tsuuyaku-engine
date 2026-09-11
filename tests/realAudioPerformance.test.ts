import { afterEach, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { assertCaptureFlow, contentFreeCaptureState, RuntimePerformanceObserver } from '../scripts/e2e/runtime-performance-observer'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks() })

const state = () => ({
  status: { listening: true, sttReady: true, recordingEnabled: true, message: 'private content' },
  listenFlow: {
    remote: { ingestFrames: 100, sttConsumed: 100, journalDropped: 0, finalsEmitted: 1 },
    me: { ingestFrames: 100, sttConsumed: 100, journalDropped: 0, finalsEmitted: 0 }
  },
  acousticEcho: { remoteInput: 100, micInput: 100, processed: 99, rawFallback: 1, helperStarts: 1 },
  segments: [{ text: 'private content' }], deviceName: 'private device'
})

it('retains real capture counters while excluding content and device fields', () => {
  const result = contentFreeCaptureState(state())
  expect(JSON.stringify(result)).not.toContain('private')
  expect(result.acousticEcho?.processed).toBe(99)
  expect(() => assertCaptureFlow(result)).not.toThrow()
})

it('rejects a bypassed AEC path even when STT receives audio', () => {
  const input = state()
  input.acousticEcho.processed = 0
  input.acousticEcho.rawFallback = 100
  expect(() => assertCaptureFlow(contentFreeCaptureState(input))).toThrow('aec-not-processing')
})

it('rejects capture loss or an inactive lane instead of accepting a visible remote phrase alone', () => {
  const lost = state()
  lost.listenFlow.me.journalDropped = 1
  expect(() => assertCaptureFlow(contentFreeCaptureState(lost))).toThrow('capture-loss-me')
  const absent = state()
  absent.listenFlow.me.ingestFrames = 0
  absent.listenFlow.me.sttConsumed = 0
  expect(() => assertCaptureFlow(contentFreeCaptureState(absent))).toThrow('capture-inactive-me')
})

it('samples during an asynchronous wait and detects an owned child left after the app exits', async () => {
  vi.useFakeTimers()
  let calibrated = false
  let appAlive = true
  let childAlive = true
  vi.mocked(execFileSync).mockImplementation(((file: string, args: string[]) => {
    if (file === '/usr/bin/python3') { calibrated = true; return '' }
    if (file === '/bin/ps') return [appAlive ? '900 1 /fake/Electron' : '', childAlive ? '901 900 /fake/audio-aec' : ''].filter(Boolean).join('\n')
    if (file.endsWith('/process-usage')) return args.map(pid =>
      `${pid} ${calibrated ? 1.001 : 1} ${calibrated ? 0.38 : 0} 100 10`).join('\n')
    if (file === '/usr/sbin/ioreg') return '"Device Utilization %"=2'
    return ''
  }) as typeof execFileSync)
  const monitor = new RuntimePerformanceObserver('/fake', '/scratch')
  monitor.start(900)
  await vi.advanceTimersByTimeAsync(1000)
  expect(monitor.samples).toHaveLength(2)
  expect(monitor.calibration.exitedChildDelta).toBe(0.38)
  monitor.stop()
  appAlive = false
  expect(monitor.survivors()).toEqual([901])
  childAlive = false
  expect(monitor.survivors()).toEqual([])
})
