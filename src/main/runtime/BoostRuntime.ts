/**
 * Boost / クラウド処理の runtime(調停型)。設計: docs/design/BOOST-RECONCILER-2026-09-17.md
 *
 * ここは reconciler と production port の接続(adapter)と、IPC/他 runtime へ見せる薄い API だけを持つ。
 * 状態遷移を書かない。事実を報告し、command を渡し、公開された snapshot を読む。
 * edition 差(Personal / Commercial)は port の実装(entry / session / lane 判定)に閉じる(R14)。
 */
import { boostCoreLanesReady } from '@shared/boostSttPolicy'
import type { AppStatus, ProcessingMode } from '@shared/types'
import {
  meetingScope,
  type AllowancePresentation,
  type BoostDegradedReason,
  type BoostEntry,
  type CoreLaneSnapshot,
  type MeetingProcessingState,
  type MeetingScope,
  type SimultaneousRuntime
} from '@shared/processingState'
import { config } from '../config'
import { getProcessingMode, setProcessingMode } from '../pipeline/llm'
import { getCloudHealth } from '../cloudHealth'
import { getOpenAiApiKey, isOpenAiCredentialAccessBlocked } from '../credentials'
import { coordinateMeetingModeSelection, type SimultaneousIntentAuthority } from '../meetingProcessingMode'
import { boostDegradedReasonForRelay, type CloudRelayUnavailableReason } from '../cloudRelayContract'
import type { CommercialRelayPort } from '../editionBridge'
import { BoostReconciler } from '../boost/reconciler'
import type { BoostJournalEntry, BoostLeaveCause, BoostPorts, CloudSessionFact } from '../boost/types'
import type { LaneReadiness } from '../boost/derive'
import { commercialEdition, languageRuntime, listen, prepareFeatureStart, refreshSimultaneousGuard, speak } from './compositionState'

export interface BoostRuntimeInit {
  readonly relay: () => CommercialRelayPort | null
  readonly simultaneousIntent: SimultaneousIntentAuthority
  /** AP-97: Personal の session 確立を待つ上限(既定 config.boost.personalSessionSettleMs。テストの注入口) */
  readonly personalSessionSettleMs?: number
}

let reconciler: BoostReconciler | null = null
let init: BoostRuntimeInit | null = null
let cloudReadyResolve: ((accepted: boolean) => void) | null = null
/** Commercial: relay attempt の ready 受理を待つ側(prepareFeatureStart)が読む */
export let cloudReadyTransition: Promise<boolean> = Promise.resolve(false)
let minutesRetryTimer: ReturnType<typeof setTimeout> | null = null
const JOURNAL_LIMIT = 200
const journal: BoostJournalEntry[] = []

const relayNow = (): CommercialRelayPort | null => init?.relay() ?? null

// ---- provider 切替(効果の barrier。S20-1/S20-3) --------------------------------
let processingModeTransitionGeneration = 0
let processingModeTransition: Promise<void> = Promise.resolve()

/**
 * S20-1/S20-3(v2): 実効モードと稼働中 STT の世代交代を 1 本の直列 barrier にする。
 * 後着操作を最終正とし、「表示は Local だが旧 cloud session が課金継続」を防ぐ。
 */
export async function applyProcessingMode(
  mode: ProcessingMode,
  options: { suppressSuccess?: boolean; deferAudioUntilProcessingCommit?: boolean } = {}
): Promise<void> {
  const generation = ++processingModeTransitionGeneration
  processingModeTransition = processingModeTransition
    .catch(() => undefined)
    .then(async () => {
      if (generation !== processingModeTransitionGeneration) return
      if (mode === 'cloud' && options.deferAudioUntilProcessingCommit === true) {
        listen.holdProviderEffectsUntilProcessingCommit()
      }
      setProcessingMode(mode)
      await listen.refreshProviders()
      if (generation !== processingModeTransitionGeneration) return
      await listen.restartSttForProviderChange({
        forceLocal: mode === 'local',
        deferAudioUntilProcessingCommit: mode === 'cloud' && options.deferAudioUntilProcessingCommit === true,
        successMessage: options.suppressSuccess
          ? undefined
          : mode === 'local' ? '端末内処理に切り替えました' : 'クラウドに切り替えました'
      })
    })
  try {
    await processingModeTransition
  } catch (error) {
    console.warn('[processing] provider transition failed', error)
    listen.announceMessage('処理モードを切り替えられませんでした。会議は現在の処理で継続しています。')
    throw new Error('processing_mode_transition_failed')
  }
}

