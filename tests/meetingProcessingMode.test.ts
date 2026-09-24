import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  coordinateMeetingModeSelection,
  coordinateSimultaneousIntent,
  createMeetingSimultaneousFaultStop,
  createMeetingSimultaneousHandler,
  createSimultaneousIntentHandler,
  mayAutoResumeSimultaneous,
  MeetingProcessingMode,
  SimultaneousIntentAuthority,
  type SimultaneousIntentDependencies
} from '../src/main/meetingProcessingMode'
import { readCompositionRoot } from './helpers/compositionRoot'

const deferred = <T>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

function simultaneousFixture(
  overrides: Partial<SimultaneousIntentDependencies> = {}
): SimultaneousIntentDependencies {
  return {
    authority: new SimultaneousIntentAuthority(),
    requestStillAuthorized: () => true,
    clearResumeAuthorization: vi.fn(),
    ensureMicAccess: vi.fn().mockResolvedValue(true),
    prepareSimultaneous: vi.fn().mockResolvedValue(true),
    startLive: vi.fn().mockResolvedValue(true),
    stopLive: vi.fn().mockResolvedValue(undefined),
    shouldDowngradeToListen: vi.fn(() => true),
    prepareListen: vi.fn().mockResolvedValue(true),
    degradeToLocal: vi.fn().mockResolvedValue(undefined),
    publishState: vi.fn(),
    ...overrides
  }
}

describe('AP-99: 同時通訳の起動失敗で Boost を落とさない', () => {
  it('Personal(relay 無し)で準備に失敗しても、端末内へ落とさず同時通訳だけ off へ戻す', async () => {
    const degradeToLocal = vi.fn().mockResolvedValue(undefined)
    const publishState = vi.fn()
    const deps = simultaneousFixture({
      // relay を持たない Personal。Listen lane は元から走っており「張り直す対象が無い」
      shouldDowngradeToListen: () => false,
      prepareSimultaneous: vi.fn().mockResolvedValue(false),
      degradeToLocal,
      publishState
    })
    await coordinateSimultaneousIntent(true, deps)
    expect(degradeToLocal, 'Boost 全体が縮退した').not.toHaveBeenCalled()
    expect(publishState).toHaveBeenLastCalledWith('off')
    expect(publishState).not.toHaveBeenCalledWith('recovery_required')
  })

  it('AP-103 follow-up: Personal の開始失敗は off の前に reportStartFailure へ渡る(理由なしの正常 OFF にしない)', async () => {
    const order: string[] = []
    const deps = simultaneousFixture({
      shouldDowngradeToListen: () => false,
      startLive: vi.fn().mockResolvedValue(false),
      publishState: vi.fn((state) => { order.push(`publish:${state}`) }),
      reportStartFailure: vi.fn((failure) => { order.push(`report:${(failure as Error).message}`) })
    })
    await coordinateSimultaneousIntent(true, deps)
    expect(order).toEqual(['publish:starting', 'report:simultaneous_start_failed', 'publish:off'])
  })

  it('startLive が投げても同じ(同時通訳だけ off、Boost は維持)', async () => {
    const degradeToLocal = vi.fn().mockResolvedValue(undefined)
    const publishState = vi.fn()
    const deps = simultaneousFixture({
      shouldDowngradeToListen: () => false,
      startLive: vi.fn().mockRejectedValue(new Error('live start failed')),
      degradeToLocal,
      publishState
    })
    await coordinateSimultaneousIntent(true, deps)
    expect(degradeToLocal).not.toHaveBeenCalled()
    expect(publishState).toHaveBeenLastCalledWith('off')
  })

  it('Commercial(relay あり)で Listen lane を張り直せなければ、従来どおり端末内へ落とす', async () => {
    const degradeToLocal = vi.fn().mockResolvedValue(undefined)
    const publishState = vi.fn()
    const deps = simultaneousFixture({
      shouldDowngradeToListen: () => true,
      prepareSimultaneous: vi.fn().mockResolvedValue(false),
      prepareListen: vi.fn().mockResolvedValue(false),
      degradeToLocal,
      publishState
    })
    await expect(coordinateSimultaneousIntent(true, deps)).rejects.toThrow()
    expect(degradeToLocal, 'Listen lane を張り直せないのに Boost が残った').toHaveBeenCalled()
    expect(publishState).toHaveBeenLastCalledWith('recovery_required')
  })
})

