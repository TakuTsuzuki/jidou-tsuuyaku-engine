import type {
  FlushLanguageSetupProgressCommand,
  LanguageProfileDraft,
  LanguageSetupProgressResult,
  LanguageSetupProgressV1,
  SaveLanguageSetupProgressCommand
} from '@shared/languageProfile'

export interface LanguageSetupLifecycleApi {
  save(command: SaveLanguageSetupProgressCommand): Promise<LanguageSetupProgressResult>
  flush(command: FlushLanguageSetupProgressCommand): Promise<LanguageSetupProgressResult>
}

type PendingDraft = { readonly draft: LanguageProfileDraft; readonly currentStep: 1 | 2 | 3 }

/** Renderer-owned single-flight/coalescing queue. Main remains the file owner. */
export class LanguageSetupDraftCoordinator {
  private pending: PendingDraft | null = null
  private latest: PendingDraft | null = null
  private saving = false
  private failed = false
  private failedCommand: SaveLanguageSetupProgressCommand | null = null
  private clientSaveSequence = 0
  private progressRevision = 0
  private idleWaiters: Array<() => void> = []

  constructor(
    private readonly api: LanguageSetupLifecycleApi,
    private readonly onFailure: (operation: 'save' | 'flush') => void = () => {},
    initialProgressRevision = 0
  ) {
    this.progressRevision = initialProgressRevision
  }

  queue(draft: LanguageProfileDraft, currentStep: 1 | 2 | 3): void {
    const pending = {
      currentStep,
      draft: { ...draft, confirmedThroughStep: (currentStep - 1) as 0 | 1 | 2 }
    }
    this.latest = pending
    this.pending = pending
    this.failed = false
    void this.pump()
  }

  async requestClose(): Promise<boolean> {
    await this.waitUntilIdle()
    if (this.failed || this.clientSaveSequence === 0) return false
    const result = await this.api.flush({
      kind: 'flush_setup_progress',
      throughClientSaveSequence: this.clientSaveSequence,
      expectedProgressRevision: this.progressRevision
    })
    const flushed =
      result.kind === 'setup_progress_flushed' &&
      result.throughClientSaveSequence === this.clientSaveSequence &&
      result.progressRevision === this.progressRevision
    if (!flushed) this.onFailure('flush')
    return flushed
  }

  /**
   * Cmd+Q path: retry the exact ambiguous save/flush until the shared quit
   * deadline. Failure never masquerades as a successful checkpoint; the app
   * may still quit at the deadline and resumes from the last durable ACK.
   */
  async requestQuit({
    deadlineMs,
    retryDelayMs = 100
  }: {
    readonly deadlineMs: number
    readonly retryDelayMs?: number
  }): Promise<boolean> {
    const deadline = Date.now() + Math.max(0, deadlineMs)
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now()
      const result = await this.withDeadline(this.retryAndFlushOnce(), remaining)
      if (result === true) return true
      if (result === 'deadline') return false
      const delay = Math.min(retryDelayMs, Math.max(0, deadline - Date.now()))
      if (delay > 0) await new Promise<void>((resolve) => setTimeout(resolve, delay))
    }
    return false
  }

  private async pump(): Promise<void> {
    if (this.saving) return
    this.saving = true
    try {
      while (this.pending) {
        const next = this.pending
        this.pending = null
        const clientSaveSequence = this.clientSaveSequence + 1
        const progressRevision = this.progressRevision + 1
        const progress: LanguageSetupProgressV1 = {
          storageVersion: 1,
          kind: 'incomplete',
          progressRevision,
          catalogRevision: next.draft.catalogRevision,
          catalogManifestSha256: next.draft.catalogManifestSha256,
          currentStep: next.currentStep,
          draft: next.draft
        }
        const command: SaveLanguageSetupProgressCommand = {
          kind: 'save_setup_progress',
          clientSaveSequence,
          expectedProgressRevision: this.progressRevision,
          progress
        }
        // Set before invoking: an exception may mean the atomic write committed
        // but its response was lost, so Cmd+Q must replay these exact bytes.
        this.failedCommand = command
        const result = await this.api.save(command)
        if (
          result.kind !== 'setup_progress_saved' ||
          result.clientSaveSequence !== clientSaveSequence ||
          result.progressRevision !== progressRevision
        ) {
          this.failed = true
          this.onFailure('save')
          return
        }
        this.failedCommand = null
        this.clientSaveSequence = clientSaveSequence
        this.progressRevision = progressRevision
      }
    } catch {
      this.failed = true
      // The write may have committed before the response was lost. Retain the
      // exact command for the idempotent replay required by the lifecycle.
      if (!this.failedCommand && this.latest) {
        const progressRevision = this.progressRevision + 1
        this.failedCommand = {
          kind: 'save_setup_progress',
          clientSaveSequence: this.clientSaveSequence + 1,
          expectedProgressRevision: this.progressRevision,
          progress: {
            storageVersion: 1,
            kind: 'incomplete',
            progressRevision,
            catalogRevision: this.latest.draft.catalogRevision,
            catalogManifestSha256: this.latest.draft.catalogManifestSha256,
            currentStep: this.latest.currentStep,
            draft: this.latest.draft
          }
        }
      }
      this.onFailure('save')
    } finally {
      this.saving = false
      const waiters = this.idleWaiters.splice(0)
      for (const resolve of waiters) resolve()
    }
  }

  private waitUntilIdle(): Promise<void> {
    if (!this.saving && !this.pending) return Promise.resolve()
    return new Promise((resolve) => this.idleWaiters.push(resolve))
  }

  private async retryAndFlushOnce(): Promise<boolean> {
    await this.waitUntilIdle()
    if (this.failedCommand) {
      const command = this.failedCommand
      try {
        const result = await this.api.save(command)
        if (
          result.kind !== 'setup_progress_saved' ||
          result.clientSaveSequence !== command.clientSaveSequence ||
          result.progressRevision !== command.progress.progressRevision
        ) {
          return false
        }
        this.clientSaveSequence = command.clientSaveSequence
        this.progressRevision = command.progress.progressRevision
        this.failedCommand = null
        this.failed = false
        if (this.pending) {
          void this.pump()
          await this.waitUntilIdle()
          if (this.failed) return false
        }
      } catch {
        return false
      }
    }
    if (this.failed || this.clientSaveSequence === 0) return false
    try {
      const command: FlushLanguageSetupProgressCommand = {
        kind: 'flush_setup_progress',
        throughClientSaveSequence: this.clientSaveSequence,
        expectedProgressRevision: this.progressRevision
      }
      const result = await this.api.flush(command)
      return (
        result.kind === 'setup_progress_flushed' &&
        result.throughClientSaveSequence === command.throughClientSaveSequence &&
        result.progressRevision === command.expectedProgressRevision
      )
    } catch {
      return false
    }
  }

  private async withDeadline(
    operation: Promise<boolean>,
    remainingMs: number
  ): Promise<boolean | 'deadline'> {
    if (remainingMs <= 0) return 'deadline'
    return Promise.race([
      operation,
      new Promise<'deadline'>((resolve) => setTimeout(() => resolve('deadline'), remainingMs))
    ])
  }
}
