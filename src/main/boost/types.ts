/**
 * Boost / クラウド処理の調停型状態機械 — 型(設計: docs/design/BOOST-RECONCILER-2026-09-17.md §3)。
 *
 * SSOT: 事実(BoostFacts)の正本は各 port、導出状態(MeetingProcessingState)の正本は reconciler が publish した
 * snapshot、それ以外に状態を持たない。edition 差(Personal/Commercial)は port の実装だけに閉じる(R14)。
 */
import type {
  AdmissionProof,
  AllowancePresentation,
  BoostDegradedReason,
  BoostEntry,
  CoreLaneSnapshot,
  MeetingProcessingState,
  MeetingScope,
  SimultaneousRuntime
} from '@shared/processingState'

export type BoostLeaveCause = Extract<MeetingProcessingState, { kind: 'boost_leaving' }>['cause']

/** 利用者の意図。command だけが変え、事実の変化で正規化される(normalizeIntent)。 */
export type BoostIntent =
  | { readonly kind: 'none' }
  | { readonly kind: 'requested'; readonly intentId: string; readonly confirmed: boolean }
  | { readonly kind: 'admitted'; readonly intentId: string; readonly proof: AdmissionProof }
  | { readonly kind: 'revoked'; readonly intentId: string | null; readonly cause: BoostLeaveCause }

/** cloud session(Personal: provider の cloud core 確立 / Commercial: relay attempt)の事実。 */
export type CloudSessionFact =
  | { readonly kind: 'absent' }
  | { readonly kind: 'starting'; readonly epoch: number }
  | { readonly kind: 'ready'; readonly epoch: number }
  | {
      readonly kind: 'failed'
      readonly epoch: number
      readonly reason: BoostDegradedReason
      /** port 側に自動再試行(timer / server recovered / cloudHealth probe)が有るか */
      readonly retry: 'automatic' | 'none'
    }

/** 離脱時の後始末(route 復元・同時通訳停止・cloud session 停止・provider Local 化)の事実。 */
export type CleanupFact = 'not_started' | 'running' | 'done' | 'retry_required'

export interface BoostFacts {
  readonly scope: MeetingScope
  readonly meeting: 'idle' | 'active' | 'ending'
  /** 正規化済みの入場証拠(root §4)。Personal は cloudHealth+credential、Commercial は account/quota から port が作る */
  readonly entry: BoostEntry
  /** resolve_entry 効果が飛行中か(checking を busy に投影する根拠) */
  readonly entryResolving: boolean
  readonly session: CloudSessionFact
  readonly lanes: CoreLaneSnapshot
  readonly providerMode: 'local' | 'cloud'
  /** provider 切替を許す境界(S20-1: 逐次通訳の idle 境界) */
  readonly speakIdle: boolean
  readonly simultaneous: Exclude<SimultaneousRuntime, 'hidden'>
  readonly cleanup: CleanupFact
  /**
   * 議事録 lane の自動再試行が尽きたか(AP-94 follow-up)。`automatic` の間は「再確認しています」、
   * `exhausted` なら利用者の操作待ちへ落とす。port(BoostRuntime)が retry の実行者なので port が持つ
   */
  readonly minutesRetry: 'automatic' | 'exhausted'
  /** Commercial の account authority epoch。変化は authority_lost として意図を失効させる */
  readonly accountEpoch: number
  /** boost_active の残量表示(Commercial の quota snapshot)。無ければ null */
  readonly allowance: AllowancePresentation
}

/** 差分から発行する効果。完了は必ず「事実の更新」として戻り、状態にはならない。 */
export type BoostEffect =
  /** trigger=user は利用者の明示操作(Keychain 再試行など対話的な再解決を許す)、automatic は起動・停止・再評価 */
  | { readonly kind: 'resolve_entry'; readonly trigger: 'user' | 'automatic' }
  | { readonly kind: 'apply_provider'; readonly mode: 'local' | 'cloud' }
  | { readonly kind: 'start_session'; readonly epoch: number }
  | { readonly kind: 'stop_session' }
  | { readonly kind: 'run_cleanup'; readonly cause: BoostLeaveCause }

export type BoostEffectKind = BoostEffect['kind']

/**
 * port 契約。非同期の結果は戻り値で reconciler へ返す(reconciler が事実へ写す)。
 * 例外は「失敗の事実」へ写す。port は状態を推測して publish してはならない。
 */
export interface BoostPorts {
  /** 入場証拠を最新化する(Personal: probe / Commercial: account+quota)。bounded。user のときだけ対話的な再試行を許す */
  resolveEntry(trigger: 'user' | 'automatic'): Promise<BoostEntry>
  /** provider を切り替える。完了時の実効モードを返す(切替できなければ現状を返す)。 */
  applyProvider(mode: 'local' | 'cloud'): Promise<'local' | 'cloud'>
  /**
   * cloud session を確立する。Personal は provider の cloud core が確立していれば即 ready。
   * Commercial は relay attempt を開始し、ready/failed は後続の事実(reportSession)で届く場合は 'pending' を返す。
   */
  startSession(epoch: number): Promise<CloudSessionFact>
  stopSession(): Promise<void>
  /** 離脱の後始末(route/同時通訳/cloud session/provider Local)。失敗は throw。 */
  runCleanup(cause: BoostLeaveCause): Promise<void>
  /** 同期の観測(pull)。導出のたびに読む */
  lanes(): CoreLaneSnapshot
  providerMode(): 'local' | 'cloud'
  speakIdle(): boolean
  /** 導出状態の唯一の公開口 */
  publish(state: MeetingProcessingState): void
  /** 観測: command/fact/effect の 1 行ジャーナル(任意) */
  journal?(entry: BoostJournalEntry): void
  now?(): string
}

export interface BoostJournalEntry {
  readonly at: string
  readonly cause: string
  readonly before: MeetingProcessingState['kind']
  readonly after: MeetingProcessingState['kind']
  readonly intent: BoostIntent['kind']
  readonly effects: readonly BoostEffectKind[]
}
