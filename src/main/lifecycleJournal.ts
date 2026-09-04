import {
  appendFile,
  chmod,
  mkdir,
  readFile,
  rename,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { contentFreeDebugErrorClass } from './debugPrivacy'

const SCHEMA_VERSION = '1.0.0' as const
const ACTIVE_FILE = 'process-lifecycle.ndjson'
const BACKUP_FILE = 'process-lifecycle.1.ndjson'
const MARKER_FILE = 'process-lifecycle-active.json'
const DEFAULT_MAX_FILE_BYTES = 256 * 1024

export type ProcessLifecycleEdition = 'personal' | 'commercial'

export interface ProcessLifecycleBuild {
  appVersion: string
  electronVersion: string
  edition: ProcessLifecycleEdition
}

type ExpectedQuitReason = 'before-quit' | 'startup-fatal'
type CloseOutcome = 'clean'

interface ActiveRunMarker {
  schemaVersion: typeof SCHEMA_VERSION
  runId: string
  pid: number
  startedAt: string
  build: ProcessLifecycleBuild
}

interface JournalOptions {
  userDataPath: string
  build: ProcessLifecycleBuild
  pid?: number
  runId?: string
  now?: () => number
  maxFileBytes?: number
}

interface RendererGoneInput {
  reason?: unknown
  exitCode?: unknown
}

interface ChildGoneInput extends RendererGoneInput {
  type?: unknown
  // Electron also supplies name/serviceName. It is deliberately not persisted:
  // those fields are not required to classify the termination and are not part
  // of this journal's closed, content-free schema.
  serviceName?: unknown
  name?: unknown
}

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
const SAFE_BUILD_LABEL = /^[A-Za-z0-9._+-]{1,64}$/u
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u

function safeBuildLabel(value: string): string {
  return SAFE_BUILD_LABEL.test(value) ? value : 'unknown'
}

function normalizeBuild(build: ProcessLifecycleBuild): ProcessLifecycleBuild {
  return Object.freeze({
    appVersion: safeBuildLabel(build.appVersion),
    electronVersion: safeBuildLabel(build.electronVersion),
    edition: build.edition === 'commercial' ? 'commercial' : 'personal'
  })
}

function normalizeExitCode(value: unknown): number | null {
  return Number.isSafeInteger(value) && (value as number) >= -2_147_483_648 &&
    (value as number) <= 2_147_483_647
    ? value as number
    : null
}

const GONE_REASONS = new Set([
  'clean-exit',
  'abnormal-exit',
  'killed',
  'crashed',
  'oom',
  'launch-failed',
  'integrity-failure'
])
const PROCESS_TYPES = new Set([
  'utility',
  'zygote',
  'sandbox-helper',
  'gpu',
  'pepper-plugin',
  'pepper-plugin-broker'
])
const ERROR_CLASSES = new Set([
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'AbortError',
  'TimeoutError',
  'SystemError'
])

function normalizeGoneReason(value: unknown): string {
  return typeof value === 'string' && GONE_REASONS.has(value) ? value : 'unknown'
}

function normalizeProcessType(value: unknown): string {
  if (typeof value !== 'string') return 'unknown'
  const normalized = value.trim().toLowerCase().replaceAll(' ', '-')
  return PROCESS_TYPES.has(normalized) ? normalized : 'unknown'
}

function normalizeErrorClass(error: unknown): string {
  const value = contentFreeDebugErrorClass(error)
  return ERROR_CLASSES.has(value) ? value : 'UnknownError'
}

function isActiveRunMarker(value: unknown): value is ActiveRunMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const marker = value as Record<string, unknown>
  const build = marker.build
  return marker.schemaVersion === SCHEMA_VERSION &&
    typeof marker.runId === 'string' && RUN_ID.test(marker.runId) &&
    Number.isSafeInteger(marker.pid) && (marker.pid as number) > 0 &&
    typeof marker.startedAt === 'string' && ISO_TIMESTAMP.test(marker.startedAt) &&
    !!build && typeof build === 'object' && !Array.isArray(build) &&
    typeof (build as Record<string, unknown>).appVersion === 'string' &&
    SAFE_BUILD_LABEL.test((build as Record<string, unknown>).appVersion as string) &&
    typeof (build as Record<string, unknown>).electronVersion === 'string' &&
    SAFE_BUILD_LABEL.test((build as Record<string, unknown>).electronVersion as string) &&
    ((build as Record<string, unknown>).edition === 'personal' ||
      (build as Record<string, unknown>).edition === 'commercial')
}

/**
 * S57: process health only. The public methods accept closed enums/numbers and
 * error objects whose message/stack are discarded. No audio, transcript, URL,
 * token, provider body, or renderer payload has a route into the serialized schema.
 *
 * All filesystem work is serialized on an asynchronous queue. Callers never
 * await it on the startup/window path; only normal quit awaits close after the
 * existing cleanup work has completed.
 */
export class ProcessLifecycleJournal {
  private readonly dir: string
  private readonly activePath: string
  private readonly backupPath: string
  private readonly markerPath: string
  private readonly build: ProcessLifecycleBuild
  private readonly pid: number
  private readonly runId: string
  private readonly now: () => number
  private readonly maxFileBytes: number
  private tail: Promise<void> = Promise.resolve()
  private started = false
  private closed = false
  private closePromise: Promise<void> | null = null
  private expectedQuitRecorded = false

