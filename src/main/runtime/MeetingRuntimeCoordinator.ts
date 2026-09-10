import type { EpochRegistry, EpochToken } from '../kernel/epoch'
import { UtteranceScope } from './UtteranceScope'
import type { MeetingFinalizationIssue, MeetingFinalizationOutcome } from '@shared/types'

export type MeetingState =
  | 'Starting'
  | 'Active'
  | 'Sealing'
  | 'Draining'
  | 'Finalizing'
  | 'Invalidating'
  | 'Releasing'
  | 'Stopped'
  | 'Failed'
export type FinalArtifactOutcome = MeetingFinalizationOutcome
export interface MeetingRuntimeDeps {
  /** Stop/reset 全体の絶対上限。phase ごとの相対timeoutを足し合わせない。 */
  stopTotalDeadlineMs?: number
  abortNonessential?(): void | Promise<void>
  quiesceSources?(): void | Promise<void>
  drainData?(): void | Promise<void>
  finalizeRecording?(): void | Promise<void>
  finalizeArtifacts?(): FinalArtifactOutcome | Promise<FinalArtifactOutcome>
  releaseResources?(): void | Promise<void>
}
export type MeetingStopResult = Readonly<{
  state: 'Stopped' | 'Failed'
  disposition: 'stopped' | 'failed'
  artifact: FinalArtifactOutcome
}>

type StopStage = Extract<MeetingFinalizationIssue['stage'],
  'abort' | 'quiesce' | 'drain' | 'recording' | 'artifact' | 'release'>
const CLEANUP_STAGES: ReadonlySet<StopStage> = new Set(['abort', 'quiesce', 'drain', 'release'])
interface StopEffect {
  readonly promise: Promise<unknown>
  settled: boolean
}

interface MeetingGeneration {
  readonly token: EpochToken
  readonly deps: MeetingRuntimeDeps
  lifecycle: MeetingState
  stopPromise: Promise<MeetingStopResult> | null
  stopEffects: Map<StopStage, StopEffect> | null
  readonly nextUtteranceEpoch: Map<string, number>
  readonly utterances: Set<UtteranceScope>
}

export interface MeetingStartContext {
  activate(deps: MeetingRuntimeDeps): EpochToken
  canCommit(): boolean
  stop(reason: 'user' | 'reset' | 'quit' | 'logout'): Promise<MeetingStopResult | null>
}

/**
 * Process-wide meeting lifecycle owner.
 *
 * Start/stop/reset share one FIFO. The stable meeting resource id makes every
 * accepted meeting/reset a monotonic epoch instead of creating unrelated e1
 * tokens from random ids. Utterance invalidation remains synchronous at the
 * stop/reset request boundary; cleanup then runs inside the FIFO.
 */
export class MeetingRuntimeCoordinator {
  private active: MeetingGeneration | null = null
  private lastLifecycle: MeetingState = 'Stopped'
  private lastRequest: {
    kind: 'start' | 'stop' | 'reset'
    promise: Promise<unknown>
    afterStop?: () => Promise<void>
  } | null = null
  private requestEpoch = 0

  constructor(
    private readonly epochs: EpochRegistry,
    private readonly resourceId = 'desktop-meeting'
  ) {}

  state(): MeetingState {
    return this.active?.lifecycle ?? this.lastLifecycle
  }

  currentToken(): EpochToken | null {
    return this.active?.token ?? null
  }

  /** Input/resource cleanup still owns this generation, even after a failed Stop receipt. */
  hasPendingCleanup(): boolean {
    return this.active?.lifecycle === 'Sealing' || this.active?.stopEffects != null
  }

  start<T>(operation: (context: MeetingStartContext) => Promise<T>): Promise<T> {
    if (this.lastRequest?.kind === 'start') return this.lastRequest.promise as Promise<T>
    const requestEpoch = this.requestEpoch
    return this.enqueue('start', async () => {
      if (this.hasPendingCleanup()) throw new Error('meeting-cleanup-pending')
      return operation({
        activate: (deps) => {
          if (requestEpoch !== this.requestEpoch) throw new Error('meeting-start-superseded')
          return this.activate(deps).token
        },
        canCommit: () => requestEpoch === this.requestEpoch,
        stop: (reason) => this.stopCurrent(reason)
      })
    })
  }

  admitUtterance(id: string) {
    const generation = this.active
    if (!generation || generation.lifecycle !== 'Active' || !this.epochs.canAdmit(generation.token)) {
      return { ok: false as const, reason: 'sealed' as const }
    }
    const utteranceKey = {
      kind: 'utterance' as const,
      resourceId: `${generation.token.key.resourceId}:${id}`
    }
    const expected = generation.nextUtteranceEpoch.get(id) ?? this.epochs.currentEpoch(utteranceKey)
    let scope: UtteranceScope
    const opened = UtteranceScope.create(
      this.epochs,
      generation.token,
      id,
      expected,
      () => generation.utterances.delete(scope)
    )
    if (!opened.ok) return opened
    scope = opened.scope
    generation.nextUtteranceEpoch.set(id, scope.token.epoch)
    generation.utterances.add(scope)
    return opened
  }

