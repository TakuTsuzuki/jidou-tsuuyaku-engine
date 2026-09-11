import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { summarizeUsage } from './meeting-performance-metrics'

type UsageSample = Parameters<typeof summarizeUsage>[0][number]
type Sample = UsageSample & { osServicesDetected: number; gpuDevicePercent: number | null }

/** Existing calibrated native counter and aggregation, shared by real-I/O smokes. */
export class RuntimePerformanceObserver {
  readonly samples: Sample[] = []
  readonly calibration: { ownDelta: number; exitedChildDelta: number }
  stage = 'startup'
  failure: Error | null = null
  private known = new Set<number>()
  private timer: ReturnType<typeof setInterval> | undefined
  private readonly usageBin: string

  constructor(root: string, scratch: string) {
    this.usageBin = join(scratch, 'process-usage')
    execFileSync('xcrun', ['clang', '-O2', join(root, 'scripts/e2e/process-usage.c'), '-o', this.usageBin])
    const before = this.readUsage([process.pid])[0]
    execFileSync('/usr/bin/python3', ['-c',
      'import time\nstart=time.process_time()\nwhile time.process_time()-start < 0.35: pass'])
    const after = this.readUsage([process.pid])[0]
    this.calibration = { ownDelta: after.ownSeconds - before.ownSeconds,
      exitedChildDelta: after.exitedChildSeconds - before.exitedChildSeconds }
    if (this.calibration.exitedChildDelta < 0.30 || this.calibration.exitedChildDelta > 0.80 ||
        this.calibration.ownDelta > 0.1) throw new Error('cpu-calibration-failed')
  }

  private readUsage(pids: number[]): UsageSample['processes'] {
    return execFileSync(this.usageBin, pids.map(String), { encoding: 'utf8' })
      .trim().split('\n').filter(Boolean).map(line => {
        const [pid, ownSeconds, exitedChildSeconds, rssBytes, born] = line.split(' ').map(Number)
        return { pid, ownSeconds, exitedChildSeconds, rssBytes, born }
      })
  }

  start(rootPid: number): void {
    this.known.add(rootPid)
    this.sample()
    this.timer = setInterval(() => {
      try { this.sample() } catch (error) { this.failure = error as Error; this.stop() }
    }, 1000)
  }

  sample(): void {
    const rows = processRows()
    let added = true
    while (added) {
      added = false
      for (const row of rows) if (this.known.has(row.ppid) && !this.known.has(row.pid)) {
        this.known.add(row.pid)
        added = true
      }
    }
    const family = rows.filter(row => this.known.has(row.pid))
    const services = rows.filter(row => !this.known.has(row.pid) &&
      /localspeechrecognition|corespeechd|modelmanagerd|ANECompilerService|\/aned$|aneuserd|intelligenced|intelligenceplatformd/iu.test(row.name))
    const readings = new Map(this.readUsage([...family, ...services].map(row => row.pid)).map(row => [row.pid, row]))
    const measured = (input: typeof rows) => input.flatMap(row => {
      const reading = readings.get(row.pid)
      return reading ? [{ ...row, ...reading }] : []
    })
    const gpu = execFileSync('/usr/sbin/ioreg', ['-r', '-c', 'IOAccelerator', '-l'], { encoding: 'utf8' })
    const utilization = gpu.match(/"Device Utilization %"=(\d+)/)?.[1]
    this.samples.push({ stage: this.stage, wallMs: Date.now(), processes: measured(family),
      osServices: measured(services), osServicesDetected: services.length,
      osServicesUnreadable: services.filter(row => !readings.has(row.pid)).length,
      gpuDevicePercent: utilization === undefined ? null : Number(utilization) })
  }

  stop(): void { clearInterval(this.timer) }
  summary(): ReturnType<typeof summarizeUsage> { return summarizeUsage(this.samples) }
  survivors(): number[] { return processRows().filter(row => this.known.has(row.pid)).map(row => row.pid) }
}

function processRows() {
  return execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).trim().split('\n').map(line => {
    const [, pid, ppid, name] = line.match(/^\s*(\d+)\s+(\d+)\s+(.+)$/) ?? []
    return { pid: Number(pid), ppid: Number(ppid), name }
  })
}

export function assertDebugPortOwner(rootPid?: number): void {
  let pids: number[] = []
  try {
    pids = execFileSync('/usr/sbin/lsof', ['-nP', '-iTCP:8299', '-sTCP:LISTEN', '-t'], { encoding: 'utf8' })
      .trim().split(/\s+/).filter(Boolean).map(Number)
  } catch (error) { if ((error as { status?: number }).status !== 1) throw error }
  if (rootPid === undefined ? pids.length !== 0 : pids.join(',') !== String(rootPid)) {
    throw new Error('debug-port-owner-mismatch')
  }
}

export function buildIdentity(root: string) {
  const hashFiles = (directory: string) => Object.fromEntries(readdirSync(join(root, directory), { recursive: true, encoding: 'utf8' })
    .filter(path => statSync(join(root, directory, path)).isFile()).sort().map(path => [path,
      createHash('sha256').update(readFileSync(join(root, directory, path))).digest('hex')]))
  return { sourceRevision: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    sourceDiffSha256: createHash('sha256').update(execFileSync('git', ['diff', 'HEAD'], { cwd: root })).digest('hex'),
    compiledFiles: hashFiles('out'), nativeFiles: hashFiles('vendor/bin') }
}

const flowKeys = ['ingestFrames', 'sttConsumed', 'journalDropped', 'finalsEmitted'] as const
const aecKeys = ['remoteInput', 'remoteActive', 'micInput', 'rawMicActive', 'processed', 'processedActive',
  'rawFallback', 'lateOrInvalid', 'referenceMatched', 'referenceMissing', 'timelineResets', 'helperStarts'] as const

/** A strict allowlist even if the read-only debug endpoint gains fields later. */
export function contentFreeCaptureState(value: unknown) {
  const input = value as Record<string, any>
  const counters = <K extends string>(source: unknown, keys: readonly K[]): Record<K, number> =>
    Object.fromEntries(keys.map(key => [key, typeof (source as any)?.[key] === 'number' &&
      Number.isFinite((source as any)[key]) ? (source as any)[key] : -1])) as Record<K, number>
  return { status: { listening: input?.status?.listening === true, sttReady: input?.status?.sttReady === true,
    recordingEnabled: input?.status?.recordingEnabled === true },
    listenFlow: { remote: counters(input?.listenFlow?.remote, flowKeys), me: counters(input?.listenFlow?.me, flowKeys) },
    acousticEcho: input?.acousticEcho ? counters(input.acousticEcho, aecKeys) : null }
}

export function assertCaptureFlow(snapshot: ReturnType<typeof contentFreeCaptureState>): void {
  for (const lane of ['remote', 'me'] as const) {
    const flow = snapshot.listenFlow[lane]
    if (flow.ingestFrames <= 0 || flow.sttConsumed <= 0) throw new Error(`capture-inactive-${lane}`)
    if (flow.journalDropped !== 0) throw new Error(`capture-loss-${lane}`)
  }
  const aec = snapshot.acousticEcho
  if (!aec || aec.remoteInput <= 0 || aec.micInput <= 0 || aec.processed <= 0) throw new Error('aec-not-processing')
}