async function applyLocalAtBoundary(options: { suppressSuccess?: boolean } = {}): Promise<void> {
  // 明示 Local は privacy/spend の停止命令: cloud attempt/provider を閉じてから Local を公開する
  await languageRuntime?.deactivateCloudForLocal()
  if (getProcessingMode() !== 'local') await applyProcessingMode('local', options)
}

function waitForSpeakIdle(timeoutMs: number): Promise<void> {
  if (!speak || speak.phaseNow() === 'idle') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('speak_idle_timeout')), timeoutMs)
    timer.unref?.()
    void speak.waitUntilIdle().then(() => { clearTimeout(timer); resolve() })
  })
}

// ---- port 実装 ------------------------------------------------------------
function laneReadiness(lanes: CoreLaneSnapshot): LaneReadiness {
  const relay = relayNow()
  const pair = relay
    ? relay.currentCloudAttempt()?.pair ?? null
    : (() => { const langs = listen.getLangs(); return { meetingLanguage: langs.meetingLang, myLanguage: langs.myLang } })()
  return { stt: !!pair && boostCoreLanesReady(lanes, pair), minutes: lanes.minutes === 'cloud' }
}

async function resolveEntry(trigger: 'user' | 'automatic'): Promise<BoostEntry> {
  if (relayNow()) {
    return commercialEdition?.resolveBoostEntry?.() ?? { kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }
  }
  // S66-5(AP-91/94): 保存済みキーを読み出せずに止まっている時、利用者の明示操作でだけ Keychain を引き直す
  // (自動経路で許可ダイアログを繰り返し出さない)。読めたら新キーで probe する。
  if (trigger === 'user' && isOpenAiCredentialAccessBlocked()) {
    await commercialEdition?.hydrateCredential({ retry: true }).catch(() => undefined)
    if (getOpenAiApiKey() !== null) getCloudHealth().refresh()
  }
  return getCloudHealth().resolveEntry()
}

function armCloudReadyTransition(): void {
  cloudReadyTransition = new Promise<boolean>((resolve) => { cloudReadyResolve = resolve })
}
function settleCloudReady(accepted: boolean): void {
  const resolve = cloudReadyResolve
  cloudReadyResolve = null
  resolve?.(accepted)
}