describe('会議単位の高性能モード', () => {
  it('通常はlegacy保存値に関係なく端末内で始める', () => {
    const mode = new MeetingProcessingMode()
    expect(mode.desired('local')).toBe('local')
    expect(mode.desired('cloud')).toBe('local')
    expect(mode.hasOverride()).toBe(false)
  })

  it('会議用の選択は既定値を上書きせず、終了時に既定値へ戻る', () => {
    const mode = new MeetingProcessingMode()
    mode.selectForMeeting('cloud')
    expect(mode.desired('local')).toBe('cloud')
    expect(mode.hasOverride()).toBe(true)
    mode.endMeeting()
    expect(mode.desired('local')).toBe('local')
    expect(mode.hasOverride()).toBe(false)
  })

  it('会議中の明示選択だけを保つ', () => {
    const mode = new MeetingProcessingMode()
    mode.selectForMeeting('local')
    expect(mode.desired('cloud')).toBe('local')
  })

  it('rendererから専用IPCを通り、停止時に端末内へ復帰する', () => {
    const main = readCompositionRoot()
    const preload = readFileSync(join(process.cwd(), 'src/preload/index.ts'), 'utf8')
    expect(main).toContain('IPC.R2M.MEETING_PROCESSING_MODE_SET')
    expect(preload).toContain('ipcRenderer.invoke(IPC.R2M.MEETING_PROCESSING_MODE_SET, mode)')
    // LISTEN_STOPの端末内復帰までFIFOが所有し、次のStartが追い越さない
    expect(main).toMatch(/coordinateMeetingModeSelection\('local', \{[\s\S]{0,200}stopSpeak: \(\) => speak\.stopForLocalMode\(\)/u)
    expect(main).toContain("meetingRuntime.stop('user', restoreDefaultProcessingMode)")
  })

})

describe('高性能モードの停止境界', () => {
  it('クラウド選択は進行中の逐次通訳を勝手に中断しない', async () => {
    const order: string[] = []
    await coordinateMeetingModeSelection('cloud', {
      phaseNow: () => 'speaking',
      stopSpeak: async () => { order.push('cancel') },
      applyOrQueue: async (mode) => { order.push(`apply:${mode}`) }
    })
    expect(order).toEqual(['apply:cloud'])
  })

  it('音声経路の復元に失敗してもcloud/providerの停止を最後まで実行する', async () => {
    const order: string[] = []
    await expect(coordinateMeetingModeSelection('local', {
      phaseNow: () => 'idle',
      stopSpeak: async () => {
        order.push('route-restore')
        throw new Error('audio_route_restore_unconfirmed')
      },
      applyOrQueue: async (_mode, options) => {
        order.push(`cloud-provider-stop:${options?.suppressSuccess === true}`)
      }
    })).rejects.toThrow('audio_route_restore_unconfirmed')
    expect(order).toEqual(['route-restore', 'cloud-provider-stop:true'])
  })

  it('明示OFFはpreflightと回線復帰に渡した古い同時通訳権限を失効させる', () => {
    const authority = new SimultaneousIntentAuthority()
    const first = authority.requestOn()
    expect(authority.isCurrent(first)).toBe(true)
    authority.requestOff()
    expect(authority.isCurrent(first)).toBe(false)
    expect(authority.currentToken()).toBeNull()

    const second = authority.requestOn()
    expect(second.generation).toBeGreaterThan(first.generation)
    expect(authority.isCurrent(second)).toBe(true)
  })

  it('同時通訳の開始・確立・停止もprocessing SSoTの同じsubstateへ公開する', async () => {
    const publishState = vi.fn()
    const dependencies = simultaneousFixture({ publishState })

    await coordinateSimultaneousIntent(true, dependencies)
    await coordinateSimultaneousIntent(false, dependencies)

    expect(publishState.mock.calls.map(([state]) => state)).toEqual([
      'starting', 'on', 'stopping', 'off'
    ])
  })

  it('マイク権限待ち中のOFFは後着preflight/live effectを0にする', async () => {
    const mic = deferred<boolean>()
    const dependencies = simultaneousFixture({
      ensureMicAccess: vi.fn(() => mic.promise)
    })
    const starting = coordinateSimultaneousIntent(true, dependencies)
    await vi.waitFor(() => expect(dependencies.ensureMicAccess).toHaveBeenCalledTimes(1))
    await coordinateSimultaneousIntent(false, dependencies)
    mic.resolve(true)
    await starting

    expect(dependencies.prepareSimultaneous).not.toHaveBeenCalled()
    expect(dependencies.startLive).not.toHaveBeenCalled()
    expect(dependencies.clearResumeAuthorization).toHaveBeenCalledTimes(1)
  })

  it('マイク権限拒否はcloud準備とlive開始を一切実行しない', async () => {
    const dependencies = simultaneousFixture({
      ensureMicAccess: vi.fn().mockResolvedValue(false)
    })

    await coordinateSimultaneousIntent(true, dependencies)

    expect(dependencies.prepareSimultaneous).not.toHaveBeenCalled()
    expect(dependencies.startLive).not.toHaveBeenCalled()
    expect(dependencies.prepareListen).not.toHaveBeenCalled()
    expect(dependencies.authority.currentToken()).toBeNull()
    expect(dependencies.clearResumeAuthorization).toHaveBeenCalledTimes(1)
  })

  it('quota/context待ち中のOFFはstale authorizeとlive effectを0にする', async () => {
    const context = deferred<void>()
    const authorize = vi.fn()
    const dependencies = simultaneousFixture({
      prepareSimultaneous: vi.fn(async (stillAuthorized) => {
        await context.promise
        if (!stillAuthorized()) return false
        authorize()
        return true
      })
    })
    const starting = coordinateSimultaneousIntent(true, dependencies)
    await vi.waitFor(() => expect(dependencies.prepareSimultaneous).toHaveBeenCalledTimes(1))
    await coordinateSimultaneousIntent(false, dependencies)
    context.resolve()
    await starting

    expect(authorize).not.toHaveBeenCalled()
    expect(dependencies.startLive).not.toHaveBeenCalled()
  })

  it('route復元が失敗してもListenへのbilling lane downgradeを実行する', async () => {
    const dependencies = simultaneousFixture({
      stopLive: vi.fn().mockRejectedValue(new Error('audio_route_restore_unconfirmed'))
    })
    await dependencies.authority.requestOn()

    await expect(coordinateSimultaneousIntent(false, dependencies))
      .rejects.toThrow('audio_route_restore_unconfirmed')
    expect(dependencies.prepareListen).toHaveBeenCalledTimes(1)
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it('仮想マイク経路を確立できない開始結果はlive成功にせずListenへ戻す', async () => {
    const dependencies = simultaneousFixture({
      startLive: vi.fn().mockResolvedValue(false)
    })

    await coordinateSimultaneousIntent(true, dependencies)

    expect(dependencies.prepareListen).toHaveBeenCalledTimes(1)
    expect(dependencies.stopLive).toHaveBeenCalledTimes(1)
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it("Cloud OFFで失効した遅延Listenはcloud effectへ再入場しない", async () => {
    const listenWait = deferred<void>()
    const lateListenEffect = vi.fn()
    const dependencies = simultaneousFixture({
      startLive: vi.fn().mockResolvedValue(false),
      prepareListen: vi.fn(async (stillAuthorized) => {
        await listenWait.promise
        if (!stillAuthorized()) return false
        lateListenEffect()
        return true
      })
    })

    const starting = coordinateSimultaneousIntent(true, dependencies)
    await vi.waitFor(() => expect(dependencies.prepareListen).toHaveBeenCalledTimes(1))
    dependencies.authority.requestOff()
    listenWait.resolve()
    await starting

    expect(lateListenEffect).not.toHaveBeenCalled()
    expect(dependencies.degradeToLocal).not.toHaveBeenCalled()
  })

  it('同時通訳OFFでListenを確立できない時は安全なLocalへ縮退して失敗を返す', async () => {
    const dependencies = simultaneousFixture({
      prepareListen: vi.fn().mockResolvedValue(false)
    })
    dependencies.authority.requestOn()

    await expect(coordinateSimultaneousIntent(false, dependencies))
      .rejects.toThrow('simultaneous_listen_downgrade_failed')
    expect(dependencies.degradeToLocal).toHaveBeenCalledTimes(1)
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it('同時通訳準備がattempt作成後にfalseでもListenへ正規化する', async () => {
    const dependencies = simultaneousFixture({
      prepareSimultaneous: vi.fn().mockResolvedValue(false)
    })

    await coordinateSimultaneousIntent(true, dependencies)

    expect(dependencies.prepareListen).toHaveBeenCalledTimes(1)
    expect(dependencies.degradeToLocal).not.toHaveBeenCalled()
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it('同時通訳準備とListen準備が失敗した時はLocalへterminal化する', async () => {
    const dependencies = simultaneousFixture({
      prepareSimultaneous: vi.fn().mockResolvedValue(false),
      prepareListen: vi.fn().mockResolvedValue(false)
    })

    await expect(coordinateSimultaneousIntent(true, dependencies))
      .rejects.toThrow('simultaneous_prepare_failed')
    expect(dependencies.degradeToLocal).toHaveBeenCalledTimes(1)
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it('Listen準備の例外もLocalへterminal化してから返す', async () => {
    const dependencies = simultaneousFixture({
      prepareListen: vi.fn().mockRejectedValue(new Error('relay_dependency_failed'))
    })
    dependencies.authority.requestOn()

    await expect(coordinateSimultaneousIntent(false, dependencies))
      .rejects.toThrow('relay_dependency_failed')
    expect(dependencies.degradeToLocal).toHaveBeenCalledTimes(1)
    expect(dependencies.authority.currentToken()).toBeNull()
  })

  it('古いLocal縮退は後着した同時通訳ONを上書きしない', async () => {
    const degradation = deferred<void>()
    const localEffect = vi.fn()
    const dependencies = simultaneousFixture({
      prepareSimultaneous: vi.fn().mockResolvedValue(false),
      prepareListen: vi.fn().mockResolvedValue(false),
      degradeToLocal: vi.fn(async (stillAuthorized) => {
        await degradation.promise
        if (stillAuthorized()) localEffect()
      })
    })

    const first = coordinateSimultaneousIntent(true, dependencies)
    await vi.waitFor(() => expect(dependencies.degradeToLocal).toHaveBeenCalledTimes(1))
    dependencies.authority.requestOn()
    degradation.resolve()
    await first

    expect(localEffect).not.toHaveBeenCalled()
    expect(dependencies.authority.currentToken()).not.toBeNull()
  })

  it('本番adapterが同時通訳世代と会議世代を全cloud effectへ束縛する', async () => {
    const authority = new SimultaneousIntentAuthority()
    const preparation = deferred<boolean>()
    const cloudEffect = vi.fn()
    const startLive = vi.fn().mockResolvedValue(true)
    let meetingGeneration = 8
    const prepareFeature = vi.fn(async (_feature, _mode, stillAuthorized) => {
      const ready = await preparation.promise
      if (stillAuthorized()) cloudEffect()
      return ready && stillAuthorized()
    })
    const handler = createMeetingSimultaneousHandler({
      authority,
      clearResumeAuthorization: vi.fn(),
      ensureMicAccess: vi.fn().mockResolvedValue(true),
      currentMeetingGeneration: () => meetingGeneration,
      boostSelected: () => true,
      prepareFeature,
      startLive,
      stopLive: vi.fn().mockResolvedValue(undefined),
      shouldDowngradeToListen: () => true,
      deactivateCloudForLocal: vi.fn().mockResolvedValue(undefined),
      applyEffectiveLocal: vi.fn().mockResolvedValue(undefined),
      publishState: vi.fn()
    })

    const starting = handler(true)
    await vi.waitFor(() => expect(prepareFeature).toHaveBeenCalledTimes(1))
    meetingGeneration += 1
    preparation.resolve(true)
    await starting

    expect(cloudEffect).not.toHaveBeenCalled()
    expect(startLive).not.toHaveBeenCalled()
  })

  it('本番adapterはfalse/rejectionをLocal terminalまで閉じる', async () => {
    const authority = new SimultaneousIntentAuthority()
    const deactivate = vi.fn().mockResolvedValue(undefined)
    const applyLocal = vi.fn().mockResolvedValue(undefined)
    const handler = createMeetingSimultaneousHandler({
      authority,
      clearResumeAuthorization: vi.fn(),
      ensureMicAccess: vi.fn().mockResolvedValue(true),
      currentMeetingGeneration: () => 3,
      boostSelected: () => true,
      prepareFeature: vi.fn(async () => false),
      startLive: vi.fn().mockResolvedValue(true),
      stopLive: vi.fn().mockResolvedValue(undefined),
      shouldDowngradeToListen: () => true,
      deactivateCloudForLocal: deactivate,
      applyEffectiveLocal: applyLocal,
      publishState: vi.fn()
    })

    await expect(handler(true)).rejects.toThrow('simultaneous_prepare_failed')
    expect(deactivate).toHaveBeenCalledTimes(1)
    expect(applyLocal).toHaveBeenCalledTimes(1)
    expect(authority.currentToken()).toBeNull()
  })

  it('本番adapterはLocal teardown待ち中の後着ONで古いLocal反映を破棄する', async () => {
    const authority = new SimultaneousIntentAuthority()
    const teardown = deferred<void>()
    const applyLocal = vi.fn().mockResolvedValue(undefined)
    let meetingGeneration = 3
    const handler = createMeetingSimultaneousHandler({
      authority,
      clearResumeAuthorization: vi.fn(),
      ensureMicAccess: vi.fn().mockResolvedValue(true),
      currentMeetingGeneration: () => meetingGeneration,
      boostSelected: () => true,
      prepareFeature: vi.fn(async () => false),
      startLive: vi.fn().mockResolvedValue(true),
      stopLive: vi.fn().mockResolvedValue(undefined),
      shouldDowngradeToListen: () => true,
      deactivateCloudForLocal: vi.fn(async () => { await teardown.promise }),
      applyEffectiveLocal: applyLocal,
      publishState: vi.fn()
    })

    const staleFailure = handler(true)
    await vi.waitFor(() => expect(authority.currentToken()).toBeNull())
    meetingGeneration += 1
    authority.requestOn()
    teardown.resolve()
    await staleFailure

    expect(applyLocal).not.toHaveBeenCalled()
    expect(authority.currentToken()).not.toBeNull()
  })

  it('本番IPC handler境界がvalidationと全effect portを同じcoordinatorへ渡す', async () => {
    const dependencies = simultaneousFixture({ shouldDowngradeToListen: vi.fn(() => false) })
    const handler = createSimultaneousIntentHandler(dependencies)

    await expect(handler('true')).rejects.toThrow('ipc_payload_invalid')
    await handler(true)
    await handler(false)

    expect(dependencies.ensureMicAccess).toHaveBeenCalledTimes(1)
    expect(dependencies.prepareSimultaneous).toHaveBeenCalledTimes(1)
    expect(dependencies.startLive).toHaveBeenCalledTimes(1)
    expect(dependencies.stopLive).toHaveBeenCalledTimes(1)
    expect(dependencies.clearResumeAuthorization).toHaveBeenCalledTimes(1)
  })
})

describe('S3(監査 2026-09-24): 障害で止まった同時通訳も、利用者の OFF と同じ経路で relay を Listen へ戻す', () => {
  const faultFixture = (order: string[], overrides: { shouldDowngradeToListen?: () => boolean; prepareListenResult?: boolean } = {}) => {
    const authority = new SimultaneousIntentAuthority()
    authority.requestOn()
    const stopLive = vi.fn(async () => { order.push('stop-loud') })
    const deps = {
      authority,
      clearResumeAuthorization: vi.fn(() => order.push('clear-resume')),
      ensureMicAccess: vi.fn().mockResolvedValue(true),
      currentMeetingGeneration: () => 4,
      boostSelected: () => true,
      prepareFeature: vi.fn(async (feature: string) => { order.push(`prepare:${feature}`); return overrides.prepareListenResult ?? true }),
      startLive: vi.fn().mockResolvedValue(true),
      stopLive,
      shouldDowngradeToListen: overrides.shouldDowngradeToListen ?? (() => true),
      deactivateCloudForLocal: vi.fn(async () => { order.push('deactivate-cloud') }),
      applyEffectiveLocal: vi.fn(async () => { order.push('apply-local') }),
      publishState: vi.fn((state: string) => order.push(`publish:${state}`))
    }
    return { authority, deps, stopLive }
  }

  it('意図を同期に OFF にし、再開許可を取り消し、静かに止めてから Listen lane を張り直して off を公開する', async () => {
    const order: string[] = []
    const { authority, deps, stopLive } = faultFixture(order)
    const faultStop = createMeetingSimultaneousFaultStop(deps, async () => { order.push('stop-quiet') })

    const stopping = faultStop()
    expect(authority.currentToken()).toBeNull() // 再接続・言語切替の再開より先に意図を落とす
    await stopping

    expect(order).toEqual(['clear-resume', 'publish:stopping', 'stop-quiet', 'prepare:listen', 'publish:off'])
    expect(stopLive).not.toHaveBeenCalled()
  })

  it('Listen lane を張り直せなければ、OFF と同じく端末内へ縮退して失敗を返す', async () => {
    const order: string[] = []
    const { deps } = faultFixture(order, { prepareListenResult: false })
    const faultStop = createMeetingSimultaneousFaultStop(deps, async () => { order.push('stop-quiet') })

    await expect(faultStop()).rejects.toThrow('simultaneous_listen_downgrade_failed')
    expect(order).toEqual(['clear-resume', 'publish:stopping', 'stop-quiet', 'prepare:listen', 'deactivate-cloud', 'apply-local', 'publish:off'])
  })

  it.each(['Personal', 'Commercial'] as const)('Astra V6: %sの静かな停止が失敗してもoffを公開してから失敗を返す', async (edition) => {
    const order: string[] = []
    const { authority, deps } = faultFixture(order, { shouldDowngradeToListen: () => edition === 'Commercial' })
    const failure = new Error('restore failed')
    const faultStop = createMeetingSimultaneousFaultStop(deps, async () => { throw failure })
    await expect(faultStop()).rejects.toBe(failure)
    expect(authority.currentToken()).toBeNull()
    expect(deps.publishState).toHaveBeenLastCalledWith('off')
    expect(deps.clearResumeAuthorization).toHaveBeenCalledOnce()
    expect(deps.prepareFeature).toHaveBeenCalledTimes(edition === 'Commercial' ? 1 : 0)
  })

  it.each(['intent', 'meeting'] as const)('Astra V6: 停止待ちで%s世代を失ったら古いoffを公開しない', async (superseded) => {
    const order: string[] = []
    const { authority, deps } = faultFixture(order)
    let generation = 4
    deps.currentMeetingGeneration = () => generation
    let reject!: (error: Error) => void
    const failure = new Error('old restore failed')
    const faultStop = createMeetingSimultaneousFaultStop(deps, () => new Promise<void>((_, no) => { reject = no }))
    const stopped = expect(faultStop()).rejects.toBe(failure)
    expect(deps.publishState).toHaveBeenLastCalledWith('stopping')
    if (superseded === 'intent') authority.requestOn()
    else generation++
    reject(failure)
    await stopped
    expect(deps.publishState).not.toHaveBeenCalledWith('off')
  })

  it('本番の結線: live 喪失の購読は障害停止の共通経路を通る(意図 OFF と停止だけの近道を持たない)', () => {
    const source = readFileSync(join(process.cwd(), 'src/main/runtime/AudioRuntime.ts'), 'utf8')
    const listener = source.slice(source.indexOf('speak.setLiveLostListener('), source.indexOf('speak.setLiveLostListener(') + 900)
    expect(listener).toContain('simultaneousFaultStop()')
    expect(listener).not.toContain('simultaneousIntent.requestOff()')
    expect(source).toMatch(/createMeetingSimultaneousFaultStop\(meetingSimultaneousDependencies,\s*\(\)\s*=>\s*speak\.stopLive\(\{ quiet: true \}\)\)/)
  })
})

// Boost 状態機械そのものの契約(checking の終端・retry の cause・relay ready の拒否枝 等)は、調停型への
// 置き換えで「経路ごとの終端」自体が無くなったため削除した。要件は tests/boost/*(R1〜R15)と tests/scenario/* が持つ。
describe('AP-94 状態機械の配線監査(2026-09-16): Boost 軸以外の busy/保留状態は全経路で終端する', () => {
  const read = (relative: string) => readFileSync(join(process.cwd(), relative), 'utf8')

  it('quit の stopLive 失敗は会議記録の保存・ジャーナル close を飛ばさない', () => {
    expect(read('src/main/index.ts')).toContain('await speak?.stopLive().catch(() => {})')
  })

  it('ヘッダーの開始/再開は停止cleanup保留中なら停止の再試行へ振る(ショートカットと同型)', () => {
    const ui = read('src/main/runtime/UiIpcRegistry.ts')
    expect(ui).toMatch(/ipcMain\.handle\(IPC\.R2M\.LISTEN_START, \(\) =>\s*meetingRuntime\.hasPendingCleanup\(\) \? stopListening\(\) : startListening\(\)\)/u)
  })

  it('設定保存は provider を直接動かさず、API キー変更だけがクラウド活性を再probeする(S42-3 v2)', () => {
    const ui = read('src/main/runtime/UiIpcRegistry.ts')
    const start = ui.indexOf('ipcMain.handle(IPC.R2M.SETTINGS_SET')
    const end = ui.indexOf('ipcMain.handle(IPC.R2M.OPEN_PRIVACY_SETTINGS', start)
    const handler = ui.slice(start, end)
    expect(handler).toMatch(/if \(patch\.openaiApiKey !== undefined\) \{\s*(\/\/[^\n]*\n\s*)*getCloudHealth\(\)\.refresh\(\)/u)
    expect(handler).not.toContain('applyProcessingMode(')
    expect(handler).not.toContain('pendingProcessingMode')
  })
  it('開始失敗・rollbackも停止と同じ処理状態復帰(restoreDefaultProcessingMode)を通す', () => {
    const audio = read('src/main/runtime/AudioRuntime.ts')
    const rollback = audio.indexOf('rollback: async () => {')
    expect(rollback).toBeGreaterThan(-1)
    expect(audio.slice(rollback, rollback + 400)).toContain('await restoreDefaultProcessingMode().catch(() => undefined)')
    expect(audio).toMatch(/if \(!status\.listening\) \{\s+\/\/[^\n]*\n\s+await stop\('user'\)\s+await restoreDefaultProcessingMode\(\)\.catch\(\(\) => undefined\)/u)
  })

  it('provider-effects の hold は run 境界(start/stop/非defer再起動)で必ず下りる', () => {
    const listen = read('src/main/listen.ts')
    const resetRun = listen.indexOf('private resetRunState(): void {')
    expect(listen.slice(resetRun, resetRun + 500)).toContain('this.providerEffectsBlockedUntilProcessingCommit = false')
    const stopMeeting = listen.indexOf('private async stopCurrentMeeting(): Promise<AppStatus> {')
    expect(listen.slice(stopMeeting, stopMeeting + 600)).toContain('this.providerEffectsBlockedUntilProcessingCommit = false')
    // 非 defer の処理モード切替は listening に関係なく hold を下ろす(振る舞いは tests/scenario/listenProviderHold.test.ts)
    expect(listen).toMatch(/const defer = options\.deferAudioUntilProcessingCommit === true\s+\/\/[^\n]*\n\s+if \(!defer\) this\.releaseProviderEffectsAfterProcessingCommit\(\)\s+if \(!this\.status\.listening\) return/u)
  })

  it('live の言語切替 drain 待ちは idle へ落ちる全経路で解かれる', () => {
    const speak = read('src/main/speak.ts')
    const setState = speak.indexOf('private setState(s: SpeakState): void {')
    expect(speak.slice(setState, setState + 2500)).toMatch(/if \(s\.phase === 'idle' && this\.liveLanguageDrainResolver\) \{\s+const resolve = this\.liveLanguageDrainResolver\s+this\.liveLanguageDrainResolver = null\s+resolve\(\)/u)
  })

  it('Commercial C-7: 入場判定の consents/quota fetch は有界', () => {
    const edition = read('src/main/commercial/edition.ts')
    expect(edition).toContain('const BOOST_ENTRY_DEADLINE_MS = 10_000')
    expect((edition.match(/await boundedEntryCall\(controller\.(consents|quota)\(\)\)/g) ?? []).length).toBe(2)
  })

  it('Commercial C-8: Boost 起点の再開意図は sheet/設定を閉じたら捨てる', () => {
    const app = read('src/renderer/src/App.tsx')
    expect(app).toMatch(/const closeBilling = useCallback\(\(\) => \{[\s\S]{0,400}if \(billingOriginRef\.current === 'boost'\) boostResumeIntentRef\.current = null/u)
    expect(app).toMatch(/onClose=\{\(\) => \{\s+boostResumeIntentRef\.current = null/u)
    expect(app).toMatch(/if \(checked\.processingState\.entry\.kind !== 'ready'\) \{\s+boostResumeIntentRef\.current = null/u)
  })

  it('renderer の「新しいノート」は拒否を無言にしない', () => {
    const app = read('src/renderer/src/App.tsx')
    expect(app).toMatch(/try \{\s+await window\.cockpit\?\.threadReset\(\)\s+\} catch \{/u)
  })
})
