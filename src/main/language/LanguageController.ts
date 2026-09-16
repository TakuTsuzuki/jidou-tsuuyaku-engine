import {
  createApplicationSelection,
  createFreshLanguageDraft,
  validateLanguageProfile,
  type EpochPair,
  type CloudApplicationEpoch,
  type CloudAttemptEpoch,
  type LocalAppliedEpoch,
  type KnownLanguageId,
  type LanguageCatalog,
  type LanguageControllerSnapshot,
  type LanguagePair,
  type LanguageProfileDraft,
  type LanguageProfileState,
  type LanguageProfileV1,
  type LanguageMode,
  type RunnableCapabilitySelection,
  type TerminalCloudReason
} from '../../shared/languageProfile'

export interface LanguageSettingsRepository {
  write(value: PersistedLanguageSettingsV1): Promise<void>
}

export interface PersistedLanguageSettingsV1 {
  readonly languageProfile: LanguageProfileV1
  readonly preferredPair: LanguagePair
  readonly preferredMode: LanguageMode
  readonly snapshotRevision: number
}

export type LanguageHydration =
  | { readonly hydration: 'loading' }
  | ({ readonly hydration: 'needs_setup' } & Extract<LanguageProfileState, { kind: 'needs_setup' }> extends infer T
      ? T extends { kind: 'needs_setup' }
        ? Omit<T, 'kind'>
        : never
      : never)
  | { readonly hydration: 'ready'; readonly profile: LanguageProfileV1 }
  | { readonly hydration: 'error'; readonly issue: Exclude<LanguageProfileState, { kind: 'ready' | 'needs_setup' }> }

function initialSnapshot(): LanguageControllerSnapshot {
  return {
    hydration: 'loading',
    hydrateGeneration: 0,
    preferredPair: null,
    preferredMode: null,
    committed: null,
    pending: null,
    localApplied: null,
    cloudAttempt: null,
    cloudApplied: null,
    pinnedActiveLanguages: [],
    snapshotRevision: 0,
    epochCounter: 0,
    phase: 'stable',
    localApplication: { kind: 'not_required' },
    cloudPath: 'none',
    cloudApplication: { kind: 'not_required' },
    pendingMessage: null
  }
}

function epochFrom(selection: RunnableCapabilitySelection, activeEpoch: number): EpochPair {
  return {
    activeEpoch,
    catalog: selection.catalog,
    pair: selection.pair,
    mode: selection.mode,
    displayPath: selection.displayPath,
    applications: selection.applications
  }
}

function localFact(epoch: EpochPair): LocalAppliedEpoch | null {
  const application = epoch.applications.local
  if (application.kind === 'not_required') return null
  return {
    application: 'local',
    path: 'local',
    activeEpoch: epoch.activeEpoch,
    catalog: epoch.catalog,
    pair: epoch.pair,
    mode: epoch.mode,
    directionalCapabilityIds: application.directionalCapabilityIds
  }
}

function cloudFact(epoch: EpochPair): CloudApplicationEpoch | null {
  const application = epoch.applications.cloud
  if (application.kind === 'not_required') return null
  return {
    application: 'cloud',
    path: application.path,
    activeEpoch: epoch.activeEpoch,
    catalog: epoch.catalog,
    pair: epoch.pair,
    mode: epoch.mode,
    directionalCapabilityIds: application.directionalCapabilityIds
  }
}

export class LanguageController {
  private state: LanguageControllerSnapshot = initialSnapshot()
  private requestGeneration = 0
  private acceptedPreferencesRevision = 0
  /** same/nullで通訳を停めた後、次のdistinct pairへmode/pathを復元する根拠。 */
  private suspendedRuntimeBasis: EpochPair | null = null

  constructor(
    private readonly repository: LanguageSettingsRepository,
    private readonly catalog: LanguageCatalog
  ) {}

  get snapshot(): LanguageControllerSnapshot {
    return this.state
  }

  freshDraft(locale: string): LanguageProfileDraft {
    return createFreshLanguageDraft(locale, this.catalog)
  }

  canStart(): boolean {
    return this.state.hydration === 'ready'
  }

  beginHydration(hydrateGeneration: number): void {
    if (!Number.isSafeInteger(hydrateGeneration) || hydrateGeneration <= this.state.hydrateGeneration) return
    this.state = {
      ...this.state,
      hydration: 'loading',
      hydrateGeneration,
      profile: undefined,
      reason: undefined,
      draft: undefined,
      setupProgressRevision: undefined,
      issue: undefined
    }
  }

