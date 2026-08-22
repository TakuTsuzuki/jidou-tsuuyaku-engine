import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { access, open, readFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import {
  canonicalLanguageSetupBytes,
  isLanguageSetupProgressV1,
  type LanguageSetupProgressV1,
  type LanguageSetupProgressResult,
  type SaveLanguageSetupProgressCommand
} from '../../shared/languageProfile'

type LoadResult =
  | { readonly kind: 'absent'; readonly progressRevision: 0 }
  | { readonly kind: 'progress'; readonly progress: LanguageSetupProgressV1 }
  | { readonly kind: 'setup_progress_corrupt'; readonly reason: 'malformed_json' | 'schema_invalid' | 'step_invariant' | 'invalid_storage_version'; readonly rawSha256: string }
  | { readonly kind: 'setup_progress_future_version'; readonly foundVersion: number }

type SaveResult =
  | { readonly kind: 'setup_progress_saved'; readonly clientSaveSequence: number; readonly progressRevision: number }
  | { readonly kind: 'stale_setup_progress'; readonly clientSaveSequence: number; readonly currentProgressRevision: number }

type ResetResult =
  | { readonly kind: 'setup_progress_reset'; readonly quarantinedRawSha256: string; readonly progressRevision: 0 }
  | { readonly kind: 'stale_setup_progress_reset'; readonly currentRawSha256: string | null }

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Main-owned, serialized setup-progress persistence with atomic rename + fsync. */
export class LanguageSetupProgressStore {
  private readonly path: string
  private queue: Promise<void> = Promise.resolve()
  private lastSave: { sequence: number; expected: number; bytesSha256: string } | null = null

  constructor(private readonly userDataDirectory: string) {
    this.path = join(userDataDirectory, 'language-setup-progress.json')
  }

  async load(): Promise<LoadResult> {
    let bytes: Buffer
    try {
      bytes = await readFile(this.path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'absent', progressRevision: 0 }
      throw error
    }
    const rawSha256 = sha256(bytes)
    let value: unknown
    try {
      value = JSON.parse(bytes.toString('utf8'))
    } catch {
      return { kind: 'setup_progress_corrupt', reason: 'malformed_json', rawSha256 }
    }
    if (!value || typeof value !== 'object') {
      return { kind: 'setup_progress_corrupt', reason: 'schema_invalid', rawSha256 }
    }
    const storageVersion = (value as { storageVersion?: unknown }).storageVersion
    if (typeof storageVersion === 'number' && Number.isSafeInteger(storageVersion) && storageVersion > 1) {
      return { kind: 'setup_progress_future_version', foundVersion: storageVersion }
    }
    if (storageVersion !== 1) {
      return { kind: 'setup_progress_corrupt', reason: 'invalid_storage_version', rawSha256 }
    }
    if (!isLanguageSetupProgressV1(value)) {
      const candidate = value as { currentStep?: number; draft?: { confirmedThroughStep?: number } }
      const reason =
        typeof candidate.currentStep === 'number' &&
        typeof candidate.draft?.confirmedThroughStep === 'number' &&
        candidate.currentStep !== candidate.draft.confirmedThroughStep + 1
          ? 'step_invariant'
          : 'schema_invalid'
      return { kind: 'setup_progress_corrupt', reason, rawSha256 }
    }
    return { kind: 'progress', progress: value }
  }

  save(command: SaveLanguageSetupProgressCommand): Promise<SaveResult> {
    return this.serialized(async () => {
      const bytes = canonicalLanguageSetupBytes(command.progress)
      const bytesSha256 = sha256(bytes)
      if (
        this.lastSave?.sequence === command.clientSaveSequence &&
        this.lastSave.expected === command.expectedProgressRevision &&
        this.lastSave.bytesSha256 === bytesSha256
      ) {
        return {
          kind: 'setup_progress_saved',
          clientSaveSequence: command.clientSaveSequence,
          progressRevision: command.progress.progressRevision
        }
      }
      const loaded = await this.load()
      const currentRevision = loaded.kind === 'progress' ? loaded.progress.progressRevision : 0
      if (
        loaded.kind !== 'absent' &&
        loaded.kind !== 'progress'
      ) {
        return { kind: 'stale_setup_progress', clientSaveSequence: command.clientSaveSequence, currentProgressRevision: currentRevision }
      }
      if (
        currentRevision !== command.expectedProgressRevision ||
        command.progress.progressRevision !== command.expectedProgressRevision + 1
      ) {
        return { kind: 'stale_setup_progress', clientSaveSequence: command.clientSaveSequence, currentProgressRevision: currentRevision }
      }
      await this.atomicWrite(bytes)
      this.lastSave = {
        sequence: command.clientSaveSequence,
        expected: command.expectedProgressRevision,
        bytesSha256
      }
      return {
        kind: 'setup_progress_saved',
        clientSaveSequence: command.clientSaveSequence,
        progressRevision: command.progress.progressRevision
      }
    })
  }

  reset(expectedRawSha256: string): Promise<ResetResult> {
    return this.serialized(async () => {
      let bytes: Buffer
      try {
        bytes = await readFile(this.path)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return { kind: 'stale_setup_progress_reset', currentRawSha256: null }
        }
        throw error
      }
      const currentRawSha256 = sha256(bytes)
      if (currentRawSha256 !== expectedRawSha256) {
        return { kind: 'stale_setup_progress_reset', currentRawSha256 }
      }
      const quarantine = join(
        this.userDataDirectory,
        `language-setup-progress.corrupt.${Date.now()}.${currentRawSha256.slice(0, 12)}.json`
      )
      await rename(this.path, quarantine)
      await this.syncDirectory()
      this.lastSave = null
      return { kind: 'setup_progress_reset', quarantinedRawSha256: currentRawSha256, progressRevision: 0 }
    })
  }

  async flush(throughClientSaveSequence: number, expectedProgressRevision: number): Promise<LanguageSetupProgressResult> {
    await this.queue
    const loaded = await this.load()
    const matches =
      loaded.kind === 'progress' &&
      loaded.progress.progressRevision === expectedProgressRevision &&
      (this.lastSave?.sequence ?? 0) >= throughClientSaveSequence
    return matches
      ? { kind: 'setup_progress_flushed', throughClientSaveSequence, progressRevision: expectedProgressRevision }
      : { kind: 'setup_lifecycle_failed', operation: 'flush', code: 'flush_failed', retryable: true, progressRevision: loaded.kind === 'progress' ? loaded.progress.progressRevision : 0 }
  }

  async clear(): Promise<void> {
    const { unlink } = await import('node:fs/promises')
    try {
      await unlink(this.path)
      await this.syncDirectory()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    this.lastSave = null
  }

  private async atomicWrite(bytes: Uint8Array): Promise<void> {
    await access(this.userDataDirectory, constants.W_OK)
    const temporary = join(
      this.userDataDirectory,
      `.language-setup-progress.${process.pid}.${Date.now()}.tmp`
    )
    const file = await open(temporary, 'wx', 0o600)
    try {
      await file.writeFile(bytes)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(temporary, this.path)
    await this.syncDirectory()
  }

  private async syncDirectory(): Promise<void> {
    const directory = await open(this.userDataDirectory, 'r')
    try {
      await directory.sync()
    } finally {
      await directory.close()
    }
  }

  private serialized<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation)
    this.queue = result.then(() => undefined, () => undefined)
    return result
  }
}
