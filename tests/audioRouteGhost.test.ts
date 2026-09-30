/**
 * 既定入力経路の事故シナリオ(設計 [docs/design/AUDIO-ROUTE-RECONCILER-2026-09-18.md] §3)。
 *
 * 1 テスト = 1 つの利用者から見える事故。検査するのは **ghost OS の状態履歴**と
 * **呼出し側が実際に受け取った結果**だけで、helper の呼び出し回数・内部カウンタは見ない。
 * fake の境界は execFile / ファイル / 時計なので、`interpreterOn/Off` と `planInterpreter*` は
 * 本物が動く(RouteOps を差し替えると早期 return と journal 欠陥を試験台が隠してしまう)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Ghost, NINJA, OTHER_PHYSICAL, OTHER_VIRTUAL, PHYSICAL, SPEAKER, ghostExecFile, ghostFs
} from './helpers/ghostAudioOs'

const h = vi.hoisted(() => ({ ghost: null as unknown as InstanceType<typeof import('./helpers/ghostAudioOs').Ghost> }))

vi.mock('electron', () => ({ app: { getPath: () => '/ghost-user-data' }, dialog: {} }))
vi.mock('../src/main/paths', () => ({ appRoot: '/ghost-app' }))
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
vi.mock('node:child_process', async () => {
  const { ghostExecFile: makeExec, ghostSpawn: makeSpawn } = await import('./helpers/ghostAudioOs')
  return { execFile: makeExec(() => h.ghost), spawn: makeSpawn(() => h.ghost) }
})
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const { ghostFs: make } = await import('./helpers/ghostAudioOs')
  const patched = make(() => h.ghost, real)
  return { ...patched, default: patched }
})

import { findVirtualMic } from '../src/main/audioPlan'
import {
  createRoute, createRoutePort, PRODUCT_DRIFT_BACKOFF_MS, PRODUCT_MAX_DRIFT_SETS, type RouteBoundary
} from '../src/main/audioRoute'
import { isPhysicalCaptureDevice } from '../src/shared/micResolve'
import { VIRTUAL_MIC_CANDIDATES } from '../src/shared/virtualMic'

/** 呼出し側が実際に受け取った結果の履歴。「一度成功と返した」ことを検査するために使う */
type CallerEvent = { at: number; kind: 'ready' | 'failed' | 'restored' | 'superseded'; detail?: string; onVmic: boolean; onPhysical: boolean }

let ghost: Ghost
let route: RouteBoundary
let caller: CallerEvent[]
let requestSeq = 0

const OP_WINDOW_MS = 300

const newRoute = (maxDriftSets?: number, driftBackoffMs?: readonly number[]): RouteBoundary =>
  createRoute({
    port: createRoutePort({
      helperPath: '/ghost-app/vendor/bin/audio-setup',
      journalPath: '/ghost-user-data/audio-state.json',
      now: () => ghost.now
    }),
    policy: {
      maxEnterSets: 3,
      maxDriftSets,
      driftBackoffMs,
      preferredPhysicalUID: null,
      findNinja: (status) => findVirtualMic(status),
      isPhysical: (device) => isPhysicalCaptureDevice(device, VIRTUAL_MIC_CANDIDATES)
    },
    now: () => ghost.now,
    activePollMs: 2_000,
    operationWindowMs: OP_WINDOW_MS,
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms)
      return { cancel: () => clearTimeout(timer) }
    }
  })

const record = (result: { kind: string; reason?: string }): void => {
  const kind = result.kind === 'ready' ? 'ready'
    : result.kind === 'restored' ? 'restored'
      : result.kind === 'superseded' ? 'superseded' : 'failed'
  caller.push({ at: ghost.now, kind: kind as CallerEvent['kind'], detail: result.reason,
    onVmic: ghost.onVirtualMic(), onPhysical: ghost.onPhysicalInput() })
}

/**
 * enter/exit は**待たずに開始する**。helper の応答は ghost の時計でしか進まないので、
 * 呼出し側を await してから時間を進めると必ず deadlock する(試験台の最初の欠陥がこれだった)。
 */
const startEnter = (): Promise<void> => {
  const requestId = `on-${++requestSeq}`
  route.request({ kind: 'on', requestId, sessionId: `sess-${requestSeq}`, deadline: ghost.now + OP_WINDOW_MS })
  return route.settled(requestId, ghost.now + OP_WINDOW_MS).then(record)
}

const startExit = (): Promise<void> => {
  const requestId = `off-${++requestSeq}`
  route.request({ kind: 'off', requestId, deadline: ghost.now + OP_WINDOW_MS })
  return route.settled(requestId, ghost.now + OP_WINDOW_MS).then(record)
}