  /** cancel/stop/reset calls this before awaiting any cleanup. */
  invalidateUtterances(): void {
    const generation = this.active
    if (!generation) return
    for (const scope of [...generation.utterances]) scope.cancel()
    generation.utterances.clear()
  }

  stop(
    reason: 'user' | 'reset' | 'quit' | 'logout',
    afterStop?: () => Promise<void>
  ): Promise<MeetingStopResult | null> {
    if (this.lastRequest?.kind === 'stop' && this.lastRequest.afterStop === afterStop) {
      return this.lastRequest.promise as Promise<MeetingStopResult | null>
    }
    this.requestEpoch += 1
    if (this.active) {
      this.active.lifecycle = 'Sealing'
      this.epochs.seal(this.active.token)
    }
    this.invalidateUtterances()
    return this.enqueue('stop', async () => {
      const result = await this.stopCurrent(reason)
      await afterStop?.()
      return result
    }, afterStop)
  }

  reset(effect: (canCommit: () => boolean) => Promise<void>): Promise<void> {
    if (this.lastRequest?.kind === 'reset') return this.lastRequest.promise as Promise<void>
    this.requestEpoch += 1
    const requestEpoch = this.requestEpoch
    if (this.active && !this.hasPendingCleanup()) {
      this.active.lifecycle = 'Invalidating'
      this.epochs.seal(this.active.token)
    }
    this.invalidateUtterances()
    return this.enqueue('reset', () => this.runReset(effect, requestEpoch))
  }

  private enqueue<T>(
    kind: 'start' | 'stop' | 'reset',
    operation: () => Promise<T>,
    afterStop?: () => Promise<void>
  ): Promise<T> {
    // Only consecutive requests may share work. An intervening command gives
    // even the same kind of request a new place in the FIFO.
    const run = (this.lastRequest?.promise ?? Promise.resolve()).then(operation, operation)
    const request = { kind, promise: run, afterStop }
    this.lastRequest = request
    const settled = () => {
      if (this.lastRequest === request) this.lastRequest = null
    }
    void run.then(settled, settled)
    return run
  }

  private activate(deps: MeetingRuntimeDeps): MeetingGeneration {
    if (this.hasPendingCleanup()) throw new Error('meeting-cleanup-pending')
    if (this.active && this.epochs.canAdmit(this.active.token)) {
      throw new Error('meeting-runtime-already-active')
    }
    const key = { kind: 'meeting' as const, resourceId: this.resourceId }
    const opened = this.epochs.openExpected(key, this.epochs.currentEpoch(key))
    if (!opened.ok) throw new Error('meeting-runtime-admission-failed')
    const generation: MeetingGeneration = {
      token: opened.token,
      deps,
      lifecycle: 'Active',
      stopPromise: null,
      stopEffects: null,
      nextUtteranceEpoch: new Map(),
      utterances: new Set()
    }
    this.active = generation
    this.lastLifecycle = 'Active'
    return generation
  }

  private stopCurrent(
    reason: 'user' | 'reset' | 'quit' | 'logout'
  ): Promise<MeetingStopResult | null> {
    const generation = this.active
    if (!generation) return Promise.resolve(null)
    if (generation.stopPromise) return generation.stopPromise
    const promise = generation.stopPromise = this.runStop(generation, reason)
    const settled = () => {
      if (generation.stopPromise === promise) generation.stopPromise = null
    }
    void promise.then(settled, settled)
    return promise
  }