const ports: BoostPorts = {
  resolveEntry,
  async applyProvider(mode) {
    try {
      await applyProcessingMode(mode, { suppressSuccess: true, deferAudioUntilProcessingCommit: mode === 'cloud' })
    } catch {
      // 切替失敗(STT 再起動不能など)。cloud への切替なら session 失敗として報告し、調停が端末内へ戻して STT を再起動する
      if (mode === 'cloud') reportSessionFailure('provider_unavailable', 'none')
    }
    return getProcessingMode()
  },
  async startSession(epoch): Promise<CloudSessionFact> {
    const relay = relayNow()
    if (!relay) {
      // Personal/BYOK: provider の cloud core(言語別 STT lane + 議事録 LLM)が確立していれば session は「ある」。
      // AP-97: 確立は provider 適用直後の一回きりの判定にしない。STT 再起動の自動復帰や OpenAI probe の
      // 引き直しは数秒遅れて事実になるので、lane の変化を購読して settle を待つ(超過は provider_unavailable)
      if (listen.cloudCoreReady()) return { kind: 'ready', epoch }
      watchPersonalSession(epoch)
      return { kind: 'starting', epoch }
    }
    if (!listen.currentMeetingId()) return { kind: 'failed', epoch, reason: 'connection_failed', retry: 'none' }
    armCloudReadyTransition()
    // 安全網: relay hook が ready/failed を届けない経路(WS の無応答等)でも starting(busy)を無期限に残さない
    armSessionDeadline(epoch, config.boost.sessionStartDeadlineMs, 'connection_failed')
    // relay attempt の開始。ready/failed は relay hook が事実として報告する
    void prepareFeatureStart('listen', 'cloud', () => reconciler?.currentIntent().kind === 'admitted')
      .then((ok) => { if (!ok) reconciler?.reportSession({ kind: 'failed', epoch, reason: 'connection_failed', retry: 'none' }) })
      .catch(() => reconciler?.reportSession({ kind: 'failed', epoch, reason: 'connection_failed', retry: 'none' }))
    return { kind: 'starting', epoch }
  },
  async stopSession() { /* cloud session の停止は runCleanup(deactivateCloudForLocal)が所有する */ },
  async runCleanup(cause: BoostLeaveCause) {
    init?.simultaneousIntent.requestOff()
    cancelMinutesRetry()
    if (cause === 'user') {
      await coordinateMeetingModeSelection('local', {
        phaseNow: () => speak.phaseNow(),
        stopSpeak: () => speak.stopForLocalMode(),
        applyOrQueue: (_mode, options) => applyLocalAtBoundary(options)
      })
      return
    }
    await waitForSpeakIdle(10_000)
    await applyLocalAtBoundary({ suppressSuccess: true })
    // 認可失効: account 側の後始末(logout)も同じ cleanup に含める。失敗は throw → retry_required。
    // 完了の公開は account_invalidated(accountCleanupCompleted)が持つ
    if (cause === 'authority_lost') await commercialEdition?.retryAccountCleanup?.()
  },
  lanes: () => listen.processingLaneSnapshot(),
  providerMode: () => getProcessingMode(),
  speakIdle: () => !speak || speak.phaseNow() === 'idle',
  publish(state) {
    listen.setProcessingState(state)
    // AP-103: スイッチの有効表示は処理状態だけでなく開始ゲートにも従う
    refreshSimultaneousGuard()
    armLaneCommitDeadline(state)
    if (state.kind === 'boost_active') {
      // Direct/BYOK: transport-ready の PCM は boost_active の公開後にだけ流す(root §10)
      listen.releaseProviderEffectsAfterProcessingCommit()
      settleCloudReady(true)
    } else if (state.kind === 'boost_degraded' && Object.values(state.lanes).some((lane) => lane === 'cloud')) {
      settleCloudReady(true)
    } else if (state.kind === 'local' || state.kind === 'boost_leaving' || (state.kind === 'boost_degraded')) {
      settleCloudReady(false)
    }
  },
  journal(entry) {
    journal.push(entry)
    if (journal.length > JOURNAL_LIMIT) journal.splice(0, journal.length - JOURNAL_LIMIT)
  }
}

// ---- boot ----------------------------------------------------------------
/** ListenPipeline 生成後、speak 生成前に呼んでよい(speak 未生成は idle として扱う) */
export function bootBoostRuntime(dependencies: BoostRuntimeInit): void {
  init = dependencies
  reconciler = new BoostReconciler(ports, { laneReadiness, settleTimeoutMs: 30_000 })
  // listen 内部の縮退事実(stt_forced_local 等)は session 事実として報告する
  listen.setProcessingDegradedSink((reason) => reportSessionFailure(reason, 'none'))
  // lane(sttReady / 議事録 LLM)は pull の事実。変わった側が kick しないと、稼働中に STT session が落ちても
  // 公開状態が古いまま残る(実行時探索器 T3 で検出)。Personal の settle 監視はこの hook に相乗りする
  const owner = reconciler
  listen.onCoreLanesChanged = () => owner.kick('lanes')
}

function machine(): BoostReconciler {
  if (!reconciler) throw new Error('boost_runtime_not_booted')
  return reconciler
}

// ---- session 確立の期限と settle 監視(AP-97) --------------------------------------------
let personalWatch: { epoch: number; dispose: () => void } | null = null
let sessionDeadline: { epoch: number; timer: ReturnType<typeof setTimeout> } | null = null
let laneCommitDeadline: { epoch: number; timer: ReturnType<typeof setTimeout> } | null = null

