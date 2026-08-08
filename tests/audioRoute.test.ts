import { describe, expect, it, vi } from 'vitest'
import { AudioRouteManager, type RouteOps } from '../src/main/speak/audioRoute'
import type { InterpreterOnResult } from '../src/main/audioSetup'

vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))

function fakeOps(): {
  ops: RouteOps
  onCalls: number[]
  offCalls: number[]
  gate: { resolveOn: () => void; resolveOff: () => void }
} {
  const onCalls: number[] = []
  const offCalls: number[] = []
  let seq = 0
  let onResolver: (() => void) | null = null
  let offResolver: (() => void) | null = null
  return {
    onCalls,
    offCalls,
    gate: {
      resolveOn: () => onResolver?.(),
      resolveOff: () => offResolver?.()
    },
    ops: {
      on: () => {
        onCalls.push(++seq)
        return new Promise<InterpreterOnResult>((resolve) => {
          onResolver = () => resolve({ ok: true, realMicName: 'Built-in Mic' })
        })
      },
      off: () => {
        offCalls.push(++seq)
        return new Promise<void>((resolve) => {
          offResolver = () => resolve()
        })
      },
      isBh16Now: async () => true
    }
  }
}

/** 即時解決するops(直列化・合流の回数だけを見る) */
function instantOps(): { ops: RouteOps; log: string[] } {
  const log: string[] = []
  return {
    log,
    ops: {
      on: async () => {
        log.push('on')
        return { ok: true, realMicName: 'Built-in Mic' }
      },
      off: async () => {
        log.push('off')
      },
      isBh16Now: async () => true
    }
  }
}

describe('S6-8(v4)/S6-11: AudioRouteManager(トランザクション+合流)', () => {
  it('enter→exitで on/off が各1回、順序どおり実行される', async () => {
    const { ops, log } = instantOps()
    const m = new AudioRouteManager(ops)
    const r = await m.enter()
    expect(r.ok).toBe(true)
    expect(r.realMicName).toBe('Built-in Mic')
    await m.exit()
    expect(log).toEqual(['on', 'off'])
  })

  it('既知レースの根治: exit(fire-and-forget)直後のenterは合流し、デバイス操作0回', async () => {
    const { ops, log } = instantOps()
    const m = new AudioRouteManager(ops)
    await m.enter()
    log.length = 0

    // 旧実装の事故経路: cancel()のexitが未完了のままstartLive()のenterが並走し
    // audio-state.jsonが消えてBH16固着した。v4はdesired-stateの合流で操作自体が消える
    void m.exit()
    const r = await m.enter()

    expect(r.ok).toBe(true)
    expect(log).toEqual([]) // on/offどちらも呼ばれない
  })

  it('ヘルパー実行中の割込みも直列化され、並走しない', async () => {
    const f = fakeOps()
    const m = new AudioRouteManager(f.ops)
    const entering = m.enter() // onが実行中のまま
    await new Promise((r) => setTimeout(r, 0))
    const exiting = m.exit() // 実行中には割り込めずキューに入る
    await new Promise((r) => setTimeout(r, 0))

    expect(f.onCalls).toHaveLength(1)
    expect(f.offCalls).toHaveLength(0) // onの完了前にoffが走らない

    f.gate.resolveOn()
    await entering
    await new Promise((r) => setTimeout(r, 0))
    expect(f.offCalls).toHaveLength(1)
    f.gate.resolveOff()
    await exiting
  })

  it('R10: ハングしたヘルパー実行はタイムアウトで失敗扱いになり、キューが死なない', async () => {
    const m = new AudioRouteManager(
      {
        on: () => new Promise<never>(() => {}), // 永遠に解決しない
        off: async () => {},
        isBh16Now: async () => true
      },
      50 // テスト用の短いタイムアウト
    )
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('タイムアウト')
    // キューは生きていて次の操作を受け付ける
    await m.exit()
  })

  it('enter失敗(BH16不在等)は ok:false を返し、currentはrealのまま', async () => {
    const m = new AudioRouteManager({
      on: async () => ({ ok: false, reason: 'BH16なし', realMicName: null }),
      off: async () => {},
      isBh16Now: async () => false
    })
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('BH16なし')
    // 失敗後のexitはデバイス操作を伴わない(currentはrealのまま)
    const before = m.deviceOps
    await m.exit()
    expect(m.deviceOps).toBe(before)
  })

  it('連打(enter/exit/enter/exit)でも最終desiredに収束し、操作は最小回数', async () => {
    const { ops, log } = instantOps()
    const m = new AudioRouteManager(ops)
    void m.enter()
    void m.exit()
    void m.enter()
    await m.exit()
    // 最初のapplyで最新desired(この時点の値)だけが適用され、途中の反転は合流する
    expect(log.length).toBeLessThanOrEqual(2)
    await m.releaseAll()
    expect(log.filter((op) => op === 'off').length).toBeLessThanOrEqual(log.filter((op) => op === 'on').length + 1)
  })

  it('S6-8(v5): 切替直後に外部へ奪い返されたら1回再適用し、それでも駄目ならok:false', async () => {
    let onCalls = 0
    let bh16Now = false
    const m = new AudioRouteManager({
      on: async () => {
        onCalls++
        bh16Now = onCalls >= 2 // 1回目は即座に奪い返される(Discordマイクテスト等)、2回目で定着
        return { ok: true, realMicName: 'Built-in Mic' }
      },
      off: async () => {},
      isBh16Now: async () => bh16Now
    })
    const r = await m.enter()
    expect(r.ok).toBe(true)
    expect(onCalls).toBe(2) // 照合失敗→再適用が働いた
    await m.exit()
  })

  it('S6-8(v5): 再適用しても奪い返され続ける場合はok:false+理由を返す', async () => {
    const m = new AudioRouteManager({
      on: async () => ({ ok: true, realMicName: 'Built-in Mic' }),
      off: async () => {},
      isBh16Now: async () => false // 常に奪い返されている
    })
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('取り消され')
  })
})
