/**
 * 既定入力経路の調停器(設計 §5)。main プロセスに 1 個だけ存在する。
 *
 * 順序は固定: reduce → derive → 購読者へ通知 → waiter を終端 → 効果を採番 →
 * **`issued` を reduce してから** port を開始 → terminal を必ず回収。
 *
 * この 1 本が「既定入力を変えられる唯一の経路」。起動回復・通常 OFF・会議終了・quit も
 * すべてここを通る。同じ効果に戻り方を 2 通り作らない(D1/D6)。
 */
import { derive, driftWaitMs, initialRouteState, reduce, type Decision, type Effect, type Event, type Intent, type Policy, type RequestId, type RouteState, type UID, type View } from './model'
import type { RoutePort } from './port'

export type { Budget, Effect, Intent, Journal, JournalRecord, Observation, Outcome, Pending, Policy, RouteState, View } from './model'
export { createRoutePort, defaultJournalPath, parseJournal } from './port'
export {
  derive, driftWaitMs, initialRouteState, reduce, selectPhysical, DRIFT_STREAK_RESET_MS, PRODUCT_DRIFT_BACKOFF_MS,
  PRODUCT_MAX_DRIFT_SETS
} from './model'

export type RouteResult =
  | { kind: 'ready'; requestId: RequestId; captureUID: UID; captureName: string }
  | { kind: 'restored'; requestId: RequestId; inputUID: UID }
  | { kind: 'superseded'; requestId: RequestId }
  | { kind: 'failed'; requestId: RequestId; reason: string }

export type RouteRequest =
  | { kind: 'on'; requestId: RequestId; sessionId: string; deadline: number }
  | { kind: 'off'; requestId: RequestId; deadline: number }

export interface RouteBoundary {
  request(input: RouteRequest): void
  /** 待機の期限切れは Route 処理の取消しではない。未終端の回収は続く */
  settled(requestId: RequestId, waitDeadline: number): Promise<RouteResult>
  snapshot(): View
  subscribe(listener: (view: View) => void): () => void
  /** 通訳成立中に外部奪取へ気づくための観測。停止で timer を落とす */
  dispose(): void
}

export interface RouteDeps {
  port: RoutePort
  policy: Policy
  now(): number
  /** active 中に既定入力を観測し直す周期。0 で無効 */
  activePollMs?: number
  /** 起動回復に許す時間 */
  bootWindowMs?: number
  /**
   * 効果 1 つに許す実行時間。開始区間の予算(`budget.deadline`)とは別で、
   * 成立後の周期観測にも毎回この時間を与える(予算が尽きた後の観測を期限切れで殺さない)。
   * 省略時は旧挙動(予算の期限をそのまま使う)
   */
  operationWindowMs?: number
  setTimer(fn: () => void, ms: number): { cancel(): void }
}