/** 開始してから ghost の時計を進める(既定は全 helper が応答しきる長さ) */
const enter = async (ms = 60): Promise<void> => { void startEnter(); await ghost.advance(ms) }
const exit = async (ms = 60): Promise<void> => { void startExit(); await ghost.advance(ms) }

/** 呼出し側へ「生声へ戻った」と返したか */
const toldRestored = (): boolean => caller.some((e) => e.kind === 'restored')
const toldReady = (): boolean => caller.some((e) => e.kind === 'ready')

beforeEach(() => {
  vi.useFakeTimers()
  ghost = new Ghost()
  h.ghost = ghost
  caller = []
  requestSeq = 0
  route = newRoute()
})

afterEach(() => {
  // teardown で復元処理を走らせて不具合を修復してから assert しない(試験台の自己規律)
  route.dispose()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('試験台の自己検査', () => {
  it('set と観測が同じ defaultInput を共有する', async () => {
    await ghost.advance(20)
    expect(route.snapshot()).toMatchObject({ kind: 'idle', inputUID: PHYSICAL.uid })
    ghost.externalWrite(NINJA.uid)
    await exit()
    expect(ghost.defaultInput).toBe(PHYSICAL.uid) // 観測が set と同じ値を見ている
  })

  it('応答の成否と OS への適用を別々に表現できる', async () => {
    // 実地の P2: set は成立したのに helper が失敗を返す
    ghost.planNextSet({ appliesAfterMs: 1, respondsAfterMs: 5, reportOk: false })
    await enter()
    const first = ghost.operations[0]
    expect(first.applied).toBe(true) // OS は変わった
    expect(first.reportOk).toBe(false) // 応答は失敗だった
  })

  it('期限で中止された helper は、以後 OS を変えられない', async () => {
    ghost.planNextSet({ appliesAfterMs: 400, respondsAfterMs: 400, exitsAfterMs: 400 })
    await enter(320) // 操作期限 300ms を超える
    expect(ghost.operations[0].appliesAt).toBeNull() // 成立前に殺された
    await ghost.advance(300)
    expect(ghost.inputHistory.some((e) => e.uid === NINJA.uid)).toBe(false)
  })

  it('外部変更は Route の直列キューと無関係に起きる', async () => {
    ghost.externalWrite(OTHER_PHYSICAL.uid, 'bluetooth')
    expect(ghost.inputHistory.at(-1)).toMatchObject({ uid: OTHER_PHYSICAL.uid, by: 'bluetooth' })
  })
})

describe('3.1 基本経路 / P1 / P2', () => {
  it('T01 正常 ON → OFF のあと生声が戻る', async () => {
    await enter()
    await ghost.advance(10)
    expect(ghost.onVirtualMic()).toBe(true)
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
    expect(toldRestored()).toBe(true)
  })

  it('T02 起動時から既定が仮想マイクでも、OFF で物理入力へ戻る', async () => {
    ghost.externalWrite(NINJA.uid, 'leftover')
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
  })

  it('T03 起動時から仮想マイクのまま ON → OFF しても固着しない', async () => {
    ghost.externalWrite(NINJA.uid, 'leftover')
    await enter()
    await ghost.advance(10)
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(toldRestored()).toBe(true)
  })

  it('T04 残留 journal があるとき通常 OFF が復元する', async () => {
    ghost.externalWrite(NINJA.uid, 'leftover')
    ghost.journalFile = JSON.stringify({ prevInput: PHYSICAL.uid, realMicName: PHYSICAL.name })
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })

  it('T05 仮想マイク未導入なら開始せず、物理入力を維持する', async () => {
    ghost.devices = [SPEAKER, PHYSICAL]
    await enter()
    await ghost.advance(10)
    expect(toldReady()).toBe(false)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })

  it('T07 設定応答が失敗でも、実デバイスが変わっていたら物理入力へ戻す', async () => {
    // 実地: set-default-input は成立したのに helper が失敗を返す(P2 の素)
    ghost.planNextSet({ appliesAfterMs: 1, reportOk: false })
    await enter()
    expect(ghost.inputHistory.some((e) => e.uid === NINJA.uid)).toBe(true) // 一度は仮想マイクになった
    expect(toldReady()).toBe(false) // 失敗応答を成功に丸めない
    await exit()
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })

  it('T08 奪い返しと遅い適用が重なっても、ready は実デバイスが仮想マイクのときだけ返す(P2)', async () => {
    // 1 回目: 設定成立 → 直後に BT が奪い返す。再適用: 成立が遅れ、照合時点ではまだ物理
    ghost.planSets([{}, { appliesAfterMs: 100 }])
    ghost.stealAfterApply = 1
    await enter(400)
    for (const event of caller) {
      if (event.kind === 'ready') expect(event.onVmic).toBe(true)
    }
    await exit()
    await ghost.advance(200)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })

  it('T09 既定入力を観測できないのに「通訳準備完了」を返さない', async () => {
    ghost.observeFails = true
    await enter()
    expect(toldReady()).toBe(false)
  })

  it('T10 journal が外部から消えても、OFF は no-op を成功と呼ばない', async () => {
    await enter()
    await ghost.advance(10)
    expect(ghost.onVirtualMic()).toBe(true)
    ghost.journalFile = null // 外部削除
    await exit()
    await ghost.advance(10)
    const stuckOnVirtual = ghost.onVirtualMic()
    expect(stuckOnVirtual && toldRestored()).toBe(false)
  })
})

describe('3.2 復元先 / journal', () => {
  it('T11 復元先の BT が消えていたら、別の物理入力へ復元する', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_PHYSICAL, NINJA]
    await enter()
    await ghost.advance(10)
    ghost.devices = ghost.devices.filter((d) => d.uid !== PHYSICAL.uid) // BT 切断
    await exit()
    await ghost.advance(10)
    expect(ghost.defaultInput).toBe(OTHER_PHYSICAL.uid)
    expect(ghost.journalFile).toBeNull()
  })

  it('T12 物理入力が 1 つも無いなら復元成功を返さず、責務を残す', async () => {
    await enter()
    await ghost.advance(10)
    ghost.devices = [SPEAKER, NINJA]
    await exit()
    await ghost.advance(10)
    expect(toldRestored()).toBe(false)
    expect(ghost.journalFile).not.toBeNull()
  })

  it('T13 利用者が別の物理マイクへ手動変更していたら、勝手に元へ戻さない', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_PHYSICAL, NINJA]
    await enter()
    await ghost.advance(10)
    ghost.externalWrite(OTHER_PHYSICAL.uid, 'user-system-settings')
    await exit()
    await ghost.advance(10)
    expect(ghost.defaultInput).toBe(OTHER_PHYSICAL.uid)
  })

  it('T14 他の仮想入力を「実マイクへ戻った」と誤認しない', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_VIRTUAL, NINJA]
    await enter()
    await ghost.advance(10)
    ghost.devices = ghost.devices.filter((d) => d.uid !== PHYSICAL.uid)
    ghost.externalWrite(OTHER_VIRTUAL.uid, 'external')
    await exit()
    await ghost.advance(10)
    const stuckOnVirtual = ghost.defaultInput === OTHER_VIRTUAL.uid
    expect(stuckOnVirtual && toldRestored()).toBe(false)
  })

  it('T15 保存した UID が入力デバイスでなくなっていたら、そこへ復元しない', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_PHYSICAL, NINJA]
    await enter()
    await ghost.advance(10)
    // P が出力専用デバイスとして再登場する(同じ UID、入力 0)
    ghost.devices = ghost.devices.map((d) => (d.uid === PHYSICAL.uid ? { ...d, inputs: 0, outputs: 2 } : d))
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.defaultInput).not.toBe(PHYSICAL.uid)
  })

  it('T16 journal を保存できないなら仮想マイクへ切り替えない', async () => {
    ghost.journalWriteFails = true
    await enter()
    await ghost.advance(10)
    expect(ghost.onVirtualMic()).toBe(false)
    expect(toldReady()).toBe(false)
  })

  it('T17 復元に失敗しても回復情報を失わず、再 OFF で復元できる', async () => {
    await enter()
    await ghost.advance(10)
    ghost.planNextSet({ appliesAfterMs: null, reportOk: false })
    await exit()
    await ghost.advance(10)
    expect(toldRestored()).toBe(false)
    expect(ghost.journalFile).not.toBeNull()
    await exit()
    await ghost.advance(10)
    expect(ghost.onPhysicalInput()).toBe(true)
  })

  it('T18 journal が壊れていても「保存なし」と同じに扱わない', async () => {
    ghost.externalWrite(NINJA.uid, 'leftover')
    ghost.journalFile = '{ this is not json'
    await exit()
    await ghost.advance(10)
    const stuckOnVirtual = ghost.onVirtualMic()
    expect(stuckOnVirtual && toldRestored()).toBe(false)
  })

  it('T19 journal を消せなかったことを成功として隠さない', async () => {
    await enter()
    await ghost.advance(10)
    ghost.journalUnlinkFails = true
    await exit()
    await ghost.advance(10)
    // 復元自体は成功しうる。ただし責務が残っていることは呼出し側へ伝わる必要がある
    if (ghost.journalFile !== null) expect(toldRestored()).toBe(false)
  })
})