  finishHydration(result: LanguageProfileState, hydrateGeneration = this.state.hydrateGeneration): void {
    if (hydrateGeneration !== this.state.hydrateGeneration) return
    if (result.kind === 'ready') {
      this.state = {
        ...this.state,
        hydration: 'ready',
        profile: result.profile,
        preferredPair: {
          myLanguage: result.profile.primaryLanguage,
          meetingLanguage: result.profile.defaultMeetingLanguage
        },
        preferredMode: result.profile.preferredMode
      }
      return
    }
    if (result.kind === 'needs_setup') {
      this.state = {
        ...this.state,
        hydration: 'needs_setup',
        reason: result.reason,
        draft: result.draft,
        setupProgressRevision: result.setupProgressRevision ?? 0
      }
      return
    }
    this.state = { ...this.state, hydration: 'error', issue: result }
  }

  failHydration(issue: unknown, hydrateGeneration = this.state.hydrateGeneration): void {
    if (hydrateGeneration !== this.state.hydrateGeneration) return
    this.state = { ...this.state, hydration: 'error', issue }
  }

  async completeSetup(profile: LanguageProfileV1, expectedSnapshotRevision: number): Promise<void> {
    await this.persistProfile(profile, expectedSnapshotRevision)
  }

  async saveProfile(profile: LanguageProfileV1, expectedSnapshotRevision: number): Promise<void> {
    await this.persistProfile(profile, expectedSnapshotRevision)
  }

  private async persistProfile(profile: LanguageProfileV1, expectedSnapshotRevision: number): Promise<void> {
    if (expectedSnapshotRevision !== this.state.snapshotRevision) throw new Error('stale_snapshot')
    const validation = validateLanguageProfile(profile, this.catalog)
    if (!validation.ok) throw new Error(validation.reason)
    const snapshotRevision = this.state.snapshotRevision + 1
    const preferredPair = {
      myLanguage: profile.primaryLanguage,
      meetingLanguage: profile.defaultMeetingLanguage
    }
    const persisted: PersistedLanguageSettingsV1 = {
      languageProfile: profile,
      preferredPair,
      preferredMode: profile.preferredMode,
      snapshotRevision
    }
    await this.repository.write(persisted)
    this.state = {
      ...this.state,
      hydration: 'ready',
      profile,
      preferredPair,
      preferredMode: profile.preferredMode,
      snapshotRevision,
      pinnedActiveLanguages: this.derivePins(profile)
    }
  }

  setCommittedForPhaseBoundary(selection: RunnableCapabilitySelection, activeEpoch: number): void {
    const committed = epochFrom(selection, activeEpoch)
    this.suspendedRuntimeBasis = null
    const localApplied = localFact(committed)
    const cloudApplied = cloudFact(committed)
    this.state = {
      ...this.state,
      committed,
      pending: null,
      localApplied,
      cloudAttempt: cloudApplied,
      cloudApplied,
      epochCounter: Math.max(this.state.epochCounter, activeEpoch),
      phase: 'stable',
      localApplication: localApplied ? { kind: 'applied' } : { kind: 'not_required' },
      cloudPath: cloudApplied?.path ?? 'none',
      cloudApplication: cloudApplied ? { kind: 'applied' } : { kind: 'not_required' },
      pendingMessage: null,
      pinnedActiveLanguages: this.state.profile ? this.derivePins(this.state.profile, committed) : []
    }
  }

  requestSelection(selection: RunnableCapabilitySelection): number {
    this.suspendedRuntimeBasis = null
    const activeEpoch = this.state.epochCounter + 1
    this.requestGeneration += 1
    const pending = epochFrom(selection, activeEpoch)
    this.state = {
      ...this.state,
      pending,
      epochCounter: activeEpoch,
      phase: this.state.committed ? 'switching' : 'starting',
      localApplication: pending.applications.local.kind === 'required' ? { kind: 'pending' } : { kind: 'not_required' },
      cloudPath: pending.applications.cloud.kind === 'required' ? pending.applications.cloud.path : 'none',
      cloudApplication: pending.applications.cloud.kind === 'required' ? { kind: 'pending' } : { kind: 'not_required' },
      pendingMessage: this.state.committed ? '言語と機能を切り替えています。' : '会議を開始しています。',
      pinnedActiveLanguages: this.state.profile
        ? this.derivePins(this.state.profile, this.state.committed, pending)
        : []
    }
    return this.requestGeneration
  }

