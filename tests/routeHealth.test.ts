import { describe, expect, it } from 'vitest'
import { applyRouteHealth, type RouteHealthState } from '@shared/routeHealth'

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