function personalSessionStarting(epoch: number): boolean {
  const session = reconciler?.currentFacts().session
  return session?.kind === 'starting' && session.epoch === epoch
}

/**
 * 実行時探索器 T3: session=ready なのに必須 lane が落ちている間は D9 で `boost_starting`(busy)になる。
 * lane を戻すのは listen の自動再試行だけなので、戻らなければ busy が残る(AP-93 の型)。
 * 期限内に lane が戻らなければ session を引き直させ(absent)、start_session 側の settle/期限へ渡す。
 */
function armLaneCommitDeadline(state: MeetingProcessingState): void {
  const facts = reconciler?.currentFacts()
  const starting = state.kind === 'boost_starting' && facts?.session.kind === 'ready'
  if (!starting) {
    if (laneCommitDeadline) { clearTimeout(laneCommitDeadline.timer); laneCommitDeadline = null }
    return
  }
  const epoch = facts.session.kind === 'ready' ? facts.session.epoch : 0
  if (laneCommitDeadline?.epoch === epoch) return
  if (laneCommitDeadline) clearTimeout(laneCommitDeadline.timer)
  const timer = setTimeout(() => {
    laneCommitDeadline = null
    const now = reconciler?.currentFacts()
    if (now?.session.kind === 'ready' && now.session.epoch === epoch && reconciler?.snapshot().kind === 'boost_starting') {
      reconciler.reportSession({ kind: 'absent' })
    }
  }, config.boost.personalSessionSettleMs)
  timer.unref?.()
  laneCommitDeadline = { epoch, timer }
}

/** session=starting が期限まで終端しなければ failed{reason, retry:none}(利用者の再接続で引き直す)。古い epoch は無視 */
function armSessionDeadline(epoch: number, ms: number, reason: BoostDegradedReason): void {
  if (sessionDeadline) clearTimeout(sessionDeadline.timer)
  const timer = setTimeout(() => {
    if (sessionDeadline?.epoch === epoch) sessionDeadline = null
    if (personalSessionStarting(epoch)) reconciler?.reportSession({ kind: 'failed', epoch, reason, retry: 'none' })
  }, ms)
  timer.unref?.()
  sessionDeadline = { epoch, timer }
}

/**
 * start_session(Personal)が `starting` を返した後、listen の lane 事実が cloud core を満たした時点で
 * `ready` を報告する。議事録 lane だけが未確立(OpenAI probe の一時失敗)なら 1 回だけ provider を引き直す。
 * 上限超過は `provider_unavailable`(retry none → 利用者の「再接続」で引き直す)。古い epoch は捨てる。
 */
function watchPersonalSession(epoch: number): void {
  personalWatch?.dispose()
  const settleMs = init?.personalSessionSettleMs ?? config.boost.personalSessionSettleMs
  let minutesRetried = false
  let disposed = false
  const previousHook = listen.onCoreLanesChanged
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    clearTimeout(deadline)
    if (listen.onCoreLanesChanged === hook) listen.onCoreLanesChanged = previousHook
    if (personalWatch?.epoch === epoch) personalWatch = null
  }
  const evaluate = (): void => {
    if (disposed) return
    if (!personalSessionStarting(epoch)) { dispose(); return }
    if (listen.cloudCoreReady()) {
      dispose()
      reconciler?.reportSession({ kind: 'ready', epoch })
      return
    }
    if (!minutesRetried && getProcessingMode() === 'cloud' && listen.processingLaneSnapshot().minutes !== 'cloud') {
      minutesRetried = true
      void listen.refreshMinutesProvider().catch(() => false).then(() => evaluate())
    }
  }
  const hook = (): void => { previousHook?.(); evaluate() }
  const deadline = setTimeout(() => {
    const stillStarting = personalSessionStarting(epoch)
    dispose()
    if (stillStarting) reconciler?.reportSession({ kind: 'failed', epoch, reason: 'provider_unavailable', retry: 'none' })
  }, settleMs)
  deadline.unref?.()
  listen.onCoreLanesChanged = hook
  personalWatch = { epoch, dispose }
  evaluate()
}

