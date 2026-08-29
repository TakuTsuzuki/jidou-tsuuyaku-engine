import type { EpochRegistry, EpochToken } from '../kernel/epoch'
import { UtteranceScope } from './UtteranceScope'
import type { MeetingFinalizationIssue, MeetingFinalizationOutcome } from '@shared/types'

export type MeetingState = 'Starting' | 'Active' | 'Sealing' | 'Draining' | 'Finalizing' | 'Invalidating' | 'Releasing' | 'Stopped' | 'Failed'
export type FinalArtifactOutcome = MeetingFinalizationOutcome
export interface MeetingRuntimeDeps {
  /** Stop 全体の絶対上限。phase ごとの相対timeoutを足し合わせない。 */
  stopTotalDeadlineMs?: number
  abortNonessential?(): void | Promise<void>
  quiesceSources?(): void | Promise<void>
  drainData?(): void | Promise<void>
  finalizeRecording?(): void | Promise<void>
  finalizeArtifacts?(): FinalArtifactOutcome | Promise<FinalArtifactOutcome>
  releaseResources?(): void | Promise<void>
}
export type MeetingStopResult = Readonly<{ state: 'Stopped' | 'Failed'; disposition: 'stopped' | 'failed'; artifact: FinalArtifactOutcome }>

export class MeetingRuntimeCoordinator {
  private lifecycle: MeetingState = 'Active'
  private stopPromise: Promise<MeetingStopResult> | null = null
  private nextUtteranceEpoch = new Map<string, number>()

  private constructor(private readonly epochs: EpochRegistry, readonly token: EpochToken, private readonly deps: MeetingRuntimeDeps) {}

  static create(epochs: EpochRegistry, meetingId: string, expectedEpoch: number | null, deps: MeetingRuntimeDeps) {
    const opened = epochs.openExpected({ kind: 'meeting', resourceId: meetingId }, expectedEpoch)
    if (!opened.ok) return opened
    return { ok: true as const, coordinator: new MeetingRuntimeCoordinator(epochs, opened.token, deps) }
  }

  state(): MeetingState { return this.lifecycle }

  admitUtterance(id: string) {
    if (this.lifecycle !== 'Active' || !this.epochs.canAdmit(this.token)) return { ok: false as const, reason: 'sealed' as const }
    const expected = this.nextUtteranceEpoch.get(id) ?? null
    const opened = UtteranceScope.create(this.epochs, this.token, id, expected)
    if (opened.ok) this.nextUtteranceEpoch.set(id, opened.scope.token.epoch)
    return opened
  }

  stop(_reason: 'user' | 'reset' | 'quit' | 'logout'): Promise<MeetingStopResult> {
    if (this.stopPromise) return this.stopPromise
    this.stopPromise = this.runStop()
    return this.stopPromise
  }

  private async runStop(): Promise<MeetingStopResult> {
    const deadline = Date.now() + (this.deps.stopTotalDeadlineMs ?? 25_000)
    this.lifecycle = 'Sealing'
    this.epochs.seal(this.token)
    const failures: MeetingFinalizationIssue[] = []
    const attempt = async <T>(
      name: Extract<MeetingFinalizationIssue['stage'], 'abort' | 'quiesce' | 'drain' | 'recording' | 'artifact' | 'release'>,
      fn: (() => T | Promise<T>) | undefined
    ): Promise<T | undefined> => {
      if (!fn) return undefined
      const remaining = Math.max(0, deadline - Date.now())
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          Promise.resolve().then(fn),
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
    await attempt('abort', this.deps.abortNonessential)
    await attempt('quiesce', this.deps.quiesceSources)
    this.lifecycle = 'Draining'
    await attempt('drain', this.deps.drainData)
    await attempt('recording', this.deps.finalizeRecording)
    this.lifecycle = 'Finalizing'
    let artifact = await attempt('artifact', this.deps.finalizeArtifacts) ?? { kind: 'complete', issues: [] } as FinalArtifactOutcome
    this.lifecycle = 'Invalidating'
    this.epochs.invalidate(this.token)
    this.lifecycle = 'Releasing'
    await attempt('release', this.deps.releaseResources)
    if (failures.length) artifact = {
      kind: 'failed',
      issues: [...artifact.issues, ...failures]
    }
    const failed = artifact.kind === 'failed'
    this.lifecycle = failed ? 'Failed' : 'Stopped'
    return { state: failed ? 'Failed' : 'Stopped', disposition: failed ? 'failed' : 'stopped', artifact }
  }
}
