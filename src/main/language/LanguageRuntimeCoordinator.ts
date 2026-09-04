import type {
  CloudAttemptEpoch,
  EpochPair,
  LanguageMode,
  LanguagePair,
  RunnableCapabilitySelection,
  TerminalCloudReason
} from '@shared/languageProfile'
import type { CoreLanguageId } from '@shared/coreLanguages'
import {
  buildLanguagePairChangedMeta,
  type LanguagePairChangedV2
} from '@shared/languageHistory'
import type {
  ControlledLiveResumeToken,
  SpeakLanguageSwitchBoundary
} from '../speak/languageSwitch'
import { LanguageController } from './LanguageController'

export interface PreparedLocalCapability {
  /** 準備済みprovider/sessionをactive pointerへ公開する。 */
  publish(): Promise<void>
  /** superseded/失敗の未公開resourceを閉じる。 */
  close(): Promise<void>
}

export interface SavedLanguagePair {
  readonly myLanguage: CoreLanguageId
  readonly meetingLanguage: CoreLanguageId | null
}

export interface LanguageRuntimeDependencies {
  select(pair: LanguagePair, mode: LanguageMode): RunnableCapabilitySelection
  prepareLocal(selection: EpochPair): Promise<PreparedLocalCapability>
  boundary: SpeakLanguageSwitchBoundary
  /**
   * logical current attemptは呼出しの同期prefixで公開し、返却Promiseの遅延完了が
   * 後着attemptを変更してはならない（relay coordinatorのLWW契約）。
   */
  setCloudAttempt(attempt: CloudAttemptEpoch | null): Promise<boolean>
  log(change: LanguagePairChangedV2): void
  publish(): void
  readonly listen?: {
    isRunning(): boolean
    applyPair(pair: SavedLanguagePair): Promise<void>
  }
}

interface RuntimeTransition {
  readonly generation: number
  readonly from: EpochPair | null
  readonly to: EpochPair
  resumeToken: ControlledLiveResumeToken | null
}

/**
 * Header runtime commandの唯一owner。selection全体を新epochとして予約し、
 * safe boundary→local prepare/publish→cloud authorizationの順を崩さない。
 */
export class LanguageRuntimeCoordinator {
  private readonly transitions = new Map<number, RuntimeTransition>()

  constructor(
    private readonly controller: LanguageController,
    private readonly deps: LanguageRuntimeDependencies
  ) {}

  async change(command: {
    readonly expectedSnapshotRevision: number
    readonly pair: LanguagePair
    readonly mode: LanguageMode
  }): Promise<void> {
    if (command.expectedSnapshotRevision !== this.controller.snapshot.snapshotRevision) {
      throw new Error('stale_snapshot')
    }
    // exact capability検証をside effect/新epoch予約より先に完了する。
    const selection = this.deps.select(command.pair, command.mode)
    await this.changeSelection({
      expectedSnapshotRevision: command.expectedSnapshotRevision,
      selection
    })
  }

  /**
   * A trusted main-process policy owner may already have selected an exact
   * path (for example an explicit Commercial Boost while the effective mode
   * is still local). Preserve that authorized selection instead of deriving
   * it again from the stale effective provider state.
   */
  async changeSelection(command: {
    readonly expectedSnapshotRevision: number
    readonly selection: RunnableCapabilitySelection
  }): Promise<void> {
    if (command.expectedSnapshotRevision !== this.controller.snapshot.snapshotRevision) {
      throw new Error('stale_snapshot')
    }
    const selection = command.selection
    const previousPending = this.controller.snapshot.pending
    const from = this.controller.snapshot.committed
    const generation = this.controller.requestSelection(selection)
    await this.applyReservedTransition(generation, previousPending, from)
  }

  /**
   * Explicit Local is a privacy/spend stop command. Invalidate every pending
   * language transition and await relay/session closure before its caller can
   * acknowledge the mode switch.
   */
  async deactivateCloudForLocal(stillAuthorized: () => boolean = () => true): Promise<void> {
    if (!stillAuthorized()) return
    this.deps.boundary.degrade('cloud_terminal')
    this.transitions.clear()
    this.controller.endMeeting()
    await this.deps.setCloudAttempt(null)
    if (!stillAuthorized()) return
    this.deps.publish()
  }

  async changeSavedPair(pair: SavedLanguagePair, expectedPreferencesRevision: number): Promise<void> {
    if (pair.meetingLanguage === null || pair.meetingLanguage === pair.myLanguage) {
      const generation = this.controller.requestListenOnlyPreferencesTransition(expectedPreferencesRevision)
      this.transitions.clear()
      await this.deps.boundary.deactivate()
      if (!this.controller.authorizeSelection(generation)) return
      await this.deps.setCloudAttempt(null)
      if (!this.controller.authorizeSelection(generation)) return
      if (this.deps.listen?.isRunning()) await this.deps.listen.applyPair(pair)
      this.deps.publish()
      return
    }
    const previousPending = this.controller.snapshot.pending
    const from = this.controller.snapshot.committed
    const generation = this.controller.requestRuntimePairTransition({
      myLanguage: pair.myLanguage,
      meetingLanguage: pair.meetingLanguage
    }, expectedPreferencesRevision)
    if (generation === null) {
      // 保存済みpreferences revisionは通訳epoch未確定でも上で消費する。これが単調性の正なので、
      // 遅れて届いた旧callbackがListenのpairを巻き戻せない。通訳レーンを再構築しない
      // Listen-only反映ではepochを予約しない。
      if (!this.controller.snapshot.committed && this.deps.listen?.isRunning()) {
        await this.deps.listen.applyPair(pair)
      }
      return
    }
    await this.applyReservedTransition(generation, previousPending, from)
  }

