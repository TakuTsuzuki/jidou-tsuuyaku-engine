import type { ProcessingMode, SpeakState } from '@shared/types'
import type { CloudRelayUnavailableReason } from './cloudRelayContract'

export interface MeetingModeTransitionDependencies {
  phaseNow(): SpeakState['phase']
  stopSpeak(): Promise<void> | void
  applyOrQueue(mode: ProcessingMode, options?: { suppressSuccess?: boolean }): Promise<void>
}

/**
 * A local selection is a privacy and spend stop command, not only a future
 * provider preference. Close every active AI-audio lane before acknowledging
 * the mode request, then let the normal provider boundary apply local mode.
 */
export async function coordinateMeetingModeSelection(
  mode: ProcessingMode,
  dependencies: MeetingModeTransitionDependencies
): Promise<void> {
  // `idle` is not proof that no live start is in flight: startLive remains
  // idle while it awaits relay, device and route setup. Local is a revocation
  // command, so always give Speak a chance to invalidate pending work.
  if (mode === 'local') {
    let stopFailure: unknown = null
    try {
      await dependencies.stopSpeak()
    } catch (error) {
      stopFailure = error
    }
    // Cloud/provider/billing teardown must not depend on successful CoreAudio
    // route restoration. applyOrQueue owns the idle boundary for a consecutive
    // utterance and performs the remaining privacy/spend revocation.
    await dependencies.applyOrQueue(mode, { suppressSuccess: stopFailure !== null })
    if (stopFailure) throw stopFailure
    return
  }
  await dependencies.applyOrQueue(mode)
}

export interface SimultaneousIntentToken {
  readonly generation: number
}

/**
 * Monotonic user-intent authority shared by preflight, reconnect and OFF.
 * A public `idle` phase is not sufficient because mic/quota/relay/route awaits
 * all occur before live becomes visible.
 */
export class SimultaneousIntentAuthority {
  private generation = 0
  private enabled = false

  requestOn(): SimultaneousIntentToken {
    this.enabled = true
    return { generation: ++this.generation }
  }

  requestOff(): SimultaneousIntentToken {
    this.enabled = false
    return { generation: ++this.generation }
  }

  currentToken(): SimultaneousIntentToken | null {
    return this.enabled ? { generation: this.generation } : null
  }

  isCurrent(token: SimultaneousIntentToken): boolean {
    return this.enabled && token.generation === this.generation
  }

  isCurrentOff(token: SimultaneousIntentToken): boolean {
    return !this.enabled && token.generation === this.generation
  }
}

export interface SimultaneousIntentDependencies {
  readonly authority: SimultaneousIntentAuthority
  requestStillAuthorized(): boolean
  clearResumeAuthorization(): void
  ensureMicAccess(): Promise<boolean>
  prepareSimultaneous(stillAuthorized: () => boolean): Promise<boolean>
  startLive(): Promise<boolean>
  stopLive(): Promise<void>
  shouldDowngradeToListen(): boolean
  prepareListen(stillAuthorized: () => boolean): Promise<boolean>
  degradeToLocal(stillAuthorized: () => boolean): Promise<void>
  publishState(state: 'starting' | 'on' | 'stopping' | 'off' | 'recovery_required'): void
  /** 開始失敗を「理由なしの正常 OFF」にしない(AP-103 follow-up)。off を公開する前に呼ぶ */
  reportStartFailure?(failure: unknown): void
}

async function normalizeFailedSimultaneousAttempt(
  dependencies: SimultaneousIntentDependencies,
  stillAuthorized: () => boolean,
  failure: unknown
): Promise<void> {
  /**
   * AP-99: 同時通訳の起動に失敗しても、**Boost(クラウドの文字起こし・翻訳・議事録)は落とさない**。
   * 落とすのは「Listen lane を張り直せなかった」ときだけ。`shouldDowngradeToListen()` が偽なのは
   * ① relay を持たない Personal/BYOK(Listen lane は元から走っており張り直す対象が無い)
   * ② 会議中でない ③ Boost が有効でない、のいずれかで、どれも「戻す対象が無い=失敗していない」。
   * 旧実装はこれを `prepared = false`(= 降格に失敗した)と読み、Personal では同時通訳を押すたびに
   * `provider_unavailable` で Boost 全体が縮退していた(owner 2026-09-17 の実地報告)。
   */
  let prepared = !dependencies.shouldDowngradeToListen()
  let terminalFailure = failure
  if (!prepared) {
    try {
      prepared = await dependencies.prepareListen(stillAuthorized)
    } catch (error) {
      terminalFailure = error
    }
    if (!stillAuthorized()) return
  }

  const offToken = dependencies.authority.requestOff()
  dependencies.clearResumeAuthorization()
  if (prepared) {
    dependencies.reportStartFailure?.(terminalFailure)
    dependencies.publishState('off')
    return
  }

  const stillCurrentOff = (): boolean => (
    dependencies.authority.isCurrentOff(offToken) && dependencies.requestStillAuthorized()
  )
  await dependencies.degradeToLocal(stillCurrentOff)
  if (stillCurrentOff()) {
    dependencies.publishState('recovery_required')
    throw terminalFailure instanceof Error
      ? terminalFailure
      : new Error('simultaneous_listen_downgrade_failed')
  }
}

