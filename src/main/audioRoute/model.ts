/**
 * 既定入力経路の純関数モデル(設計 [docs/design/AUDIO-ROUTE-RECONCILER-2026-09-18.md] §C)。
 *
 * 守る一行:
 *   通訳していないときは実マイクが相手に届き、通訳しているときは AI 音声だけが相手に届く。
 *   どちらでもない状態になったら、利用者にそう見える。
 *
 * 状態は 5 項目だけ。表示(`View`)は**すべて導出**で、別の可変状態として持たない。
 * `derive` は時計を読まず `budget.now` を使う。副作用は 1 度に 1 つだけ返す。
 */
import type { AudioDeviceInfo, AudioStatus } from '../audioPlan'

export type UID = string
export type RequestId = string
export type OperationId = string

export interface Intent {
  id: RequestId
  mode: 'on' | 'off'
  sessionId: string | null
}

/** 未解消の復元責務。仮想マイクへ変える**前**に永続化する(write-ahead) */
export interface JournalRecord {
  version: 1
  id: string
  restoreUID: UID
  restoreName: string
}

export type Journal =
  | { kind: 'unloaded' }
  | { kind: 'absent' }
  | { kind: 'open'; record: JournalRecord }
  | { kind: 'corrupt'; reason: string }

/** 観測。`revision` は「この観測より後に状態が変わったか」の判定に使う */
export interface Observation {
  revision: number
  value: AudioStatus | null
  /**
   * 観測時点で **自分の保持者が入力リースを持っていたか**。port が観測と同時に報告する。
   * `false` のときは既定入力が NinjaMic でも成立済みと見なさない(資格は TTL で消え、
   * 自分のリース無しに `active` を名乗る経路を作らない)。旧 port / 純粋モデル試験では `undefined`。
   */
  leaseHeld?: boolean
}

export type Failure =
  | { kind: 'enter'; reason: string }
  /** 自動継続では解決できない。明示再試行まで止める */
  | { kind: 'blocked'; reason: string }

export type Effect =
  | { kind: 'recover' }
  | { kind: 'observe' }
  | { kind: 'save-journal'; record: JournalRecord }
  /** `drift`: 成立後に外部へ奪われた既定入力を戻す再適用(開始予算ではなく drift 予算で数える) */
  | { kind: 'set-input'; target: UID; purpose: 'enter'; restoreUID: UID; drift?: true }
  | { kind: 'set-input'; target: UID; purpose: 'restore' }
  | { kind: 'clear-journal'; journalId: string }

export interface Pending {
  id: OperationId
  requestId: RequestId
  revision: number
  deadline: number
  /** 期限に達した。**終端ではない**ので pending からは外さない */
  overdue: boolean
  effect: Effect
}

/** 時刻・期限・開始区間の試行回数・失敗の事実。`failure` は表示の第二正本にしない */
export interface Budget {
  now: number
  deadline: number
  attempts: number
  failure: Failure | null
  /** この ON 区間で一度でも active に到達したか(成立後の奪取と開始失敗を区別する) */
  reached?: boolean
  /** この ON 区間で成立後の奪取を戻した回数 */
  driftSets?: number
  /** 直近に成立後の奪取を戻した時刻(立て続けの奪い合いで戻す間隔を広げるため) */
  lastDriftSetAt?: number
  /** 立て続けに戻した回数。`DRIFT_STREAK_RESET_MS` 以上あけば 0 から数え直す */
  driftStreak?: number
}

export interface RouteState {
  intent: Intent
  observed: Observation
  journal: Journal
  pending: Pending | null
  budget: Budget
}

export type Outcome =
  | { kind: 'recovered'; journal: Exclude<Journal, { kind: 'unloaded' }> }
  | { kind: 'observed'; status: AudioStatus; leaseHeld?: boolean }
  | { kind: 'saved' }
  | { kind: 'set-terminal' }
  | { kind: 'cleared' }
  | { kind: 'failed-terminal'; reason: string }