  /** LF-16: durable preferences成功後のmainからだけ呼ぶruntime pair予約。 */
  requestRuntimePairTransition(
    pair: LanguagePair,
    expectedPreferencesRevision: number
  ): number | null {
    this.acceptPreferencesRevision(expectedPreferencesRevision)
    const committed = this.state.committed
    const current = committed ?? this.state.pending ?? this.suspendedRuntimeBasis
    if (!current) {
      // Listen-only反映にepochは作らないが、先行するnull/same pairの
      // async cleanupを必ず無効化するためgenerationは進める。
      this.requestGeneration += 1
      return null
    }
    if (
      committed &&
      !this.state.pending &&
      committed.pair.myLanguage === pair.myLanguage &&
      committed.pair.meetingLanguage === pair.meetingLanguage
    ) {
      this.requestGeneration += 1
      return null
    }

    const selection = createApplicationSelection(
      pair,
      current.mode,
      current.displayPath,
      {
        local: current.applications.local.kind === 'required',
        cloud: current.applications.cloud.kind === 'required'
          ? current.applications.cloud.path
          : false
      },
      this.catalog
    )
    const rebuildingSuspendedRuntime = committed === null && this.suspendedRuntimeBasis !== null
    const generation = this.requestSelection(selection)
    // publish/readyまでは復帰の根拠を残す。prepare/cloud failureで消すと
    // 次のdistinct revisionもListen-onlyに固着する。
    if (rebuildingSuspendedRuntime) this.suspendedRuntimeBasis = current
    return generation
  }

  /**
   * 翻訳方向が無いpair(null/same-language)もpreferences revisionを消費し、
   * 遅延中の旧翻訳epochを無効化する。Listen/STTへの反映はcoordinatorが行う。
   */
  requestListenOnlyPreferencesTransition(expectedPreferencesRevision: number): number {
    this.acceptPreferencesRevision(expectedPreferencesRevision)
    this.requestGeneration += 1
    this.suspendedRuntimeBasis = this.state.pending ?? this.state.committed ?? this.suspendedRuntimeBasis
    this.state = {
      ...this.state,
      committed: null,
      pending: null,
      localApplied: null,
      cloudAttempt: null,
      cloudApplied: null,
      phase: 'stable',
      localApplication: { kind: 'not_required' },
      cloudPath: 'none',
      cloudApplication: { kind: 'not_required' },
      pendingMessage: null,
      pinnedActiveLanguages: []
    }
    return this.requestGeneration
  }

  private acceptPreferencesRevision(expectedPreferencesRevision: number): void {
    if (
      !Number.isSafeInteger(expectedPreferencesRevision) ||
      expectedPreferencesRevision <= this.acceptedPreferencesRevision
    ) {
      throw new Error('stale_preferences_revision')
    }
    this.acceptedPreferencesRevision = expectedPreferencesRevision
  }

  authorizeSelection(requestGeneration: number): boolean {
    return requestGeneration === this.requestGeneration
  }

  markLocalApplied(requestGeneration: number): boolean {
    const pending = this.state.pending
    if (!pending || !this.authorizeSelection(requestGeneration)) return false
    const applied = localFact(pending)
    if (!applied) return false
    this.state = {
      ...this.state,
      localApplied: applied,
      localApplication: { kind: 'applied' },
      pinnedActiveLanguages: this.state.profile
        ? this.derivePins(this.state.profile, this.state.committed, pending, applied, this.state.cloudAttempt, this.state.cloudApplied)
        : []
    }
    if (pending.applications.cloud.kind === 'not_required') this.commitPending(pending)
    return true
  }

  authorizeCloudAttempt(requestGeneration: number): CloudAttemptEpoch | null {
    const pending = this.state.pending
    if (!pending || !this.authorizeSelection(requestGeneration)) return null
    if (
      pending.applications.local.kind === 'required' &&
      this.state.localApplied?.activeEpoch !== pending.activeEpoch
    ) return null
    const attempt = cloudFact(pending)
    if (!attempt) {
      if (pending.applications.local.kind === 'not_required' || this.state.localApplied?.activeEpoch === pending.activeEpoch) {
        this.commitPending(pending)
      }
      return null
    }
    this.state = {
      ...this.state,
      cloudAttempt: attempt,
      cloudApplication: { kind: 'pending' },
      pinnedActiveLanguages: this.state.profile
        ? this.derivePins(this.state.profile, this.state.committed, pending, this.state.localApplied, attempt, this.state.cloudApplied)
        : []
    }
    return attempt
  }

  currentCloudAttempt(): CloudAttemptEpoch | null {
    return this.state.cloudAttempt
  }

  markCloudReady(activeEpoch: number): boolean {
    const pending = this.state.pending
    const attempt = this.state.cloudAttempt
    if (!attempt || attempt.activeEpoch !== activeEpoch) return false
    if (!pending) {
      // AP-94 (C-1): commit 済 epoch への relay 再入場(利用枠回復・degraded(recovered)・接続再試行)。
      // pending は commit で消えているので、committed と attempt の epoch 一致で受理する。
      // 拒否し続けると relay は client.stop()+degrade を繰り返し、同一 generation の Boost 復帰(S61-2)が成立しない。
      if (this.state.committed?.activeEpoch !== activeEpoch) return false
      this.state = {
        ...this.state,
        cloudApplied: attempt,
        cloudApplication: { kind: 'applied' },
        phase: 'stable',
        pendingMessage: null
      }
      return true
    }
    if (pending.activeEpoch !== activeEpoch) return false
    if (pending.applications.local.kind === 'required' && this.state.localApplied?.activeEpoch !== activeEpoch) return false
    this.state = { ...this.state, cloudApplied: attempt, cloudApplication: { kind: 'applied' } }
    this.commitPending(pending)
    return true
  }