describe('3.3 timeout / 遅延終端 / 区間交代', () => {
  it('T20 未終端の ON が残る間は「生声へ戻った」と返さない', async () => {
    ghost.planNextSet({ appliesAfterMs: 500, respondsAfterMs: 500, exitsAfterMs: 500 })
    await enter(310)
    await exit()
    const restoredWhileUnsettled = toldRestored() && ghost.liveOperations().length > 0
    expect(restoredWhileUnsettled).toBe(false)
    await ghost.advance(600)
    expect(ghost.onPhysicalInput()).toBe(true)
  })

  it('T22 遅延した OFF が、そのあと成功した新しい ON を壊さない', async () => {
    await enter()
    await ghost.advance(10)
    ghost.planNextSet({ appliesAfterMs: 500, respondsAfterMs: 500, exitsAfterMs: 500 })
    await exit() // 期限超過する OFF
    await ghost.advance(310)
    await enter() // 新しい通訳区間
    await ghost.advance(10)
    const readyAt = caller.filter((e) => e.kind === 'ready').at(-1)!.at
    await ghost.advance(600) // 旧 OFF が遅れて成立する
    const brokenAfterReady = ghost.inputHistory.some(
      (h2) => h2.at > readyAt && h2.uid !== NINJA.uid && h2.by.startsWith('op#')
    )
    expect(brokenAfterReady).toBe(false)
  })

  it('T24 応答しない helper を中止したあと、restored は物理入力を観測できたときだけ返す', async () => {
    ghost.planNextSet({ appliesAfterMs: null, respondsAfterMs: 10_000, exitsAfterMs: 10_000 })
    await enter(320)
    ghost.planNextSet({ appliesAfterMs: null, respondsAfterMs: 10_000, exitsAfterMs: 10_000 })
    await exit(320)
    for (const event of caller) {
      if (event.kind === 'restored') expect(event.onPhysical).toBe(true)
    }
  })

  it('T25 ON/OFF 連打のあと、最後の要求どおり物理入力に落ち着く', async () => {
    await enter(); await ghost.advance(5)
    await exit(); await ghost.advance(5)
    await enter(); await ghost.advance(5)
    await exit(); await ghost.advance(20)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })
})