// ---- 観測(他 runtime が読む) -----------------------------------------------
export function processingSnapshot(): MeetingProcessingState {
  return reconciler?.snapshot() ?? listen?.getStatus().processingState
}
export function cloudEffectsCommitted(): boolean {
  const state = processingSnapshot()
  return state.kind === 'boost_active' ||
    (state.kind === 'boost_degraded' && Object.values(state.lanes).some((lane) => lane === 'cloud'))
}
export function boostCloudActive(): boolean {
  const state = processingSnapshot()
  return state.kind === 'boost_active' ||
    (state.kind === 'boost_degraded' && laneReadiness(state.lanes).stt)
}
export function boostIntentStillOwnsResult(generation: number, intentId: string): boolean {
  const state = processingSnapshot()
  return state.kind !== 'local' && state.kind !== 'boost_leaving' &&
    state.scope.generation === generation && state.intentId === intentId
}
export function meetingScopeNow(generation = currentGeneration()): MeetingScope {
  return meetingScope(generation, listen.currentMeetingId())
}
export function currentGeneration(): number {
  return reconciler?.currentFacts().scope.generation ?? 0
}
export function boostJournal(): readonly BoostJournalEntry[] { return journal }

/** cloud 効果(metered LLM 等)の capability。同じ会議 generation・intent・relay epoch・account epoch を束ねる */
export interface CloudEffectToken {
  readonly meetingGeneration: number
  readonly meetingId: string
  readonly intentId: string
  readonly relayEpoch: number
  readonly accountEpoch: number
}
export function captureCloudEffect(relayEpoch: number): CloudEffectToken | null {
  const state = processingSnapshot()
  const recoverable = state.kind === 'boost_degraded' && state.recovery !== 'none'
  if (state.kind !== 'boost_starting' && state.kind !== 'boost_active' && !recoverable) return null
  if (state.scope.meetingId === null) return null
  return {
    meetingGeneration: state.scope.generation, meetingId: state.scope.meetingId, intentId: state.intentId,
    relayEpoch, accountEpoch: commercialEdition?.authorityGeneration?.() ?? 0
  }
}
export function authorizesCloudEffect(token: CloudEffectToken, relayEpoch: number | null): boolean {
  const state = processingSnapshot()
  if (relayEpoch !== token.relayEpoch) return false
  if ((commercialEdition?.authorityGeneration?.() ?? 0) !== token.accountEpoch) return false
  if (state.kind !== 'boost_starting' && state.kind !== 'boost_active' && state.kind !== 'boost_degraded') return false
  if (state.kind === 'boost_degraded' && state.recovery === 'none') return false
  return state.scope.generation === token.meetingGeneration && state.scope.meetingId === token.meetingId && state.intentId === token.intentId
}

// ---- 事実の報告 ------------------------------------------------------------
export function publishSimultaneousRuntime(simultaneous: Exclude<SimultaneousRuntime, 'hidden'>): void {
  reconciler?.reportSimultaneous(simultaneous)
}
export function reportSessionFailure(reason: BoostDegradedReason, retry: 'automatic' | 'none'): void {
  const facts = reconciler?.currentFacts()
  if (!facts) return
  const epoch = facts.session.kind === 'absent' ? 0 : facts.session.epoch
  reconciler?.reportSession({ kind: 'failed', epoch, reason, retry })
}
export function setBoostAllowance(allowance: AllowancePresentation): void { reconciler?.setAllowance(allowance) }
/** Personal: cloudHealth の変化。Commercial: relay availability(entry は account/quota なので触らない) */
export function reportEntryFact(entry: BoostEntry): void { reconciler?.reportEntry(entry) }

/**
 * Personal/BYOK: クラウド到達性(S32-2/S32-4)は入場証拠であると同時に、会議中は session の事実でもある。
 * 到達不能 → session 失敗(connection_failed, 自動回復)で端末内へ縮退し、回復 → session を引き直して boost_active へ戻る。
 * refresh() 直後の未判定(checking)は障害ではないので触らない(AP-94 #1)。
 */