  markCloudFailure(
    activeEpoch: number,
    reason: string | TerminalCloudReason,
    retryable: boolean
  ): boolean {
    const attempt = this.state.cloudAttempt
    if (!attempt || attempt.activeEpoch !== activeEpoch) return false
    this.state = {
      ...this.state,
      phase: 'degraded',
      cloudAttempt: retryable ? attempt : null,
      cloudApplication: retryable
        ? { kind: 'degraded', retryable: true, reason }
        : { kind: 'unavailable', retryable: false, reason: reason as TerminalCloudReason },
      pendingMessage: retryable
        ? 'クラウド処理に再接続しています。録音と議事録は続いています。'
        : this.state.localApplied?.activeEpoch === activeEpoch
          ? '新しい言語はローカル処理へ反映済みです。クラウド処理は利用できません。録音と議事録は続いています。'
          : 'クラウド処理は利用できません。録音と議事録は続いています。翻訳と通訳は停止しています。'
    }
    return true
  }

  failLocal(requestGeneration: number, reason = 'local_prepare_failed'): boolean {
    const pending = this.state.pending
    if (!pending || !this.authorizeSelection(requestGeneration)) return false
    this.requestGeneration += 1
    this.state = {
      ...this.state,
      pending: null,
      phase: 'stable',
      localApplication: this.state.localApplied ? { kind: 'applied' } : { kind: 'unavailable', reason },
      cloudPath: this.state.cloudApplied?.path ?? 'none',
      cloudApplication: this.state.cloudApplied ? { kind: 'applied' } : { kind: 'not_required' },
      pendingMessage: '切り替えられませんでした。前の言語のままです。録音と議事録は続いています。',
      pinnedActiveLanguages: this.state.profile
        ? this.derivePins(this.state.profile, this.state.committed, this.state.localApplied, this.state.cloudAttempt, this.state.cloudApplied)
        : []
    }
    return true
  }

  endMeeting(): void {
    this.requestGeneration += 1
    this.suspendedRuntimeBasis = null
    this.state = {
      ...this.state,
      committed: null,
      pending: null,
      localApplied: null,
      cloudAttempt: null,
      cloudApplied: null,
      epochCounter: 0,
      phase: 'stable',
      localApplication: { kind: 'not_required' },
      cloudPath: 'none',
      cloudApplication: { kind: 'not_required' },
      pendingMessage: null,
      pinnedActiveLanguages: []
    }
  }

  private commitPending(pending: EpochPair): void {
    if (this.state.pending?.activeEpoch !== pending.activeEpoch) return
    this.suspendedRuntimeBasis = null
    const switched = this.state.committed !== null
    this.state = {
      ...this.state,
      committed: pending,
      pending: null,
      localApplied:
        pending.applications.local.kind === 'required' &&
        this.state.localApplied?.activeEpoch === pending.activeEpoch
          ? this.state.localApplied
          : null,
      cloudAttempt:
        pending.applications.cloud.kind === 'required' &&
        this.state.cloudAttempt?.activeEpoch === pending.activeEpoch
          ? this.state.cloudAttempt
          : null,
      cloudApplied:
        pending.applications.cloud.kind === 'required' &&
        this.state.cloudApplied?.activeEpoch === pending.activeEpoch
          ? this.state.cloudApplied
          : null,
      phase: 'stable',
      localApplication: pending.applications.local.kind === 'required' ? { kind: 'applied' } : { kind: 'not_required' },
      cloudPath: pending.applications.cloud.kind === 'required' ? pending.applications.cloud.path : 'none',
      cloudApplication: pending.applications.cloud.kind === 'required' ? { kind: 'applied' } : { kind: 'not_required' },
      pendingMessage: switched ? '言語と機能を切り替えました。次の発話から反映します。' : null,
      pinnedActiveLanguages: this.state.profile
        ? this.derivePins(this.state.profile, pending)
        : []
    }
  }

  private derivePins(
    profile: LanguageProfileV1,
    ...epochs: Array<{ readonly pair: LanguagePair } | null>
  ): KnownLanguageId[] {
    const enabled = new Set(profile.enabledLanguages)
    const active = new Set<KnownLanguageId>()
    for (const epoch of epochs.length > 0 ? epochs : [this.state.committed, this.state.pending]) {
      if (!epoch) continue
      active.add(epoch.pair.myLanguage)
      active.add(epoch.pair.meetingLanguage)
    }
    return this.catalog.listed
      .map((language) => language.id)
      .filter((id) => active.has(id) && !enabled.has(id))
  }
}