describe('3.4 外部奪取 / クラッシュ', () => {
  it('T28 一度だけ奪われても、予算内で通訳を開始できる', async () => {
    ghost.stealAfterApply = 1 // 切替が成立した直後に一度だけ奪い返される
    await enter()
    expect(ghost.onVirtualMic()).toBe(true)
    expect(toldReady()).toBe(true)
  })

  it('T29 奪い合いが続いても通訳を止めず、戻す間隔を広げて戦い続ける(owner 裁定 2026-09-30)', async () => {
    // 旧版(AP-114)は ON 区間ごとに 5 回で戻すのをやめ、6 回目で同時通訳を止めていた。Bluetooth ヘッドセット
    // (Shokz 等)の再割当てが続く長い会議では「途中で止まる」原因になる。owner 裁定: 上限なしで戻し続ける
    route.dispose()
    route = newRoute(PRODUCT_MAX_DRIFT_SETS, PRODUCT_DRIFT_BACKOFF_MS)
    const views: string[] = []
    route.subscribe((view) => views.push(view.kind === 'fault' ? `fault:${view.reason}` : view.kind))
    await enter()
    expect(ghost.onVirtualMic()).toBe(true)
    const opsBefore = ghost.operations.filter((op) => op.target === NINJA.uid).length
    // 奪い合いは約 84 秒続く(周期観測の直前に毎回奪われる)
    for (let i = 0; i < 40; i++) {
      ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
      for (let j = 0; j < 42; j++) await ghost.advance(50)
    }
    const reapplies = ghost.operations.filter((op) => op.target === NINJA.uid).length - opsBefore
    expect(views.filter((view) => view.startsWith('fault'))).toEqual([])
    expect(reapplies).toBeGreaterThan(5) // 旧上限を超えても戻し続ける
    expect(reapplies).toBeLessThan(40) // ただし毎周は戦わない(間隔を広げる)
    // 奪い合いが止んだら、次の周期観測で仮想マイクへ戻っている
    for (let j = 0; j < 260; j++) await ghost.advance(50)
    expect(ghost.onVirtualMic()).toBe(true)
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
  })

  it('T33/T34 クラッシュ後の起動で、残った責務から物理入力へ戻す', async () => {
    await enter()
    await ghost.advance(10)
    expect(ghost.journalFile).not.toBeNull()
    ghost.crashMain()
    route.dispose()
    route = newRoute() // 次回起動。起動と同時に recover → observe → 復元まで進む
    await ghost.advance(60)
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.journalFile).toBeNull()
  })

  it('T35 旧 main の helper が生きている間は、回復成功を早出ししない', async () => {
    ghost.planNextSet({ appliesAfterMs: 600, respondsAfterMs: 600, exitsAfterMs: 600 })
    await enter(310)
    ghost.crashMain()
    route.dispose()
    route = newRoute()
    await exit()
    const earlySuccess = toldRestored() && ghost.liveOperations().length > 0
    expect(earlySuccess).toBe(false)
  })

  it('T37 どのシナリオでも既定出力を変えない', async () => {
    await enter(); await ghost.advance(10)
    await exit(); await ghost.advance(10)
    expect(ghost.defaultOutput).toBe(SPEAKER.uid)
    expect(ghost.log.filter((l) => l.kind === 'unexpected-command')).toEqual([])
  })

  it('T37 negative control: 既定出力の変更は ghost の観測に必ず残る(T37 が空振りしない)', async () => {
    const execFile = ghostExecFile(() => ghost)
    await new Promise<void>((resolve) => {
      execFile('/ghost-app/vendor/bin/audio-setup', ['set-default-output', 'ghost-other-output'], () => resolve())
    })
    expect(ghost.defaultOutput).toBe('ghost-other-output')
    expect(ghost.log.some((l) => l.kind === 'unexpected-command' && l.detail.includes('set-default-output'))).toBe(true)
  })
})

