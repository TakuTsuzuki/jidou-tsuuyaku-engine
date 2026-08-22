import type { LanguageProfileState } from '../../shared/languageProfile'

export type LanguageHydrateEmission =
  | { readonly kind: 'loading'; readonly hydrateGeneration: number }
  | (LanguageProfileState & { readonly hydrateGeneration: number })
export type LanguageHydrateLoader = (signal: AbortSignal) => Promise<LanguageProfileState>
export type LanguageHydrateRetryResult =
  | { readonly kind: 'hydrate_retry_started'; readonly hydrateGeneration: number }
  | { readonly kind: 'stale_hydrate_generation'; readonly currentHydrateGeneration: number }

/**
 * Generation-scoped hydration gate. A timed-out/aborted generation can never
 * publish a late ready result or mutate persistence through this coordinator.
 */
export class LanguageHydrator {
  private generation = 0
  private currentAbort: AbortController | null = null
  private failedGeneration: number | null = null

  constructor(
    private readonly publish: (state: LanguageHydrateEmission) => void,
    private readonly deadlineMs = 10_000
  ) {}

  start(loader: LanguageHydrateLoader): number {
    this.currentAbort?.abort()
    const hydrateGeneration = ++this.generation
    const abort = new AbortController()
    this.currentAbort = abort
    this.failedGeneration = null
    this.publish({ kind: 'loading', hydrateGeneration })

    let timeoutTimer: ReturnType<typeof setTimeout> | null = null
    const clearDeadline = (): void => {
      if (timeoutTimer) clearTimeout(timeoutTimer)
      timeoutTimer = null
    }
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutTimer = setTimeout(() => {
        abort.abort()
        reject(new Error('hydrate_timeout'))
      }, this.deadlineMs)
      abort.signal.addEventListener('abort', clearDeadline, { once: true })
    })

    void Promise.race([loader(abort.signal), timeout]).then(
      (state) => {
        clearDeadline()
        if (hydrateGeneration !== this.generation || abort.signal.aborted) return
        this.currentAbort = null
        this.publish({ ...state, hydrateGeneration })
      },
      () => {
        clearDeadline()
        if (hydrateGeneration !== this.generation) return
        this.currentAbort = null
        this.failedGeneration = hydrateGeneration
        this.publish({ kind: 'read_error', retryable: true, hydrateGeneration })
      }
    )
    return hydrateGeneration
  }

  retry(failedHydrateGeneration: number, loader: LanguageHydrateLoader): number | null {
    if (
      this.failedGeneration === null ||
      failedHydrateGeneration !== this.failedGeneration ||
      failedHydrateGeneration !== this.generation
    ) {
      return null
    }
    return this.start(loader)
  }

  /** Closed lifecycle result used by IPC. A rejected retry performs no I/O. */
  retryLifecycle(
    failedHydrateGeneration: number,
    loader: LanguageHydrateLoader
  ): LanguageHydrateRetryResult {
    const next = this.retry(failedHydrateGeneration, loader)
    return next === null
      ? { kind: 'stale_hydrate_generation', currentHydrateGeneration: this.generation }
      : { kind: 'hydrate_retry_started', hydrateGeneration: next }
  }

  dispose(): void {
    this.generation += 1
    this.currentAbort?.abort()
    this.currentAbort = null
    this.failedGeneration = null
  }
}