export function createRoute(deps: RouteDeps): RouteBoundary {
  let state: RouteState = initialRouteState(deps.now(), deps.bootWindowMs)
  let decision: Decision = derive(state, deps.policy)
  let sequence = 0
  let disposed = false
  const listeners = new Set<(view: View) => void>()
  const waiters = new Map<RequestId, Array<(result: RouteResult) => void>>()
  let deadlineTimer: { cancel(): void } | null = null
  let pollTimer: { cancel(): void } | null = null
  let running: { id: string; cancel(): void } | null = null

  const settleWaiters = (requestId: RequestId, result: RouteResult): void => {
    const list = waiters.get(requestId)
    if (!list) return
    waiters.delete(requestId)
    for (const resolve of list) resolve(result)
  }

  /** 表示(view)から、いま終端できる待機結果を決める。結果の作り方は 1 箇所だけ */
  const resultFor = (view: View): RouteResult | null => {
    switch (view.kind) {
      case 'active':
        return { kind: 'ready', requestId: view.requestId, captureUID: view.captureUID, captureName: view.captureName }
      case 'idle':
        return { kind: 'restored', requestId: state.intent.id, inputUID: view.inputUID }
      case 'fault':
        return { kind: 'failed', requestId: state.intent.id, reason: view.reason }
      default:
        return null
    }
  }

  const apply = (event: Event): void => {
    if (disposed) return
    state = reduce(state, event)
    decision = derive(state, deps.policy)
    // active の導出を ON 区間の成立として記録する(成立後の奪取だけを drift 予算で戻すため)
    if (decision.view.kind === 'active' && !state.budget.reached) {
      state = reduce(state, { kind: 'reached' })
      decision = derive(state, deps.policy)
    }
    const view = decision.view

    for (const listener of listeners) listener(view)

    const result = resultFor(view)
    if (result) settleWaiters(state.intent.id, result)

    scheduleTimers()
    issue()
  }

  const scheduleTimers = (): void => {
    deadlineTimer?.cancel()
    deadlineTimer = null
    pollTimer?.cancel()
    pollTimer = null
    if (disposed) return

    const pending = state.pending
    if (pending && !pending.overdue) {
      const wait = Math.max(0, pending.deadline - deps.now())
      deadlineTimer = deps.setTimer(() => {
        running?.cancel() // 中止要求。終端は別に回収する
        apply({ kind: 'tick', now: deps.now() })
      }, wait)
      return
    }
    if (!pending && state.budget.failure === null && state.intent.mode === 'on' &&
      decision.view.kind === 'active' && (deps.activePollMs ?? 0) > 0) {
      // 周期観測は時計も進める。成立後に奪われたら予算内でも戦わず external_drift を公開する(S6-8 e)
      pollTimer = deps.setTimer(() => apply({ kind: 'invalidate', now: deps.now() }), deps.activePollMs!)
      return
    }
    // 成立後の奪取を、立て続けの奪い合いのため間隔をあけて待っている(復旧中)。戻せる時刻に観測し直す
    if (!pending && state.budget.failure === null && state.intent.mode === 'on' && state.budget.reached &&
      decision.view.kind === 'recovering' && decision.effect === null) {
      const wait = Math.max(50, driftWaitMs({ ...state.budget, now: deps.now() }, deps.policy))
      pollTimer = deps.setTimer(() => apply({ kind: 'invalidate', now: deps.now() }), wait)
    }
  }

  const issue = (): void => {
    const effect: Effect | null = decision.effect
    if (!effect || state.pending || disposed) return
    const id = `op-${++sequence}`
    // 開始区間の収束は derive が予算で判定する。効果の実行期限は効果ごとに与える
    const deadline = deps.operationWindowMs === undefined
      ? state.budget.deadline
      : deps.now() + deps.operationWindowMs
    const pending = { id, requestId: state.intent.id, revision: state.observed.revision, deadline, overdue: false, effect }
    apply({ kind: 'issued', pending })
    const run = deps.port.start(effect, { operationId: id, deadline })
    running = { id, cancel: run.cancel }
    void run.terminal.then((outcome) => {
      if (running?.id === id) running = null
      apply({ kind: 'terminal', operationId: id, outcome })
    })
  }

  // 起動と同時に回復を始める(起動回復の別 API を作らない)
  issue()

  return {
    request(input) {
      const intent: Intent = input.kind === 'on'
        ? { id: input.requestId, mode: 'on', sessionId: input.sessionId }
        : { id: input.requestId, mode: 'off', sessionId: null }
      const previous = state.intent.id
      if (previous !== intent.id) settleWaiters(previous, { kind: 'superseded', requestId: previous })
      apply({ kind: 'request', intent, now: deps.now(), deadline: input.deadline })
    },

    settled(requestId, waitDeadline) {
      return new Promise<RouteResult>((resolve) => {
        if (state.intent.id !== requestId) return resolve({ kind: 'superseded', requestId })
        const immediate = resultFor(decision.view)
        if (immediate) return resolve(immediate)
        const list = waiters.get(requestId) ?? []
        list.push(resolve)
        waiters.set(requestId, list)
        const wait = Math.max(0, waitDeadline - deps.now())
        deps.setTimer(() => {
          // 待機の期限切れ。Route の処理は取り消さない
          if (waiters.get(requestId)?.includes(resolve)) {
            settleWaiters(requestId, { kind: 'failed', requestId, reason: 'audio_route_wait_timeout' })
          }
        }, wait)
      })
    },

    snapshot: () => decision.view,

    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },

    dispose() {
      disposed = true
      deps.port.dispose?.()
      deadlineTimer?.cancel()
      pollTimer?.cancel()
      for (const [requestId] of waiters) {
        settleWaiters(requestId, { kind: 'failed', requestId, reason: 'audio_route_disposed' })
      }
    }
  }
}