describe('4 入力資格リース / 保持者', () => {
  it('T40 保持者の held 前は set せず、資格取得後だけ ON が成立する', async () => {
    ghost.holdDelayMs = 30
    void startEnter()
    await ghost.advance(20)
    expect(ghost.operations).toHaveLength(0)
    expect(ghost.onVirtualMic()).toBe(false)
    await ghost.advance(50)
    expect(toldReady()).toBe(true)
    expect(ghost.onVirtualMic()).toBe(true)
  })

  it('T41 held を観測した後の ON は成立する', async () => {
    await enter()
    expect(ghost.holders.some((holder) => holder.held)).toBe(true)
    expect(ghost.onVirtualMic()).toBe(true)
    expect(toldReady()).toBe(true)
  })

  it('T42 正常 OFF は Route の復元 1 回だけで、保持者は復元しない', async () => {
    await enter()
    await exit()
    await ghost.advance(20)
    expect(ghost.inputHistory.filter((event) => event.by === 'holder-restore')).toEqual([])
    expect(ghost.operations.filter((op) => op.target === PHYSICAL.uid)).toHaveLength(1)
    expect(ghost.lease.nonce).toBeNull()
  })

  it('T43 main クラッシュで保持者が restoreUID へ戻しリースを返す', async () => {
    await enter()
    ghost.crashMain()
    await ghost.advance(10)
    expect(ghost.defaultInput).toBe(PHYSICAL.uid)
    expect(ghost.inputHistory.at(-1)).toMatchObject({ uid: PHYSICAL.uid, by: 'holder-restore' })
    expect(ghost.lease.nonce).toBeNull()
  })

  it('T44 restoreUID が消えていたら保持者は変更せず、次回起動が責務を回収する', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_PHYSICAL, NINJA]
    await enter()
    ghost.devices = ghost.devices.filter((device) => device.uid !== PHYSICAL.uid)
    ghost.crashMain()
    await ghost.advance(10)
    expect(ghost.defaultInput).toBe(NINJA.uid)
    expect(ghost.journalFile).not.toBeNull()
    route.dispose()
    route = newRoute()
    await ghost.advance(80)
    expect(ghost.defaultInput).toBe(OTHER_PHYSICAL.uid)
    expect(ghost.journalFile).toBeNull()
  })

  it('T45 active 中に保持者が死ぬと lease_lost fault、OFF で復元する', async () => {
    await enter()
    ghost.holders.at(-1)!.crash()
    await ghost.advance(2_100)
    expect(route.snapshot()).toEqual({ kind: 'fault', reason: 'audio_route_lease_lost' })
    expect(ghost.journalFile).not.toBeNull()
    await exit()
    await ghost.advance(20)
    expect(ghost.onPhysicalInput()).toBe(true)
  })

  it('T46 古い保持者のリース中は busy、終了後の再 ON は成立する', async () => {
    ghost.seedLease('old-holder')
    await enter()
    expect(route.snapshot()).toEqual({ kind: 'fault', reason: 'audio_route_lease_busy' })
    expect(ghost.operations.some((op) => op.target === NINJA.uid)).toBe(false)
    ghost.releaseSeededLease()
    await enter()
    expect(toldReady()).toBe(true)
    expect(ghost.onVirtualMic()).toBe(true)
  })

  it('T47 旧 driver の unsupported は開始を拒否し set を出さない', async () => {
    ghost.holdBehavior = 'unsupported'
    await enter()
    expect(route.snapshot()).toEqual({ kind: 'fault', reason: 'audio_route_driver_outdated' })
    expect(ghost.operations).toHaveLength(0)
  })

  it('T48 OFF 済みの dispose は保持者を release 無しで閉じ、保持者は not-ninja で復元せず終わる(RA-23)', async () => {
    await enter()
    await exit()
    await ghost.advance(10)
    const before = ghost.inputHistory.length
    route.dispose()
    await ghost.advance(10)
    const holder = ghost.holders.at(-1)!
    expect(holder.exited).toBe(true)
    expect(ghost.lease.nonce).toBeNull()
    expect(ghost.inputHistory).toHaveLength(before) // 既定入力に触っていない
    expect(ghost.onPhysicalInput()).toBe(true)
  })

  it('T48b 復元未確認のまま dispose(quit の OFF 失敗)したら、保持者の EOF 復元が生声を戻す(Astra P1-4)', async () => {
    await enter()
    await ghost.advance(10)
    expect(ghost.onVirtualMic()).toBe(true)
    ghost.planNextSet({ appliesAfterMs: null, reportOk: false }) // quit の restore set が成立せず失敗する
    void startExit()
    await ghost.advance(60)
    expect(ghost.onVirtualMic()).toBe(true) // Route は戻せなかった
    route.dispose() // release を送らない。OFF が通っていないので EOF 復元に委ねる
    await ghost.advance(10)
    expect(ghost.inputHistory.at(-1)).toMatchObject({ uid: PHYSICAL.uid, by: 'holder-restore' })
    expect(ghost.onPhysicalInput()).toBe(true)
    expect(ghost.lease.nonce).toBeNull()
  })

  it('T49 成立後の周期観測は開始予算の期限で殺されない(Astra P1-1)', async () => {
    ghost.statusDelayMs = 20 // 観測は即答しない(実 helper と同じく時間がかかる)
    const views: string[] = []
    route.subscribe((view) => views.push(view.kind))
    await enter()
    expect(toldReady()).toBe(true)
    // ON の予算(OP_WINDOW_MS=300)を大きく超えて使い続ける。2 s 周期の観測が何度も走る。
    // 試験台の時計は「進める前に now を目標へ置く」ので、timer 発火中の遅延応答は
    // 目標時刻基準になる。観測遅延と同じ刻みで進めて、helper の応答を timer と同じ時間軸に置く
    for (let i = 0; i < 600; i++) await ghost.advance(20)
    expect(ghost.log.filter((l) => l.kind === 'observe').length).toBeGreaterThanOrEqual(6)
    expect(ghost.log.some((l) => l.detail === 'status killed')).toBe(false)
    expect(views.filter((kind) => kind === 'fault' || kind === 'uncertain')).toEqual([])
    expect(views.at(-1)).toBe('active')
    expect(ghost.onVirtualMic()).toBe(true)
  })

  it('T49b 保持者は renew し続けるので、長時間の ON でも資格が失効しない', async () => {
    await enter()
    await ghost.advance(30_000) // TTL 10 s の 3 倍
    expect(ghost.eligibilityInput()).toBe(true)
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
  })

  it('T50 外部切替のあとの OFF(clear-journal だけの経路)でも保持者を回収する(Astra P1-2①)', async () => {
    await enter()
    ghost.externalWrite(PHYSICAL.uid, 'user-system-settings')
    await ghost.advance(2_100) // 周期観測が奪取に気づく。成立後は戦わない(S6-8 e)
    expect(route.snapshot()).toEqual({ kind: 'fault', reason: 'audio_route_external_drift' })
    expect(ghost.operations.filter((op) => op.target === NINJA.uid)).toHaveLength(1)
    await exit()
    await ghost.advance(20)
    expect(toldRestored()).toBe(true)
    expect(ghost.operations.filter((op) => op.target === PHYSICAL.uid)).toHaveLength(0) // 復元 set は出ない
    expect(ghost.lease.nonce).toBeNull() // それでもリースは返っている
    expect(ghost.holders.every((holder) => holder.exited)).toBe(true)
  })

  it('T51 held が期限に間に合わなかった保持者は残留せず、次の ON は busy にならない(Astra P1-2②)', async () => {
    ghost.holdDelayMs = 400 // 予算 300 ms より遅く held が来る
    await enter(350)
    expect(toldReady()).toBe(false)
    await ghost.advance(100) // 遅れて held が届く
    await exit()
    await ghost.advance(20)
    expect(ghost.holders[0]!.exited).toBe(true)
    expect(ghost.lease.nonce).toBeNull()
    ghost.holdDelayMs = 1
    await enter()
    expect(toldReady()).toBe(true)
    expect(ghost.onVirtualMic()).toBe(true)
  })

  it('T52 OFF の release 直後の再 ON は、終了中の保持者を再利用せず新しいリースで成立する(Astra P1-3)', async () => {
    await enter()
    void startExit()
    await ghost.advance(5) // restore set が終わり release を送った直後(保持者の close 前)
    void startEnter()
    await ghost.advance(60)
    expect(ghost.holders).toHaveLength(2)
    expect(toldReady()).toBe(true)
    expect(ghost.onVirtualMic()).toBe(true)
    expect(ghost.eligibilityInput()).toBe(true)
    expect(ghost.lease.nonce).toBe('holder-2')
  })

  it('T54 SIGKILL した復元 set が後から成立しても、直後の再 ON を壊さない(Astra P1-5)', async () => {
    ghost.killedSetsMayLand = true
    await enter()
    expect(ghost.onVirtualMic()).toBe(true)
    // OFF の復元 set が期限(300 ms)内に応答せず殺されるが、副作用は 350 ms 後に成立する
    ghost.planNextSet({ appliesAfterMs: 350, respondsAfterMs: 2_000, exitsAfterMs: 2_000 })
    void startExit()
    await ghost.advance(320) // 殺された直後(復元はまだ成立していない)
    // 利用者がすぐ ON し直す(製品の予算 5 s に相当する余裕を与える)
    const requestId = `on-${++requestSeq}`
    route.request({ kind: 'on', requestId, sessionId: `sess-${requestSeq}`, deadline: ghost.now + 3_000 })
    void route.settled(requestId, ghost.now + 3_000).then(record)
    const views: string[] = []
    route.subscribe((view) => views.push(view.kind === 'fault' ? `fault:${view.reason}` : view.kind))
    for (let i = 0; i < 200; i++) await ghost.advance(20) // 猶予 1.5 s + 再 ON + 周期観測 1 周
    // 旧挙動: 殺した直後に NinjaMic を観測して active と言い、後着した復元が生声へ戻して external_drift になる
    expect(views).not.toContain('fault:audio_route_external_drift')
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
    expect(ghost.onVirtualMic()).toBe(true)
    // 「成立」と言った後に、後着した復元で一瞬でも生声へ戻っていない(相手に生声が漏れない)
    const readyAgainAt = caller.filter((e) => e.kind === 'ready')[1]?.at
    expect(readyAgainAt).toBeDefined()
    expect(ghost.inputHistory.filter((e) => e.at >= readyAgainAt! && e.uid !== NINJA.uid)).toEqual([])
    expect(ghost.operations.filter((op) => op.target === NINJA.uid)).toHaveLength(2) // 初回 + 再 ON の 1 回だけ
  })

  it('T53 自分のリース無しに NinjaMic が既定でも active を名乗らず、リースを取ってから成立する', async () => {
    // 前回 main が journal を残して死に、保持者も復元できなかった(既定入力は NinjaMic のまま)
    ghost.journalFile = JSON.stringify({ version: 1, id: 'old', restoreUID: PHYSICAL.uid, restoreName: PHYSICAL.name })
    ghost.externalWrite(NINJA.uid, 'leftover')
    route.dispose()
    route = newRoute()
    void startEnter() // 起動回復が終わる前に ON 要求
    await ghost.advance(60)
    expect(toldReady()).toBe(true)
    expect(ghost.holders.some((holder) => holder.held)).toBe(true)
    expect(ghost.eligibilityInput()).toBe(true)
  })
})