export function reportPersonalCloudHealth(entry: BoostEntry, active: boolean): void {
  const machineNow = reconciler
  if (!machineNow) return
  machineNow.reportEntry(entry)
  if (entry.kind === 'checking') return
  const facts = machineNow.currentFacts()
  if (!active && facts.session.kind === 'ready') {
    machineNow.reportSession({ kind: 'failed', epoch: facts.session.epoch, reason: 'connection_failed', retry: 'automatic' })
  } else if (active && facts.session.kind === 'failed' && facts.session.reason === 'connection_failed') {
    machineNow.reportSession({ kind: 'absent' }) // 調停が boost_starting → start_session で引き直す
  }
}

// relay hook から
export function onRelayAttemptReady(activeEpoch: number): Promise<boolean> {
  const machineNow = machine()
  const facts = machineNow.currentFacts()
  if (facts.session.kind === 'absent') return Promise.resolve(false)
  if (languageRuntime && !languageRuntime.cloudReady(activeEpoch)) { settleCloudReady(false); return Promise.resolve(false) }
  commercialEdition?.managedLlm?.retryAvailability()
  machineNow.reportSession({ kind: 'ready', epoch: facts.session.epoch })
  return machineNow.settled(15_000).then(() => cloudEffectsCommitted())
}
export function onRelayAttemptFailed(activeEpoch: number, reason: CloudRelayUnavailableReason, retryable: boolean): void {
  languageRuntime?.cloudFailed(activeEpoch, reason === 'forbidden' ? 'forbidden' : reason, retryable)
}
export function onRelayLaneStopped(reason: CloudRelayUnavailableReason, retry: 'automatic' | 'none'): void {
  cancelMinutesRetry()
  reportSessionFailure(boostDegradedReasonForRelay(reason), retry)
  settleCloudReady(false)
}
export function onAccountInvalidated(): void {
  init?.simultaneousIntent.requestOff()
  machine().accountCleanupCompleted()
  machine().reportEntry({ kind: 'action_required', action: 'login' })
}
export function onAuthorityLossStarted(): void {
  machine().authorityLost(commercialEdition?.authorityGeneration?.() ?? Date.now())
}
export function onAccountCleanupFailed(): void {
  const facts = reconciler?.currentFacts()
  if (facts && facts.cleanup !== 'done') reconciler?.applyFact({ cleanup: 'retry_required' }, 'account_cleanup_failed')
}

/** Commercial 議事録(metered LLM)の失敗。lane 独立: 議事録だけの縮退は STT を止めない */
export function handleManagedLlmFailure(
  reason: 'minutes_unavailable' | 'quota_exhausted' | 'account_blocked' | 'provider_unavailable'
): void {
  if (reason === 'quota_exhausted' || reason === 'account_blocked') {
    // bundle 全体の authority 事実: relay の PCM/flush と送話を先に止める
    init?.simultaneousIntent.requestOff()
    relayNow()?.stopForExternalFailure(reason === 'quota_exhausted' ? 'quota_exhausted' : 'forbidden')
    if (speak.phaseNow() === 'live') void speak.stopLive().catch(() => undefined)
    else if (speak.phaseNow() !== 'idle') speak.cancel()
    if (reason === 'account_blocked') void languageRuntime?.deactivateCloudForLocal()
    reportSessionFailure(reason, reason === 'quota_exhausted' ? 'automatic' : 'none')
    publishSimultaneousRuntime('recovery_required')
    return
  }
  // 議事録 lane だけ: lane snapshot(minutes≠cloud)が D7b で部分縮退へ導く。有界に provider を引き直す
  reconciler?.applyFact({ minutesRetry: 'automatic' }, 'minutes-retry-armed')
  void listen.refreshMinutesProvider().catch(() => false).then(() => machine().kick('minutes'))
  scheduleMinutesRetry(0)
}
const MINUTES_RETRY_DELAYS = [2_000, 5_000, 15_000] as const
function scheduleMinutesRetry(attempt: number): void {
  cancelMinutesRetry()
  if (attempt >= MINUTES_RETRY_DELAYS.length) {
    // 予算を使い切った。自動回復中の見せ方(「再確認しています」)を続けず、利用者の操作待ちへ落とす
    reconciler?.applyFact({ minutesRetry: 'exhausted' }, 'minutes-retry-exhausted')
    return
  }
  minutesRetryTimer = setTimeout(() => {
    minutesRetryTimer = null
    void (async () => {
      if (processingSnapshot().kind !== 'boost_degraded') return
      commercialEdition?.managedLlm?.retryAvailability()
      const cloud = await listen.refreshMinutesProvider().catch(() => false)
      if (cloud) reconciler?.applyFact({ minutesRetry: 'automatic' }, 'minutes-recovered')
      machine().kick('minutes-retry')
      if (!cloud) scheduleMinutesRetry(attempt + 1)
    })()
  }, MINUTES_RETRY_DELAYS[attempt])
  minutesRetryTimer.unref?.()
}
function cancelMinutesRetry(): void {
  if (minutesRetryTimer) clearTimeout(minutesRetryTimer)
  minutesRetryTimer = null
}