  private async runStop(
    generation: MeetingGeneration,
    _reason: 'user' | 'reset' | 'quit' | 'logout'
  ): Promise<MeetingStopResult> {
    const deadline = Date.now() + (generation.deps.stopTotalDeadlineMs ?? 25_000)
    generation.lifecycle = 'Sealing'
    this.epochs.seal(generation.token)
    for (const scope of [...generation.utterances]) scope.cancel()
    generation.utterances.clear()
    const effects = generation.stopEffects ??= new Map<StopStage, StopEffect>()
    // Re-read the owner's outcome after a retried drain; never overlap a pending finalizer.
    if (effects.get('artifact')?.settled) effects.delete('artifact')
    const failures: MeetingFinalizationIssue[] = []
    const attempt = this.attemptUntil(deadline, failures, effects)
    await attempt('abort', generation.deps.abortNonessential)
    await attempt('quiesce', generation.deps.quiesceSources)
    generation.lifecycle = 'Draining'
    await attempt('drain', generation.deps.drainData)
    await attempt('recording', generation.deps.finalizeRecording)
    generation.lifecycle = 'Finalizing'
    let artifact = await attempt('artifact', generation.deps.finalizeArtifacts) ?? {
      kind: 'complete',
      issues: []
    } as FinalArtifactOutcome
    generation.lifecycle = 'Invalidating'
    this.epochs.invalidate(generation.token)
    generation.lifecycle = 'Releasing'
    await attempt('release', generation.deps.releaseResources)
    if (failures.length) artifact = {
      kind: 'failed',
      issues: [...artifact.issues, ...failures]
    }
    const failed = artifact.kind === 'failed'
    generation.lifecycle = failed ? 'Failed' : 'Stopped'
    this.lastLifecycle = generation.lifecycle
    if (this.active === generation && !failures.some(issue => CLEANUP_STAGES.has(issue.stage as StopStage))) {
      this.active = null
    }
    return {
      state: failed ? 'Failed' : 'Stopped',
      disposition: failed ? 'failed' : 'stopped',
      artifact
    }
  }

  private async runReset(
    effect: (canCommit: () => boolean) => Promise<void>,
    requestEpoch: number
  ): Promise<void> {
    if (this.hasPendingCleanup()) throw new Error('meeting-cleanup-pending')
    const previous = this.active
    if (!previous) {
      const failures: MeetingFinalizationIssue[] = []
      const attempt = this.attemptUntil(Date.now() + 25_000, failures)
      await attempt('artifact', () => effect(() => requestEpoch === this.requestEpoch))
      if (failures.length) {
        this.lastLifecycle = 'Failed'
        throw new Error(`meeting-reset-failed:${failures.map((issue) => issue.reason).join(',')}`)
      }
      return
    }

    // Linearization point: the old meeting/utterances are invalid before cleanup begins.
    previous.lifecycle = 'Invalidating'
    this.epochs.seal(previous.token)
    for (const scope of [...previous.utterances]) scope.cancel()
    previous.utterances.clear()
    this.epochs.invalidate(previous.token)

    const key = previous.token.key
    const opened = this.epochs.openExpected(key, previous.token.epoch)
    if (!opened.ok) {
      this.active = null
      this.lastLifecycle = 'Failed'
      throw new Error('meeting-reset-epoch-admission-failed')
    }
    const next: MeetingGeneration = {
      token: opened.token,
      deps: previous.deps,
      lifecycle: 'Starting',
      stopPromise: null,
      stopEffects: null,
      nextUtteranceEpoch: new Map(),
      utterances: new Set()
    }
    this.active = next
    const failures: MeetingFinalizationIssue[] = []
    const deadline = Date.now() + (previous.deps.stopTotalDeadlineMs ?? 25_000)
    const attempt = this.attemptUntil(deadline, failures)
    await attempt('abort', previous.deps.abortNonessential)
    await attempt('artifact', () => effect(
      () => requestEpoch === this.requestEpoch && this.active === next &&
        next.lifecycle === 'Starting' && this.epochs.canCommit(next.token)
    ))
    if (failures.length) {
      this.epochs.invalidate(next.token)
      next.lifecycle = 'Failed'
      this.lastLifecycle = 'Failed'
      if (this.active === next) this.active = null
      throw new Error(`meeting-reset-failed:${failures.map((issue) => issue.reason).join(',')}`)
    }
    next.lifecycle = 'Active'
    this.lastLifecycle = 'Active'
  }

  private attemptUntil(
    deadline: number,
    failures: MeetingFinalizationIssue[],
    effects?: Map<StopStage, StopEffect>
  ) {
    return async <T>(
      name: StopStage,
      fn: (() => T | Promise<T>) | undefined
    ): Promise<T | undefined> => {
      if (!fn) return undefined
      const remaining = Math.max(0, deadline - Date.now())
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        let effect = effects?.get(name)
        if (!effect) {
          effect = { promise: Promise.resolve().then(fn), settled: false }
          effects?.set(name, effect)
          const owned = effect
          void owned.promise.then(
            () => { owned.settled = true },
            () => {
              owned.settled = true
              if (CLEANUP_STAGES.has(name) && effects?.get(name) === owned) effects.delete(name)
            }
          )
        }
        return await Promise.race([
          effect.promise as Promise<T>,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('total-deadline-exceeded')), remaining)
          })
        ])
      } catch (error) {
        failures.push({
          stage: name,
          kind: 'error',
          reason: error instanceof Error ? error.message : 'failed'
        })
        return undefined
      } finally {
        if (timer) clearTimeout(timer)
      }
    }
  }
}