/**
 * 周期観測 1 周 + 再適用の helper 応答。ghost の予定が無い区間を一度に進めると ghost の時計だけが
 * 先に飛び、周期観測の後に出した操作が main の timer 上で期限切れになるため、細かく刻む。
 */
const driftCycle = async (): Promise<void> => {
  for (let i = 0; i < 60; i++) await ghost.advance(50)
}

describe('AP-114 同時通訳の成立後に奪われた既定入力を、有限回だけ仮想マイクへ戻す', () => {
  beforeEach(() => {
    route.dispose()
    route = newRoute(2)
  })

  it('T55 成立後の Bluetooth 奪取を次の周期観測で戻し、fault にしない', async () => {
    await enter()
    expect(toldReady()).toBe(true)
    await ghost.advance(OP_WINDOW_MS) // 開始区間の予算を過ぎてから奪われる
    ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
    await driftCycle()
    expect(ghost.onVirtualMic()).toBe(true)
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
    expect(ghost.operations.filter((op) => op.target === NINJA.uid)).toHaveLength(2)
  })

  it('T56 奪取先の物理マイクを復元先として覚え、OFF でそこへ戻す', async () => {
    ghost.devices = [SPEAKER, PHYSICAL, OTHER_PHYSICAL, NINJA]
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    ghost.externalWrite(OTHER_PHYSICAL.uid, 'user-system-settings')
    await driftCycle()
    expect(ghost.onVirtualMic()).toBe(true)
    await exit()
    await ghost.advance(20)
    expect(toldRestored()).toBe(true)
    expect(ghost.defaultInput).toBe(OTHER_PHYSICAL.uid)
  })

  it('T57 予算を使い切ったら戦い続けず external_drift を公開する', async () => {
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    for (let i = 0; i < 6; i++) {
      ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
      await driftCycle()
    }
    expect(route.snapshot()).toEqual({ kind: 'fault', reason: 'audio_route_external_drift' })
    expect(ghost.operations.filter((op) => op.target === NINJA.uid)).toHaveLength(1 + 2)
  })

  it('T58 新しい ON 区間では予算を作り直す', async () => {
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    for (let i = 0; i < 2; i++) {
      ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
      await driftCycle()
    }
    await exit()
    await ghost.advance(20)
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
    await driftCycle()
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
    expect(ghost.onVirtualMic()).toBe(true)
  })
})

