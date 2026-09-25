import { describe, expect, it } from 'vitest'
import { applyRouteHealth, applyRoutePath, type RouteHealthState } from '@shared/routeHealth'

/**
 * R11-2 / T81②: 経路ヘルス通知は**状態が変わったときだけ**出す。
 * 抑制が無いと逐次通訳のたびに同じ警告が鳴り、警告そのものが読まれなくなる。
 */
describe('T81② 経路ヘルス通知の重複抑制', () => {
  it('最初に到達不能を観測したら通知する', () => {
    expect(applyRouteHealth('unknown', false)).toEqual({ state: 'unreachable', notify: true })
  })

  it('到達不能が続く間は通知しない(通訳区間ごとの再鳴動を止める)', () => {
    expect(applyRouteHealth('unreachable', false)).toEqual({ state: 'unreachable', notify: false })
  })

  it('復旧したあとに再び落ちたら通知する(新しい事象として扱う)', () => {
    const recovered = applyRouteHealth('unreachable', true)
    expect(recovered).toEqual({ state: 'ok', notify: false })
    expect(applyRouteHealth(recovered.state, false)).toEqual({
      state: 'unreachable',
      notify: true
    })
  })

  it('到達できている限り、どの状態から来ても通知しない', () => {
    const states: RouteHealthState[] = ['unknown', 'ok', 'unreachable']
    for (const prev of states) {
      expect(applyRouteHealth(prev, true)).toEqual({ state: 'ok', notify: false })
    }
  })

  it('観測が続いても状態は必ず最新へ更新される(通知の有無と独立)', () => {
    // 通知しない遷移でも state を捨てると、復旧を見落として再通知できなくなる
    expect(applyRouteHealth('unreachable', true).state).toBe('ok')
    expect(applyRouteHealth('unreachable', false).state).toBe('unreachable')
  })
})

/**
 * S6-14(v3)/AP-125: 実際の読み手で判定すると悪い状態が 2 種類になる(生声の漏れ / AI 音声が届かない)。
 * 同じ悪い状態が続く間は黙り、別の悪い状態へ移ったら新しい事象として通知する。
 */
describe('S6-14(v3) 3 状態の経路通知', () => {
  it('生声の漏れへ落ちた瞬間に通知し、続く間は黙る', () => {
    expect(applyRoutePath('unknown', 'raw_mic')).toEqual({ state: 'raw_mic', notify: true })
    expect(applyRoutePath('raw_mic', 'raw_mic')).toEqual({ state: 'raw_mic', notify: false })
  })

  it('悪い状態の種類が変わったら通知する(漏れ→届かない、届かない→漏れ)', () => {
    expect(applyRoutePath('raw_mic', 'unreachable')).toEqual({ state: 'unreachable', notify: true })
    expect(applyRoutePath('unreachable', 'raw_mic')).toEqual({ state: 'raw_mic', notify: true })
  })

  it('ok ではどの状態から来ても通知しない', () => {
    const states: RouteHealthState[] = ['unknown', 'ok', 'unreachable', 'raw_mic']
    for (const prev of states) expect(applyRoutePath(prev, 'ok')).toEqual({ state: 'ok', notify: false })
  })

  it('v2 の 2 値判定は 3 状態の特殊形として同じ結果を返す', () => {
    const states: RouteHealthState[] = ['unknown', 'ok', 'unreachable', 'raw_mic']
    for (const prev of states) {
      expect(applyRouteHealth(prev, true)).toEqual(applyRoutePath(prev, 'ok'))
      expect(applyRouteHealth(prev, false)).toEqual(applyRoutePath(prev, 'unreachable'))
    }
  })
})