// ---- command(IPC / 会議ライフサイクル) ----------------------------------------
/** IPC BOOST_ENTRY_CHECK: 利用者の再確認。意図は変えない */
export async function checkBoostEntry(): Promise<AppStatus> {
  machine().refreshEntry('user')
  await machine().settled(15_000)
  return listen.getStatus()
}
/** 起動時・hydration 後の自動再確認(対話的な再試行はしない) */
export async function refreshBoostEntry(): Promise<BoostEntry> {
  machine().refreshEntry('automatic')
  await machine().settled(15_000)
  const state = processingSnapshot()
  return state.kind === 'local' ? state.entry : { kind: 'ready', proofRevision: 'selected', checkedAt: new Date().toISOString() }
}
/** IPC MEETING_PROCESSING_MODE_SET */
export async function setMeetingProcessingMode(value: unknown): Promise<AppStatus> {
  if (value !== 'local' && value !== 'cloud') throw new Error('ipc_payload_invalid')
  const machineNow = machine()
  if (value === 'local') {
    machineNow.localPressed()
    await machineNow.settled(30_000)
    if (machineNow.currentFacts().cleanup === 'retry_required') throw new Error('processing_mode_transition_failed')
    return listen.getStatus()
  }
  machineNow.boostPressed({ confirmed: true })
  await machineNow.settled(30_000)
  const state = processingSnapshot()
  if (state.kind === 'local') {
    // 入場拒否: 理由は state.entry が持つ。renderer は status を読み直して導線へ振る
    const entry = state.entry
    throw new Error(entry.kind === 'action_required' ? `boost_${entry.action}_required` : 'boost_unavailable')
  }
  return listen.getStatus()
}
/** 会議開始(AudioRuntime.startListen)。Boost 選択済みなら fresh に再確認して起動する */
export async function meetingStartedForBoost(): Promise<void> {
  machine().meetingStarted(meetingScopeNow())
  await machine().settled(30_000)
}
/** 会議停止の afterStop / 認可失効。後始末の完了(または retry_required)まで待つ */
export async function restoreDefaultProcessingMode(
  cause: 'meeting_ended' | 'authority_lost' = 'meeting_ended'
): Promise<void> {
  const machineNow = machine()
  cancelMinutesRetry()
  if (cause === 'authority_lost') {
    onAuthorityLossStarted()
    await machineNow.settled(30_000)
    return
  }
  await machineNow.meetingEnded(meetingScope(currentGeneration() + 1, null))
  if (machineNow.currentFacts().cleanup === 'retry_required') throw new Error('processing_mode_transition_failed')
}
/** speak idle 境界・会議準備: 保留していた provider 切替を調停で拾う */
export function applyPendingProcessingMode(): void { reconciler?.kick('idle-boundary') }
export function startBoostRuntime(): void { machine().start() }