describe('owner 裁定 2026-09-30: 通訳中に奪われた既定入力は、上限なしで間隔を広げながら戻し続ける', () => {
  beforeEach(() => {
    route.dispose()
    route = newRoute(PRODUCT_MAX_DRIFT_SETS, PRODUCT_DRIFT_BACKOFF_MS)
  })

  it('T59 散発的な奪取(30 秒以上あく)は、何回あっても次の周期観測ですぐ戻す', async () => {
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    for (let i = 0; i < 8; i++) {
      ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
      const stolenAt = ghost.now
      for (let j = 0; j < 60; j++) await ghost.advance(50)
      const back = ghost.inputHistory.find((e) => e.at > stolenAt && e.uid === NINJA.uid)
      expect(back).toBeDefined()
      expect(back!.at - stolenAt).toBeLessThanOrEqual(2_500) // 周期観測 2 秒 + helper 応答
      for (let j = 0; j < 600; j++) await ghost.advance(50) // 30 秒静かに
    }
    expect(route.snapshot()).toMatchObject({ kind: 'active' })
    expect(ghost.operations.filter((op) => op.target === NINJA.uid)).toHaveLength(1 + 8)
  })

  it('T60 立て続けの奪取では、戻す間隔を製品の刻みで広げる', async () => {
    await enter()
    await ghost.advance(OP_WINDOW_MS)
    // 仮想マイクへ戻した瞬間に毎回奪い返す相手(マイクテスト中のアプリ等)
    ghost.stealTarget = PHYSICAL.uid
    ghost.stealAfterApply = 1_000
    ghost.externalWrite(PHYSICAL.uid, 'bluetooth')
    for (let j = 0; j < 1_200; j++) await ghost.advance(50) // 60 秒
    const sets = ghost.operations.filter((op) => op.target === NINJA.uid).slice(1).map((op) => op.issuedAt)
    const gaps = sets.slice(1).map((at, i) => at - sets[i]!)
    expect(route.snapshot().kind).not.toBe('fault')
    // 2 回目以降は刻み(2 s → 4 s → 10 s)以上あける。周期観測の丸めを 100 ms 許す
    for (const [i, gap] of gaps.entries()) {
      const need = PRODUCT_DRIFT_BACKOFF_MS[Math.min(i + 1, PRODUCT_DRIFT_BACKOFF_MS.length - 1)]!
      expect(gap).toBeGreaterThanOrEqual(need - 100)
    }
    expect(gaps.at(-1)).toBeLessThanOrEqual(PRODUCT_DRIFT_BACKOFF_MS.at(-1)! + 2_500) // 上限を超えて放置しない
  })
})

