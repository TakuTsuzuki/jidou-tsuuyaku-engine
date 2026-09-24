/**
 * 既定入力経路の不変条件(設計 [docs/design/AUDIO-ROUTE-RECONCILER-2026-09-18.md] §C RA-10〜16)。
 *
 * 純関数 `reduce` / `derive` に対する**述語**として書く。個々の遷移を 1 件ずつ並べるのではなく、
 * 到達可能な状態を機械的に列挙して全部に当てる(層1)。事故シナリオは ghost OS 側(層2)。
 */
import { describe, expect, it } from 'vitest'
import {
  derive, initialRouteState, reduce,
  type Effect, type Outcome, type Policy, type RouteState
} from '../src/main/audioRoute'
import type { AudioStatus } from '../src/main/audioPlan'

type Event = Parameters<typeof reduce>[1]

const NINJA = { uid: 'ninja', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
const MIC = { uid: 'mic', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 }
const TEAMS = { uid: 'teams', name: 'Microsoft Teams Audio', inputs: 1, outputs: 1 }

const policy: Policy = {
  maxEnterSets: 2,
  preferredPhysicalUID: null,
  findNinja: (status) => status.devices.find((d) => d.uid === NINJA.uid),
  isPhysical: (device) => device.inputs > 0 && device.uid !== NINJA.uid && device.uid !== TEAMS.uid
}

const status = (defaultInput: string, devices = [MIC, NINJA, TEAMS]): AudioStatus =>
  ({ defaultInput, defaultOutput: 'spk', devices })

const currentDevice = (s: RouteState): typeof MIC | undefined =>
  s.observed.value?.devices.find((d) => d.uid === s.observed.value!.defaultInput)

const physicalObserved = (s: RouteState): boolean => {
  const d = currentDevice(s)
  return !!d && policy.isPhysical(d)
}
const ninjaObserved = (s: RouteState): boolean => currentDevice(s)?.uid === NINJA.uid
/**
 * 「実効的に通訳を望んでいるか」。**開始に失敗した ON は復元側に属する**
 * (intent を裏で OFF へ書き換えず、失敗の事実から復元を導出するのが設計)。
 * 不変条件もこの導出後の意図で書く。
 */
const wantsOn = (s: RouteState): boolean => s.intent.mode === 'on' && s.budget.failure === null

/** 状態述語。到達可能な全状態で満たす */
function check(s: RouteState): string[] {
  const d = derive(s, policy)
  const errors: string[] = []
  // RA-10 効果は同時に 1 つまで。pending 中は新しい効果を出さない
  if (s.pending && d.effect !== null) errors.push('RA-10')
  // RA-11 「送出中」は仮想マイクを観測できたときだけ
  if (d.view.kind === 'active' && !(wantsOn(s) && s.journal.kind === 'open' &&
    s.pending === null && ninjaObserved(s))) errors.push('RA-11')
  // RA-12 「生声に戻った」は物理入力を観測できたときだけ
  if (d.view.kind === 'idle' && !(!wantsOn(s) && s.journal.kind === 'absent' &&
    s.pending === null && physicalObserved(s))) errors.push('RA-12')
  // RA-13 仮想マイクへ変える前に復元責務が永続化されている(write-ahead)
  if (d.effect?.kind === 'set-input' && s.journal.kind !== 'open') errors.push('RA-13')
  // RA-13b 保持者に渡す復元先は、永続化済みの責務と完全に同じ UID
  if (d.effect?.kind === 'set-input' && d.effect.purpose === 'enter' &&
    (s.journal.kind !== 'open' || d.effect.restoreUID !== s.journal.record.restoreUID)) errors.push('RA-13b')
  // RA-14(発行側)責務の解消は、いま開いている責務の ID を指してのみ出す
  if (d.effect?.kind === 'clear-journal' && !(!wantsOn(s) && physicalObserved(s) &&
    s.journal.kind === 'open' && d.effect.journalId === s.journal.record.id)) errors.push('RA-14')
  return errors
}

/** 遷移述語。責務の消失と「期限=終端」の取り違えを禁じる */
function checkTransition(before: RouteState, event: Event, after: RouteState): string[] {
  const errors: string[] = []
  // RA-15 期限到達で pending を落とさない(中止要求であって終端ではない)
  if (event.kind === 'tick' && before.pending && !after.pending) errors.push('RA-15')
  // RA-14 journal の open→absent は clear-journal の終端だけ
  if (before.journal.kind === 'open' && after.journal.kind === 'absent') {
    const cleared = before.pending?.effect.kind === 'clear-journal' &&
      event.kind === 'terminal' && event.outcome.kind === 'cleared' &&
      event.operationId === before.pending.id
    if (!cleared) errors.push('RA-14')
  }
  // RA-16 設定の成功応答を観測の代わりにしない(set の終端後は観測が無効化される)
  if (event.kind === 'terminal' && before.pending?.effect.kind === 'set-input' &&
    event.outcome.kind === 'set-terminal' && after.observed.value !== null) errors.push('RA-16')
  return errors
}

/** 効果に対して起こりうる終端(「失敗応答だが OS は変更済み」を必ず含める) */
function outcomes(effect: Effect): Outcome[] {
  const failed: Outcome = { kind: 'failed-terminal', reason: 'synthetic' }
  switch (effect.kind) {
    case 'recover':
      return [{ kind: 'recovered', journal: { kind: 'absent' } },
        { kind: 'recovered', journal: { kind: 'open', record: { version: 1, id: 'j', restoreUID: MIC.uid, restoreName: MIC.name } } },
        { kind: 'recovered', journal: { kind: 'corrupt', reason: 'synthetic' } }, failed]
    case 'observe':
      return [{ kind: 'observed', status: status(MIC.uid) }, { kind: 'observed', status: status(NINJA.uid) },
        { kind: 'observed', status: status(TEAMS.uid) }, { kind: 'observed', status: status(MIC.uid, [MIC]) }, failed]
    case 'save-journal': return [{ kind: 'saved' }, failed]
    case 'set-input': return [{ kind: 'set-terminal' }, failed]
    case 'clear-journal': return [{ kind: 'cleared' }, failed]
  }
}

describe('RA-10〜16 既定入力経路の不変条件(到達可能な全状態で評価する)', () => {
  it('BFS で到達する全状態が状態述語と遷移述語を満たす', () => {
    const start = initialRouteState(0, 1_000)
    const seen = new Set<string>()
    const queue: RouteState[] = [start]
    const key = (s: RouteState): string => JSON.stringify({
      i: s.intent, o: s.observed, j: s.journal,
      p: s.pending && { e: s.pending.effect, over: s.pending.overdue, r: s.pending.revision },
      b: { late: s.budget.now >= s.budget.deadline, a: s.budget.attempts, f: s.budget.failure }
    })
    const violations: Array<{ where: string; ids: string[] }> = []
    let explored = 0

    while (queue.length > 0 && explored < 20_000) {
      const state = queue.shift()!
      const id = key(state)
      if (seen.has(id)) continue
      seen.add(id)
      explored++

      const stateErrors = check(state)
      if (stateErrors.length > 0) violations.push({ where: id, ids: stateErrors })

      const events: Event[] = [
        { kind: 'request', intent: { id: 'on-1', mode: 'on', sessionId: 's1' }, now: state.budget.now, deadline: state.budget.now + 500 },
        { kind: 'request', intent: { id: 'off-1', mode: 'off', sessionId: null }, now: state.budget.now, deadline: state.budget.now + 500 },
        { kind: 'invalidate' },
        { kind: 'tick', now: state.budget.now + 600 }
      ]
      // 調停ループと同じ順序: derive の効果を issued にしてから、その終端を並べる
      const decision = derive(state, policy)
      if (decision.effect && !state.pending) {
        events.push({
          kind: 'issued',
          pending: { id: `op-${explored}`, requestId: state.intent.id, revision: state.observed.revision, deadline: state.budget.deadline, overdue: false, effect: decision.effect }
        })
      }
      if (state.pending) {
        for (const outcome of outcomes(state.pending.effect)) {
          events.push({ kind: 'terminal', operationId: state.pending.id, outcome })
        }
      }

      for (const event of events) {
        let next: RouteState
        try {
          next = reduce(state, event)
        } catch {
          continue // 契約違反(効果の二重発行など)は reduce が throw する。探索は続ける
        }
        const transitionErrors = checkTransition(state, event, next)
        if (transitionErrors.length > 0) violations.push({ where: `${id} --${event.kind}-->`, ids: transitionErrors })
        if (!seen.has(key(next))) queue.push(next)
      }
    }

    expect(explored).toBeGreaterThan(200) // 空振り探索でないこと
    expect(violations.slice(0, 5)).toEqual([])
  })

  it('他の仮想入力を観測しても「生声に戻った」と言わない(RA-12)', () => {
    const boot = initialRouteState(0, 1_000)
    const recovering = reduce(boot, {
      kind: 'issued',
      pending: { id: 'rec', requestId: boot.intent.id, revision: 0, deadline: 1_000, overdue: false, effect: { kind: 'recover' } }
    })
    const state = reduce(recovering, { kind: 'terminal', operationId: 'rec', outcome: { kind: 'recovered', journal: { kind: 'absent' } } })
    const withPending = reduce(state, {
      kind: 'issued',
      pending: { id: 'op', requestId: state.intent.id, revision: state.observed.revision, deadline: 1_000, overdue: false, effect: { kind: 'observe' } }
    })
    const observed = reduce(withPending, { kind: 'terminal', operationId: 'op', outcome: { kind: 'observed', status: status(TEAMS.uid) } })
    expect(derive(observed, policy).view).toEqual({ kind: 'fault', reason: 'audio_route_current_input_unsupported' })
  })
})