export type Event =
  | { kind: 'request'; intent: Intent; now: number; deadline: number }
  /** 観測を捨てる。`now` を伴う場合は時計も進める(周期観測で予算の経過を見失わないため) */
  | { kind: 'invalidate'; now?: number }
  | { kind: 'tick'; now: number }
  | { kind: 'issued'; pending: Pending }
  | { kind: 'terminal'; operationId: OperationId; outcome: Outcome }
  /** 調停器が active を導出した。ON 区間の成立を budget に記録する */
  | { kind: 'reached' }

export type View =
  | { kind: 'recovering' }
  | { kind: 'preparing' }
  | { kind: 'restoring'; failure: string | null }
  | { kind: 'uncertain'; operationId: OperationId }
  | { kind: 'active'; requestId: RequestId; sessionId: string; captureUID: UID; captureName: string }
  | { kind: 'idle'; inputUID: UID }
  | { kind: 'fault'; reason: string }

export interface Decision {
  view: View
  effect: Effect | null
}

/**
 * AP-114 → owner 裁定 2026-09-30(AP-134): 通訳成立後の外部奪取(Bluetooth の入力再割当て等)は、
 * 同時通訳が ON の間は上限なしで仮想マイクへ戻し続ける。旧値 5 は「6 回目で同時通訳を止める」=
 * 長い会議で途中停止する原因だった。戦い続ける負荷は `PRODUCT_DRIFT_BACKOFF_MS` の間隔で抑える
 */
export const PRODUCT_MAX_DRIFT_SETS = Number.POSITIVE_INFINITY

/**
 * 立て続けの奪い合いで、n 回目(0 始まり)の戻しの前にあける最短間隔。最後の値で頭打ち。
 * 散発的な奪取(前回から `DRIFT_STREAK_RESET_MS` 以上)は、次の周期観測ですぐ戻す
 */
export const PRODUCT_DRIFT_BACKOFF_MS: readonly number[] = [0, 2_000, 4_000, 10_000]

/** この時間奪われなければ、奪い合いは収まったとみなして間隔を最短へ戻す */
export const DRIFT_STREAK_RESET_MS = 30_000

/** 成立後の奪取を、いま戻してよいか。まだなら戻せるまでの残り時間(ms)。0 はすぐ戻してよい */
export function driftWaitMs(budget: Budget, policy: Pick<Policy, 'driftBackoffMs'>): number {
  const backoff = policy.driftBackoffMs ?? []
  if (budget.lastDriftSetAt === undefined || backoff.length === 0) return 0
  const since = budget.now - budget.lastDriftSetAt
  if (since >= DRIFT_STREAK_RESET_MS) return 0
  const gap = backoff[Math.min(budget.driftStreak ?? 0, backoff.length - 1)] ?? 0
  return Math.max(0, gap - since)
}

export interface Policy {
  /** 開始区間で許す set-default-input の回数。奪い返しへの有限な再適用 */
  maxEnterSets: number
  /**
   * 成立後(active)に外部へ奪われた既定入力を、同じ ON 区間で仮想マイクへ戻してよい回数。
   * 省略・0 は戻さず `external_drift` を公開する。区間をまたいで予算を持ち越さない。
   */
  maxDriftSets?: number
  /** 立て続けの奪い合いで戻す間隔(`PRODUCT_DRIFT_BACKOFF_MS`)。省略時は毎回すぐ戻す */
  driftBackoffMs?: readonly number[]
  /** 製品設定の優先実マイク(あれば復元先の第 2 候補) */
  preferredPhysicalUID: UID | null
  findNinja(status: AudioStatus): AudioDeviceInfo | undefined
  isPhysical(device: AudioDeviceInfo): boolean
}

/**
 * 起動直後の状態。intent は OFF、journal は未読。
 * `bootWindowMs` は起動回復に許す時間。0 にすると回復が始まる前に期限切れになる。
 */
