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

function mockProcessTable() {
  const table = { rows: [
    { pid: 900, ppid: 1, born: 10 },
    { pid: 901, ppid: 900, born: 11 },
    { pid: 902, ppid: 901, born: 12 }
  ], unreadable: new Set<number>() }
  let calibrated = false
  vi.mocked(execFileSync).mockImplementation(((file: string, args: string[]) => {
    if (file === '/usr/bin/python3') { calibrated = true; return '' }
    if (file === '/bin/ps') return table.rows.map(row => `${row.pid} ${row.ppid} /fake/process`).join('\n')
    if (file.endsWith('/process-usage')) return args.flatMap(value => {
      const pid = Number(value)
      if (pid === process.pid) return [`${pid} 1 ${calibrated ? 0.38 : 0} 100 1`]
      const row = table.rows.find(candidate => candidate.pid === pid)
      return row && !table.unreadable.has(pid) ? [`${pid} 1 0 100 ${row.born}`] : []
    }).join('\n')
    if (file === '/usr/sbin/ioreg') return '"Device Utilization %"=2'
    return ''
  }) as typeof execFileSync)
  return table
}

it('rejects reused root and child PIDs and their descendants while retaining real orphaned children', () => {
  const table = mockProcessTable()
  const monitor = new RuntimePerformanceObserver('/fake', '/scratch')
  monitor.start(900)
  monitor.stop()
  expect(monitor.samples[0].processes.map(row => row.pid)).toEqual([900, 901, 902])
  table.rows = [
    { pid: 900, ppid: 1, born: 10 },
    { pid: 901, ppid: 1, born: 21 }, // unrelated process reuses the old child PID
    { pid: 902, ppid: 1, born: 12 }, // actual child outlives/reparents from its parent
    { pid: 903, ppid: 901, born: 22 },
    { pid: 904, ppid: 900, born: 23 } // newly created real child remains measurable
  ]
  monitor.sample()
  expect(monitor.samples.at(-1)!.processes.map(row => row.pid)).toEqual([900, 902, 904])
  table.rows = [
    { pid: 900, ppid: 1, born: 30 }, // root PID also reused before the next sample
    { pid: 902, ppid: 1, born: 12 },
    { pid: 904, ppid: 900, born: 32 },
    { pid: 905, ppid: 904, born: 33 }
  ]
  expect(monitor.survivors()).toEqual([902])
  monitor.sample()
  expect(monitor.samples.at(-1)!.processes.map(row => row.pid)).toEqual([902])
})

it('does not report successful cleanup when a still-listed owned PID has unreadable birth identity', () => {
  const table = mockProcessTable()
  const monitor = new RuntimePerformanceObserver('/fake', '/scratch')
  monitor.start(900)
  monitor.stop()
  table.rows = [{ pid: 902, ppid: 1, born: 12 }]
  table.unreadable.add(902)
  expect(() => monitor.survivors()).toThrow('owned-process-identity-unreadable')
  table.rows = []
  expect(monitor.survivors()).toEqual([])
})