  constructor(options: JournalOptions) {
    this.dir = options.userDataPath
    this.activePath = join(this.dir, ACTIVE_FILE)
    this.backupPath = join(this.dir, BACKUP_FILE)
    this.markerPath = join(this.dir, MARKER_FILE)
    this.build = normalizeBuild(options.build)
    this.pid = Number.isSafeInteger(options.pid) && (options.pid as number) > 0
      ? options.pid as number
      : process.pid
    this.runId = options.runId && RUN_ID.test(options.runId) ? options.runId : randomUUID()
    this.now = options.now ?? Date.now
    this.maxFileBytes = Number.isSafeInteger(options.maxFileBytes) &&
      (options.maxFileBytes as number) >= 512
      ? options.maxFileBytes as number
      : DEFAULT_MAX_FILE_BYTES
  }

  start(): Promise<void> {
    if (this.started) return this.tail
    this.started = true
    const startedAt = this.timestamp()
    const marker: ActiveRunMarker = {
      schemaVersion: SCHEMA_VERSION,
      runId: this.runId,
      pid: this.pid,
      startedAt,
      build: this.build
    }
    return this.enqueue(async () => {
      await mkdir(this.dir, { recursive: true })
      const previous = await this.readMarker()
      await this.writeMarker(marker)
      if (previous.kind === 'valid') {
        await this.appendEvent({
          event: 'previous-run-unclean',
          previousRunId: previous.marker.runId,
          previousPid: previous.marker.pid,
          detection: 'active-marker-left-behind'
        })
      } else if (previous.kind === 'invalid') {
        await this.appendEvent({
          event: 'previous-run-unclean',
          previousRunId: null,
          previousPid: null,
          detection: 'invalid-active-marker'
        })
      }
      await this.appendEvent({ event: 'run-start', startedAt })
    })
  }

  recordReady(): void {
    this.record({ event: 'app-ready' })
  }

  recordWindowShown(): void {
    this.record({ event: 'window-shown' })
  }

  recordRendererGone(details: RendererGoneInput): void {
    this.record({
      event: 'render-process-gone',
      reason: normalizeGoneReason(details.reason),
      exitCode: normalizeExitCode(details.exitCode)
    })
  }

  recordChildGone(details: ChildGoneInput): void {
    this.record({
      event: 'child-process-gone',
      processType: normalizeProcessType(details.type),
      reason: normalizeGoneReason(details.reason),
      exitCode: normalizeExitCode(details.exitCode)
    })
  }

  recordUnresponsive(): void {
    this.record({ event: 'unresponsive' })
  }

  recordProcessFault(event: 'uncaughtException' | 'unhandledRejection', error: unknown): void {
    this.record({ event, errorClass: normalizeErrorClass(error) })
  }

  recordExpectedQuit(reason: ExpectedQuitReason): void {
    if (this.expectedQuitRecorded) return
    this.expectedQuitRecorded = true
    this.record({ event: 'expected-quit', reason })
  }

  flush(): Promise<void> {
    return this.tail
  }

  close(outcome: CloseOutcome): Promise<void> {
    if (this.closePromise) return this.closePromise
    this.closed = true
    this.closePromise = this.enqueue(async () => {
      await this.appendEvent({ event: 'run-closed', outcome })
      const marker = await this.readMarker()
      if (marker.kind !== 'valid' || marker.marker.runId !== this.runId) return
      await unlink(this.markerPath)
    })
    return this.closePromise
  }

  private record(fields: Record<string, unknown>): void {
    if (!this.started || this.closed) return
    void this.enqueue(() => this.appendEvent(fields))
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const next = this.tail.then(operation, operation).catch(() => undefined)
    this.tail = next
    return next
  }

  private timestamp(): string {
    try {
      const value = this.now()
      if (Number.isFinite(value)) return new Date(value).toISOString()
    } catch {
      // A broken clock must not become a product crash.
    }
    return new Date(0).toISOString()
  }

  private async appendEvent(fields: Record<string, unknown>): Promise<void> {
    const line = `${JSON.stringify({
      schemaVersion: SCHEMA_VERSION,
      at: this.timestamp(),
      runId: this.runId,
      pid: this.pid,
      build: this.build,
      ...fields
    })}\n`
    const lineBytes = Buffer.byteLength(line)
    if (lineBytes > this.maxFileBytes) return

    let currentBytes = 0
    try {
      currentBytes = (await stat(this.activePath)).size
    } catch {
      // First append or a concurrently removed diagnostic file.
    }
    if (currentBytes > this.maxFileBytes) {
      await unlink(this.activePath).catch(() => undefined)
      currentBytes = 0
    }
    try {
      if ((await stat(this.backupPath)).size > this.maxFileBytes) {
        await unlink(this.backupPath).catch(() => undefined)
      }
    } catch {
      // No backup yet.
    }
    if (currentBytes + lineBytes > this.maxFileBytes) {
      await unlink(this.backupPath).catch(() => undefined)
      await rename(this.activePath, this.backupPath).catch(() => undefined)
    }
    await appendFile(this.activePath, line, { encoding: 'utf8', mode: 0o600 })
    await chmod(this.activePath, 0o600)
  }

  private async readMarker(): Promise<
    { kind: 'missing' } | { kind: 'invalid' } | { kind: 'valid'; marker: ActiveRunMarker }
  > {
    let raw: string
    try {
      raw = await readFile(this.markerPath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
      return { kind: 'invalid' }
    }
    try {
      const parsed: unknown = JSON.parse(raw)
      return isActiveRunMarker(parsed) ? { kind: 'valid', marker: parsed } : { kind: 'invalid' }
    } catch {
      return { kind: 'invalid' }
    }
  }

  private async writeMarker(marker: ActiveRunMarker): Promise<void> {
    // primary single-instance ownership makes one fixed temp path sufficient;
    // a crash during publication can therefore leave at most one orphan temp.
    const temporary = `${this.markerPath}.tmp`
    await writeFile(temporary, `${JSON.stringify(marker)}\n`, { encoding: 'utf8', mode: 0o600 })
    await chmod(temporary, 0o600)
    await rename(temporary, this.markerPath)
  }
}