export const initialRouteState = (now: number, bootWindowMs = 10_000): RouteState => ({
  intent: { id: 'boot', mode: 'off', sessionId: null },
  observed: { revision: 0, value: null },
  journal: { kind: 'unloaded' },
  pending: null,
  budget: { now, deadline: now + bootWindowMs, attempts: 0, failure: null }
})

const invalidate = (s: RouteState): RouteState => ({
  ...s,
  observed: { revision: s.observed.revision + 1, value: null }
})

const fail = (s: RouteState, failure: Failure): RouteState => ({
  ...s,
  budget: { ...s.budget, failure }
})

export function reduce(s: RouteState, e: Event): RouteState {
  switch (e.kind) {
    case 'request': {
      if (e.intent.id === s.intent.id) return s
      // 同じ live 区間内の ON 再要求で予算を作り直さない(奪い合いの無限戦争を防ぐ)
      const sameOnInterval =
        e.intent.mode === 'on' && s.intent.mode === 'on' && e.intent.sessionId === s.intent.sessionId
      return invalidate({
        ...s,
        intent: e.intent,
        budget: sameOnInterval
          ? { ...s.budget, now: e.now }
          : { now: e.now, deadline: e.deadline, attempts: 0, failure: null, reached: false, driftSets: 0 }
      })
    }

    case 'invalidate':
      return invalidate(e.now === undefined ? s : { ...s, budget: { ...s.budget, now: e.now } })

    case 'tick': {
      const withNow: RouteState = { ...s, budget: { ...s.budget, now: e.now } }
      const pending = withNow.pending
      if (!pending || pending.overdue || e.now < pending.deadline) return withNow
      const overdue: RouteState = { ...withNow, pending: { ...pending, overdue: true } }
      // 旧要求の期限超過で、新しい要求を失敗へ書き換えない
      return pending.requestId === overdue.intent.id && overdue.intent.mode === 'on'
        ? fail(overdue, { kind: 'enter', reason: 'audio_route_operation_timeout' })
        : overdue
    }

    case 'issued': {
      if (s.pending) throw new Error('audio_route_effect_overlap')
      const effect = e.pending.effect
      const isEnterSet = effect.kind === 'set-input' && effect.purpose === 'enter'
      const isDriftSet = isEnterSet && effect.drift === true
      return {
        ...s,
        pending: e.pending,
        budget: {
          ...s.budget,
          attempts: isEnterSet && !isDriftSet ? s.budget.attempts + 1 : s.budget.attempts,
          driftSets: isDriftSet ? (s.budget.driftSets ?? 0) + 1 : s.budget.driftSets,
          lastDriftSetAt: isDriftSet ? s.budget.now : s.budget.lastDriftSetAt,
          driftStreak: !isDriftSet ? s.budget.driftStreak
            : s.budget.lastDriftSetAt !== undefined && s.budget.now - s.budget.lastDriftSetAt < DRIFT_STREAK_RESET_MS
              ? (s.budget.driftStreak ?? 0) + 1
              : 1
        }
      }
    }

    case 'reached':
      return s.budget.reached ? s : { ...s, budget: { ...s.budget, reached: true } }

    case 'terminal': {
      const p = s.pending
      if (!p || p.id !== e.operationId) return s // stale。現在状態へ適用しない
      const next: RouteState = { ...s, pending: null }
      const o = e.outcome

      if (o.kind === 'failed-terminal') {
        const invalidated = invalidate(next)
        // SIGKILL で中断した set は「失敗」ではなく「終端不明」。port が猶予をおいて返すので、
        // ここでは観測をやり直すだけにする(同じ ON 要求の enter だけは開始失敗として数える)
        if (o.reason === 'audio_route_helper_killed_unsettled') {
          const ownEnter = p.requestId === invalidated.intent.id &&
            p.effect.kind === 'set-input' && p.effect.purpose === 'enter'
          return ownEnter ? fail(invalidated, { kind: 'enter', reason: o.reason }) : invalidated
        }
        // 永続化・観測・復元・回復の失敗は要求世代に関係なく重大
        const blocks =
          p.effect.kind !== 'set-input' || p.effect.purpose === 'restore'
        if (blocks) return fail(invalidated, { kind: 'blocked', reason: o.reason })
        // 旧 ON の失敗は、新しい ON/OFF を失敗へ書き換えない
        if (p.requestId !== invalidated.intent.id) return invalidated
        return fail(invalidated, { kind: 'enter', reason: o.reason })
      }

      switch (o.kind) {
        case 'recovered':
          return { ...invalidate(next), journal: o.journal }
        case 'observed':
          // 観測中に要求変更・外部通知があれば古い観測を捨てる
          if (p.revision !== next.observed.revision) return next
          return { ...next, observed: { ...next.observed, value: o.status, leaseHeld: o.leaseHeld } }
        case 'saved':
          if (p.effect.kind !== 'save-journal') throw new Error('audio_route_outcome_mismatch')
          return { ...next, journal: { kind: 'open', record: p.effect.record } }
        case 'set-terminal':
          // 設定の成功応答は観測ではない(C5/D5)
          return invalidate(next)
        case 'cleared': {
          if (p.effect.kind !== 'clear-journal') throw new Error('audio_route_outcome_mismatch')
          const open = next.journal.kind === 'open' && next.journal.record.id === p.effect.journalId
          return open ? { ...next, journal: { kind: 'absent' } } : next
        }
      }
    }
  }
}