/**
 * Production IPC orchestration expressed against effect ports so cancellation
 * and cleanup order are executable oracles rather than renderer-only visuals.
 */
export async function coordinateSimultaneousIntent(
  on: boolean,
  dependencies: SimultaneousIntentDependencies
): Promise<void> {
  if (on) {
    const token = dependencies.authority.requestOn()
    const revokeOwnedIntent = (): void => {
      if (!dependencies.authority.isCurrent(token)) return
      dependencies.authority.requestOff()
      dependencies.clearResumeAuthorization()
      dependencies.publishState('off')
    }
    const stillAuthorized = (): boolean => (
      dependencies.authority.isCurrent(token) && dependencies.requestStillAuthorized()
    )
    if (stillAuthorized()) dependencies.publishState('starting')
    const micAllowed = await dependencies.ensureMicAccess()
    if (!micAllowed) {
      revokeOwnedIntent()
      return
    }
    if (!stillAuthorized()) {
      revokeOwnedIntent()
      return
    }
    let prepared = false
    try {
      prepared = await dependencies.prepareSimultaneous(stillAuthorized)
    } catch (error) {
      if (stillAuthorized()) {
        await normalizeFailedSimultaneousAttempt(dependencies, stillAuthorized, error)
      } else {
        revokeOwnedIntent()
      }
      return
    }
    if (!prepared) {
      if (stillAuthorized()) {
        await normalizeFailedSimultaneousAttempt(
          dependencies,
          stillAuthorized,
          new Error('simultaneous_prepare_failed')
        )
      } else {
        revokeOwnedIntent()
      }
      return
    }
    if (!stillAuthorized()) {
      revokeOwnedIntent()
      return
    }
    let started = false
    try {
      started = await dependencies.startLive()
    } catch (error) {
      let terminalFailure: unknown = error
      try {
        await dependencies.stopLive()
      } catch (stopError) {
        terminalFailure = stopError
      }
      if (stillAuthorized()) {
        await normalizeFailedSimultaneousAttempt(dependencies, stillAuthorized, terminalFailure)
      } else {
        revokeOwnedIntent()
      }
      return
    }
    if (!stillAuthorized()) {
      await dependencies.stopLive()
      revokeOwnedIntent()
      return
    }
    if (!started) {
      let terminalFailure: unknown = new Error('simultaneous_start_failed')
      try {
        await dependencies.stopLive()
      } catch (stopError) {
        terminalFailure = stopError
      }
      await normalizeFailedSimultaneousAttempt(
        dependencies,
        stillAuthorized,
        terminalFailure
      )
      return
    }
    if (stillAuthorized()) dependencies.publishState('on')
    return
  }

  const offToken = dependencies.authority.requestOff()
  const stillCurrentOff = (): boolean => (
    dependencies.authority.isCurrentOff(offToken) && dependencies.requestStillAuthorized()
  )
  dependencies.clearResumeAuthorization()
  if (stillCurrentOff()) dependencies.publishState('stopping')
  let stopFailure: unknown = null
  try {
    await dependencies.stopLive()
  } catch (error) {
    stopFailure = error
  }
  let downgradeFailure: unknown = null
  if (dependencies.shouldDowngradeToListen()) {
    try {
      const prepared = await dependencies.prepareListen(
        stillCurrentOff
      )
      if (stillCurrentOff() && !prepared) {
        await dependencies.degradeToLocal(stillCurrentOff)
        downgradeFailure = new Error('simultaneous_listen_downgrade_failed')
      }
    } catch (error) {
      let terminalFailure: unknown = error
      if (stillCurrentOff()) {
        try {
          await dependencies.degradeToLocal(stillCurrentOff)
        } catch (degradeError) {
          terminalFailure = degradeError
        }
      }
      downgradeFailure = terminalFailure
    }
  }
  if (stopFailure) throw stopFailure
  if (downgradeFailure) throw downgradeFailure
  if (stillCurrentOff()) dependencies.publishState('off')
}

/**
 * The production IPC adapter and tests share this exact payload-validation and
 * effect composition boundary. This keeps renderer-only previews from serving
 * as the oracle for cloud/audio effects.
 */