  private async applyReservedTransition(
    generation: number,
    previousPending: EpochPair | null,
    from: EpochPair | null
  ): Promise<void> {
    const to = this.controller.snapshot.pending
    if (!to) throw new Error('selection_not_reserved')

    if (previousPending && from) {
      this.deps.log(buildLanguagePairChangedMeta({
        activeEpoch: previousPending.activeEpoch,
        stage: 'superseded',
        from,
        to: previousPending,
        reason: 'newer_epoch'
      }))
    }
    if (from) {
      this.deps.log(buildLanguagePairChangedMeta({ activeEpoch: to.activeEpoch, stage: 'requested', from, to }))
    }
    const transition: RuntimeTransition = { generation, from, to, resumeToken: null }
    this.transitions.set(to.activeEpoch, transition)
    this.deps.publish()

    transition.resumeToken = await this.deps.boundary.swap(to.activeEpoch)
    if (to.mode !== 'simultaneous') transition.resumeToken = null
    if (!this.controller.authorizeSelection(generation)) return

    if (to.applications.local.kind === 'required') {
      let prepared: PreparedLocalCapability
      try {
        prepared = await this.deps.prepareLocal(to)
      } catch {
        this.failLocal(transition)
        return
      }
      if (!this.controller.authorizeSelection(generation)) {
        await prepared.close().catch(() => undefined)
        return
      }
      try {
        await prepared.publish()
      } catch {
        await prepared.close().catch(() => undefined)
        this.failLocal(transition)
        return
      }
      if (!this.controller.markLocalApplied(generation)) {
        await prepared.close().catch(() => undefined)
        return
      }
      if (from) {
        this.deps.log(buildLanguagePairChangedMeta({ activeEpoch: to.activeEpoch, stage: 'local_applied', from, to }))
      }
      this.deps.publish()
    }

    const attempt = this.controller.authorizeCloudAttempt(generation)
    if (!this.controller.authorizeSelection(generation)) return
    if (!attempt) {
      await this.deps.setCloudAttempt(null)
      this.deps.publish()
      if (this.controller.snapshot.committed?.activeEpoch === to.activeEpoch) {
        await this.deps.boundary.resume(transition.resumeToken)
      }
      return
    }
    await this.deps.setCloudAttempt(attempt)
    this.deps.publish()
  }

  cloudReady(activeEpoch: number): boolean {
    const transition = this.transitions.get(activeEpoch)
    if (!this.controller.markCloudReady(activeEpoch)) return false
    if (transition?.from) {
      this.deps.log(buildLanguagePairChangedMeta({
        activeEpoch,
        stage: 'cloud_applied',
        from: transition.from,
        to: transition.to
      }))
    }
    this.deps.publish()
    if (transition) void this.deps.boundary.resume(transition.resumeToken)
    return true
  }

  cloudFailed(activeEpoch: number, reason: string | TerminalCloudReason, retryable: boolean): boolean {
    const transition = this.transitions.get(activeEpoch)
    if (!this.controller.markCloudFailure(activeEpoch, reason, retryable)) return false
    this.deps.boundary.degrade(retryable ? 'connection_failed' : 'cloud_terminal')
    if (transition?.from) {
      this.deps.log(buildLanguagePairChangedMeta({
        activeEpoch,
        stage: retryable ? 'degraded' : 'failed',
        from: transition.from,
        to: transition.to,
        reason: retryable ? 'cloud_retrying' : 'cloud_terminal'
      }))
    }
    if (!retryable) void this.deps.setCloudAttempt(null)
    this.deps.publish()
    return true
  }

  resumeIfControlled(activeEpoch: number): Promise<boolean> {
    return this.deps.boundary.resume(this.transitions.get(activeEpoch)?.resumeToken ?? null)
  }

  endMeeting(): void {
    this.deps.boundary.degrade('cloud_terminal')
    this.transitions.clear()
    this.controller.endMeeting()
    void this.deps.setCloudAttempt(null)
    this.deps.publish()
  }

  private failLocal(transition: RuntimeTransition): void {
    if (!this.controller.failLocal(transition.generation)) return
    this.deps.boundary.degrade('cloud_terminal')
    if (transition.from) {
      this.deps.log(buildLanguagePairChangedMeta({
        activeEpoch: transition.to.activeEpoch,
        stage: 'failed',
        from: transition.from,
        to: transition.to,
        reason: 'local_prepare_failed'
      }))
    }
    this.deps.publish()
  }
}
