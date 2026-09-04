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
      isVmicNow: async () => true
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
      isVmicNow: async () => true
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
    // audio-state.jsonが消えて仮想マイク固着した。v4はdesired-stateの合流で操作自体が消える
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
        isVmicNow: async () => true
      },
      50 // テスト用の短いタイムアウト
    )
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('タイムアウト')
    // キューは生きていて次の操作を受け付ける
    await m.exit()
  })

  it('enter失敗(仮想マイク不在等)は ok:false を返し、currentはrealのまま', async () => {
    const m = new AudioRouteManager({
      on: async () => ({ ok: false, reason: '仮想マイクなし', realMicName: null }),
      off: async () => {},
      isVmicNow: async () => false
    })
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toBe('仮想マイクなし')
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
    let vmicNow = false
    const m = new AudioRouteManager({
      on: async () => {
        onCalls++
        vmicNow = onCalls >= 2 // 1回目は即座に奪い返される(Discordマイクテスト等)、2回目で定着
        return { ok: true, realMicName: 'Built-in Mic' }
      },
      off: async () => {},
      isVmicNow: async () => vmicNow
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
      isVmicNow: async () => false // 常に奪い返されている
    })
    const r = await m.enter()
    expect(r.ok).toBe(false)
    expect(r.reason).toContain('取り消され')
  })
})

describe('S6-8(v6): AudioRouteManager(観測ベース再同期)', () => {
  it('offが失敗したらunknownとなり、次のexitで実状態を観測してoffを再実行する', async () => {
    let vmicNow = false
    let offCalls = 0
    const m = new AudioRouteManager({
      on: async () => {
        vmicNow = true
        return { ok: true, realMicName: 'Built-in Mic' }
      },
      off: async () => {
        offCalls++
        if (offCalls === 1) throw new Error('復元失敗')
        vmicNow = false
      },
      isVmicNow: async () => vmicNow
    })

    await m.enter()
    await expect(m.exit()).rejects.toThrow('audio_route_restore_unconfirmed')
    expect(offCalls).toBe(1)
    expect(vmicNow).toBe(true)

    await m.exit()
    expect(offCalls).toBe(2)
    expect(vmicNow).toBe(false)
  })

  it('onタイムアウト後の遅延完了でvmicになっても、次のexitが観測して復元する', async () => {
    let vmicNow = false
    let completeOn: (() => void) | undefined
    let offCalls = 0
    const m = new AudioRouteManager(
      {
        on: () =>
          new Promise<InterpreterOnResult>((resolve) => {
            completeOn = () => {
              vmicNow = true
              resolve({ ok: true, realMicName: 'Built-in Mic' })
            }
          }),
        off: async () => {
          offCalls++
          vmicNow = false
        },
        isVmicNow: async () => vmicNow
      },
      10
    )

    const result = await m.enter()
    expect(result.ok).toBe(false)
    expect(result.reason).toContain('タイムアウト')

    completeOn?.()
    await Promise.resolve()
    expect(vmicNow).toBe(true)

    await m.exit()
    expect(offCalls).toBe(1)
    expect(vmicNow).toBe(false)
  })

  it('P23/A-07: exitが戻った後の遅延ONを自動補償し、追加exitなしでrealへ戻す', async () => {
    let vmicNow = false
    let completeOn: (() => void) | undefined
    let offCalls = 0
    const m = new AudioRouteManager({
      on: () => new Promise<InterpreterOnResult>((resolve) => {
        completeOn = () => { vmicNow = true; resolve({ ok: true, realMicName: 'Built-in Mic' }) }
      }),
      off: async () => { offCalls++; vmicNow = false },
      isVmicNow: async () => vmicNow
    }, 10)

    await expect(m.enter()).resolves.toMatchObject({ ok: false })
    await m.exit()
    completeOn?.()
    await vi.waitFor(() => expect(offCalls).toBeGreaterThan(0))
    expect(vmicNow).toBe(false)
  })

  it('P23/A-07: old ONの遅延完了を補償後、new ON世代を再適用してvmicへ収束する', async () => {
    let vmicNow = false
    let onCalls = 0
    let offCalls = 0
    const resolvers: Array<() => void> = []
    const m = new AudioRouteManager({
      on: () => {
        onCalls++
        return new Promise<InterpreterOnResult>((resolve) => {
          resolvers.push(() => {
            vmicNow = true
            resolve({ ok: true, realMicName: 'Built-in Mic' })
          })
        })
      },
      off: async () => { offCalls++; vmicNow = false },
      isVmicNow: async () => vmicNow
    }, 100)

    await expect(m.enter()).resolves.toMatchObject({ ok: false })
    const newEnter = m.enter()
    await vi.waitFor(() => expect(onCalls).toBe(2))
    resolvers[1]()
    await expect(newEnter).resolves.toMatchObject({ ok: true })

    // The stale generation completes last. Its compensating OFF must not erase
    // the newer desired ON: it is followed by a fresh generation-owned ON.
    resolvers[0]()
    await vi.waitFor(() => expect(onCalls).toBe(3))
    expect(offCalls).toBeGreaterThanOrEqual(1)
    resolvers[2]()
    await vi.waitFor(() => expect(vmicNow).toBe(true))
    await m.releaseAll()
  })

  it('timed-out ONの同じ世代は遅延完了しても補償後に再入場しない', async () => {
    let vmicNow = false
    let onCalls = 0
    let completeOn: (() => void) | undefined
    const m = new AudioRouteManager({
      on: () => {
        onCalls++
        return new Promise<InterpreterOnResult>((resolve) => {
          completeOn = () => {
            vmicNow = true
            resolve({ ok: true, realMicName: 'Built-in Mic' })
          }
        })
      },
      off: async () => { vmicNow = false },
      isVmicNow: async () => vmicNow
    }, 10)

    await expect(m.enter()).resolves.toMatchObject({ ok: false })
    completeOn?.()
    await vi.waitFor(() => expect(vmicNow).toBe(false))
    expect(onCalls).toBe(1)
  })

  it("releaseAllはcurrent==='real'でもoffを発行する", async () => {
    let offCalls = 0
    const m = new AudioRouteManager({
      on: async () => ({ ok: true, realMicName: 'Built-in Mic' }),
      off: async () => {
        offCalls++
      },
      isVmicNow: async () => false
    })

    await m.releaseAll()
    expect(offCalls).toBe(1)
  })

  it('正常系enter→exit→enterはdeviceOps 3回の合流最適化を維持する', async () => {
    let vmicNow = false
    const log: string[] = []
    const m = new AudioRouteManager({
      on: async () => {
        log.push('on')
        vmicNow = true
        return { ok: true, realMicName: 'Built-in Mic' }
      },
      off: async () => {
        log.push('off')
        vmicNow = false
      },
      isVmicNow: async () => vmicNow
    })

    await m.enter()
    await m.exit()
    await m.enter()

    expect(log).toEqual(['on', 'off', 'on'])
    expect(m.deviceOps).toBe(3)
    await m.releaseAll()
  })
})