export function createSimultaneousIntentHandler(
  dependencies: SimultaneousIntentDependencies
): (value: unknown) => Promise<void> {
  return async (value) => {
    if (typeof value !== 'boolean') throw new Error('ipc_payload_invalid')
    await coordinateSimultaneousIntent(value, dependencies)
  }
}

export interface MeetingSimultaneousHandlerDependencies {
  readonly authority: SimultaneousIntentAuthority
  clearResumeAuthorization(): void
  ensureMicAccess(): Promise<boolean>
  currentMeetingGeneration(): number
  boostSelected(): boolean
  prepareFeature(
    feature: 'listen' | 'simultaneous',
    processingMode: 'cloud',
    stillAuthorized: () => boolean
  ): Promise<boolean>
  startLive(): Promise<boolean>
  stopLive(): Promise<void>
  shouldDowngradeToListen(): boolean
  deactivateCloudForLocal(stillAuthorized: () => boolean): Promise<void>
  applyEffectiveLocal(): Promise<void>
  publishState(state: 'starting' | 'on' | 'stopping' | 'off' | 'recovery_required'): void
  reportStartFailure?(failure: unknown): void
}

/**
 * Executable production adapter. It owns the combined simultaneous + meeting
 * generation fence so an index.ts callback cannot accidentally omit it while
 * retaining a superficially correct port name.
 */
export function createMeetingSimultaneousHandler(
  dependencies: MeetingSimultaneousHandlerDependencies
): (value: unknown) => Promise<void> {
  return async (value) => {
    await createSimultaneousIntentHandler(meetingScopedDependencies(dependencies))(value)
  }
}

/**
 * S3(監査 2026-09-24): 経路喪失・入力喪失・再接続の枯渇で live が止まったときも、利用者の OFF と同じ
 * 停止経路を通す(意図 OFF・再開許可の取消・停止・relay の Listen への格下げ)。停止の文言だけ抑止する
 * (理由は検知側が既に告げている)。旧経路は意図を OFF にして止めるだけで、relay を同時通訳の
 * lane(課金)に固定したまま残していた
 */
export function createMeetingSimultaneousFaultStop(
  dependencies: MeetingSimultaneousHandlerDependencies,
  stopLiveQuietly: () => Promise<void>
): () => Promise<void> {
  return async () => {
    await coordinateSimultaneousIntent(false, { ...meetingScopedDependencies(dependencies), stopLive: stopLiveQuietly })
  }
}

/** 同時通訳世代と会議世代を全 cloud effect へ束縛した effect port(ON/OFF/障害停止で共有) */
function meetingScopedDependencies(
  dependencies: MeetingSimultaneousHandlerDependencies
): SimultaneousIntentDependencies {
  const meetingGeneration = dependencies.currentMeetingGeneration()
  const requestStillAuthorized = (): boolean => (
    meetingGeneration === dependencies.currentMeetingGeneration() &&
    dependencies.boostSelected()
  )
  return {
    authority: dependencies.authority,
    requestStillAuthorized,
    clearResumeAuthorization: dependencies.clearResumeAuthorization,
    ensureMicAccess: dependencies.ensureMicAccess,
    prepareSimultaneous: (stillAuthorized) =>
      dependencies.prepareFeature('simultaneous', 'cloud', stillAuthorized),
    startLive: dependencies.startLive,
    stopLive: dependencies.stopLive,
    shouldDowngradeToListen: dependencies.shouldDowngradeToListen,
    prepareListen: (stillAuthorized) =>
      dependencies.prepareFeature('listen', 'cloud', stillAuthorized),
    degradeToLocal: async (stillAuthorized) => {
      if (!stillAuthorized()) return
      await dependencies.deactivateCloudForLocal(stillAuthorized)
      if (!stillAuthorized()) return
      await dependencies.applyEffectiveLocal()
    },
    publishState: dependencies.publishState,
    reportStartFailure: dependencies.reportStartFailure
  }
}

/** S61: Boost本体が復旧しても、相手へ音声を出す同時通訳は常に明示再開する。 */
export function mayAutoResumeSimultaneous(reason: CloudRelayUnavailableReason): boolean {
  void reason
  return false
}

/**
 * Cloud is an explicit, meeting-scoped spend/privacy decision. The override is
 * kept in memory deliberately and the no-override state is always local: a
 * legacy saved cloud preference must not keep spending allowance in later
 * meetings after the product model changed.
 */
export class MeetingProcessingMode {
  private meetingOverride: ProcessingMode | null = null

  desired(_legacySavedDefault: ProcessingMode): ProcessingMode {
    return this.meetingOverride ?? 'local'
  }

  selectForMeeting(mode: ProcessingMode): void {
    this.meetingOverride = mode
  }

  hasOverride(): boolean {
    return this.meetingOverride !== null
  }

  endMeeting(): void {
    this.meetingOverride = null
  }
}

/** Last-write-wins queue used while a consecutive utterance owns its provider. */