/**
 * 復元先の選択(C3)。**候補を返すことと、その場で変更してよいことは別**。
 * 現在入力が他の仮想入力・不明のときは `derive` が変更を止める。
 */
export function selectPhysical(
  status: AudioStatus,
  journal: Journal,
  policy: Policy
): AudioDeviceInfo | undefined {
  const physical = status.devices.filter((d) => policy.isPhysical(d))
  const current = physical.find((d) => d.uid === status.defaultInput)
  if (current) return current // 利用者が選び直した先を尊重する
  const saved = journal.kind === 'open'
    ? physical.find((d) => d.uid === journal.record.restoreUID)
    : undefined
  if (saved) return saved
  const preferred = physical.find((d) => d.uid === policy.preferredPhysicalUID)
  if (preferred) return preferred
  // 一覧順が変わるたびに fallback 先が動かないよう UID で固定する
  return [...physical].sort((a, b) => (a.uid < b.uid ? -1 : a.uid > b.uid ? 1 : 0))[0]
}

export function derive(s: RouteState, p: Policy): Decision {
  const result = (view: View, effect: Effect | null = null): Decision => ({ view, effect })
  const fault = (reason: string): Decision => result({ kind: 'fault', reason })

  const failure = s.budget.failure
  const wantsOn = s.intent.mode === 'on' && failure === null
  const moving: View = wantsOn
    ? { kind: 'preparing' }
    : { kind: 'restoring', failure: failure?.reason ?? null }

  // 1. 未終端効果が最優先。新しい効果は絶対に出さない(D3)
  if (s.pending) {
    if (s.pending.overdue) return result({ kind: 'uncertain', operationId: s.pending.id })
    return result(s.pending.effect.kind === 'recover' ? { kind: 'recovering' } : moving)
  }

  // 2. 自動継続では解決しない
  if (failure?.kind === 'blocked') return fault(failure.reason)

  // 3. 起動回復(journal 読み + 旧 helper の終端確認)
  if (s.journal.kind === 'unloaded') return result({ kind: 'recovering' }, { kind: 'recover' })

  // 4. 実観測。キャッシュの仮初期値で合流しない(C1)
  const status = s.observed.value
  if (!status) return result(moving, { kind: 'observe' })

  const current = status.devices.find((d) => d.uid === status.defaultInput)
  const ninja = p.findNinja(status)
  const onPhysical = !!current && p.isPhysical(current)
  const onNinja = !!ninja && status.defaultInput === ninja.uid
  const target = selectPhysical(status, s.journal, p)

  // 5. 不明入力・他の仮想入力を「実マイクへ戻った」に丸めない(C3)
  if (!onPhysical && !onNinja) return fault('audio_route_current_input_unsupported')

  // 6. 壊れた journal を「保存なし」と同じに扱わない(C2)
  if (s.journal.kind === 'corrupt') return fault('audio_route_journal_corrupt')

  // 7. 非通訳経路。既に物理入力ならその選択を尊重する
  if (!wantsOn && onPhysical) {
    if (s.journal.kind === 'open') {
      return result(moving, { kind: 'clear-journal', journalId: s.journal.record.id })
    }
    return failure ? fault(failure.reason) : result({ kind: 'idle', inputUID: current!.uid })
  }

  // 8. ここから先は開始、または仮想マイクからの復元。物理候補が要る
  if (!target) return fault('audio_route_no_physical_input')
  if (wantsOn && !ninja) return fault('audio_route_no_ninja_input')

  // 9. 成立済み ON。active 中に開始期限は適用しない。
  //    ただし自分のリース無し(leaseHeld=false)で NinjaMic が既定でも成立とは呼ばない(資格は消える)
  if (wantsOn && onNinja && s.journal.kind === 'open' && s.observed.leaseHeld !== false) {
    return result({
      kind: 'active',
      requestId: s.intent.id,
      sessionId: s.intent.sessionId ?? s.intent.id,
      captureUID: target.uid,
      captureName: target.name
    })
  }

  // 10. 収束していない操作に期限を適用する。
  //     成立後に物理入力へ奪われた場合は、ON 区間ごとの有限な drift 予算の内だけ仮想マイクへ戻す
  //     (通訳中に生声を相手へ届けない)。予算を使い切ったら戦い続けず未成立として公開する(C6)
  if (s.budget.now >= s.budget.deadline) {
    const drifted = wantsOn && s.journal.kind === 'open' && !onNinja
    if (drifted && s.budget.reached && onPhysical && ninja && s.journal.kind === 'open' &&
      (s.budget.driftSets ?? 0) < (p.maxDriftSets ?? 0)) {
      // 立て続けの奪い合いでは間隔をあける。待つ間は「復旧中」(通訳は止めない)。再観測は index が予約する
      if (driftWaitMs(s.budget, p) > 0) return result({ kind: 'recovering' })
      // 奪取先の物理マイクを復元先として覚え直してから戻す(利用者が選び直した先を OFF で尊重する)
      if (s.journal.record.restoreUID !== current!.uid) {
        return result(moving, {
          kind: 'save-journal',
          record: { ...s.journal.record, restoreUID: current!.uid, restoreName: current!.name }
        })
      }
      return result(moving, {
        kind: 'set-input', target: ninja.uid, purpose: 'enter', restoreUID: s.journal.record.restoreUID, drift: true
      })
    }
    return fault(drifted ? 'audio_route_external_drift' : 'audio_route_deadline_exceeded')
  }

  // 11. 変更の前に責務を永続化する。既に仮想マイクでも欠損を補う(C2/D2)
  if (s.journal.kind === 'absent') {
    return result(moving, {
      kind: 'save-journal',
      record: { version: 1, id: s.intent.id, restoreUID: target.uid, restoreName: target.name }
    })
  }

  // 12. OFF、または失敗した ON の後始末
  if (!wantsOn) {
    return result(moving, { kind: 'set-input', target: target.uid, purpose: 'restore' })
  }

  // 13. ON。予算は区間内で共有する
  if (s.budget.attempts >= p.maxEnterSets) return fault('audio_route_enter_exhausted')
  return result(moving, {
    kind: 'set-input', target: ninja!.uid, purpose: 'enter', restoreUID: s.journal.record.restoreUID
  })
}
