import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  admitBoostIntent,
  coordinateMeetingModeSelection,
  coordinateSimultaneousIntent,
  createMeetingSimultaneousHandler,
  createSimultaneousIntentHandler,
  mayAutoResumeSimultaneous,
  MeetingProcessingMode,
  PendingMeetingModeTransition,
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

  it('停止時の端末内復帰は入場判定checkingを公開したまま終わらない(AP-93: 停止後にBoostを選び直せる)', () => {
    const main = readCompositionRoot()
    const start = main.indexOf('export async function restoreDefaultProcessingMode')
    const end = main.indexOf('export function applyPendingProcessingMode')
    expect(start).toBeGreaterThan(-1)
    expect(end).toBeGreaterThan(start)
    const body = main.slice(start, end)
    // `checking`はpresentationでboostBusy(=ボタンdisabled)。停止経路は明示Localと同じく再判定で終端する。
    expect(body).toContain("entry: BoostEntry = { kind: 'checking' }")
    expect(body).toMatch(/publishLeaveCleanupCompleted\(leaveToken, localProcessing\([\s\S]{0,120}\)\)\s*[\s\S]{0,400}if \(entry\.kind === 'checking'\) void refreshBoostEntry\(\)/u)
    // 明示Local側の既存契約(比較対象)
    const local = main.indexOf('export async function setMeetingProcessingMode')
    expect(main.slice(local).indexOf('void refreshBoostEntry()')).toBeGreaterThan(-1)
  })

  it('Commercial UI previewもmode handlerの本番owner/capability経路を迂回しない', () => {
    const main = readCompositionRoot()
    // MEETING_PROCESSING_MODE_SET body (Phase 9: BillingRuntime.setMeetingProcessingMode)
    const start = main.indexOf('export async function setMeetingProcessingMode')
    expect(start).toBeGreaterThan(-1)
    const handler = main.slice(start, main.indexOf('\n}\n', start))
    expect(handler).not.toContain('if (commercialUiPreviewRun)')
    expect(handler).toContain('activateCommercialBoostForCurrentMeeting(')
    expect(handler).toContain('activateDirectBoostForCurrentMeeting(')

    // SPEAK_LIVE reaches the production simultaneous handler; the preview swaps only the audio port
    expect(main).toMatch(/(?:IPC\.R2M\.SPEAK_LIVE|function speakLive)[\s\S]{0,160}simultaneousIntentHandler\(on\)/u)
    const liveStart = main.indexOf('createMeetingSimultaneousHandler({')
    const liveHandler = main.slice(liveStart, main.indexOf('\n  })', liveStart))
    expect(liveHandler).not.toContain('if (commercialUiPreviewRun)')
    expect(liveHandler).toContain('startLive: commercialUiPreviewRun')
  })

  it("direct cloud PCM gateはCloud active公開後にだけ解除する", () => {
    const main = readCompositionRoot()
    const start = main.indexOf('function activateDirectBoostForCurrentMeeting')
    const end = main.indexOf('function desiredProcessingMode', start)
    const transition = main.slice(start, end)
    expect(transition.indexOf('publishProcessingState(activateBoost(starting, undefined, listen.processingLaneSnapshot()))')).toBeGreaterThan(-1)
    expect(transition.indexOf('listen.releaseProviderEffectsAfterProcessingCommit()')).toBeGreaterThan(
      transition.indexOf('publishProcessingState(activateBoost(starting, undefined, listen.processingLaneSnapshot()))')
    )
    expect(transition).toContain('processingSnapshot() !== authority')
  })

  // AP-90: boost_admitting/boost_startingはUI上busy(クラウドボタン無効+待機カーソル)。
  // 中断・例外・世代交代でこの状態を残すと、利用者に復帰操作が一つも残らない。
  it('Boost投入は中断・例外・世代交代でもbusy状態を残さず終端する', () => {
    const main = readCompositionRoot()

    const releaseStart = main.indexOf('async function releaseAbandonedBoostTransaction')
    const release = main.slice(releaseStart, main.indexOf('\n}', releaseStart))
    expect(releaseStart).toBeGreaterThan(-1)
    expect(release).toContain('ownsBoostTransaction(intentId)')
    // 表示だけLocalへ戻してproviderをcloudのまま残さない
    expect(release).toContain("applyProcessingMode('local'")
    expect(release).toContain("reason: 'verification_failed'")

    const ownsStart = main.indexOf('function ownsBoostTransaction')
    const owns = main.slice(ownsStart, main.indexOf('\n}', ownsStart))
    expect(owns).toContain("state.kind === 'boost_admitting'")
    expect(owns).toContain("state.kind === 'boost_starting'")
    expect(owns).toContain('state.intentId === intentId')

    // 入場確認: 世代が進んでも自分のadmittingを必ず終端させてから返す
    const checkStart = main.indexOf('export async function checkBoostEntry')
    const check = main.slice(checkStart, main.indexOf('\n}', checkStart))
    expect(check).toContain('if (!ownsBoostTransaction(intentId)) return listen.getStatus()')
    expect(check).toContain('publishProcessingState(localProcessing(entry, current.scope, current.meeting))')
    expect(check).not.toContain('requestGeneration !== meetingModeIntentGeneration')

    // クラウド投入: admitting公開後の全経路がreleaseを通る
    const setStart = main.indexOf('export async function setMeetingProcessingMode')
    const setBody = main.slice(setStart, main.indexOf('\n/** Collaborators UiIpcRegistry binds', setStart))
    const admission = setBody.slice(setBody.indexOf("publishProcessingState(beginBoostAdmission(base, 'checking', intentId))"))
    expect(admission).toContain('} catch (error) {\n    await releaseAbandonedBoostTransaction(intentId, meeting)\n    throw error')
  })

  it('クラウド起動の待機は有界で、失敗は例外でなく判定として返す', () => {
    const main = readCompositionRoot()
    const start = main.indexOf('function activateDirectBoostForCurrentMeeting')
    const end = main.indexOf('function desiredProcessingMode', start)
    const transition = main.slice(start, end)

    // 逐次通訳の完了待ちが無期限だと boost_starting が終端しない
    expect(transition).toContain('waitForSpeakIdle(config.boost.speakIdleWaitMs)')
    expect(transition).not.toContain('await speak.waitUntilIdle()')
    // rejectして呼び出し側のterminal復帰を飛ばさない
    expect(transition).toContain('.catch(() => false)')

    const waitStart = main.indexOf('async function waitForSpeakIdle')
    const wait = main.slice(waitStart, main.indexOf('\n}', waitStart))
    expect(wait).toContain('setTimeout')
    expect(wait).toContain('Promise.race')
  })

  it('汎用health/settings経路はSSoT上でcommit済みのcloud lane以外をeffect対象にしない', () => {
    const main = readCompositionRoot()
    const committedStart = main.indexOf('function cloudEffectsCommitted')
    const committedEnd = main.indexOf('function boostCloudActive', committedStart)
    const committed = main.slice(committedStart, committedEnd)
    const availabilityStart = main.indexOf('const onCloudAvailability')
    const availabilityEnd = main.indexOf('commercialEdition?.setBillingEventSink', availabilityStart)
    const availability = main.slice(availabilityStart, availabilityEnd)

    expect(committed).toContain("state.kind === 'boost_active'")
    expect(committed).toContain("state.kind === 'boost_degraded'")
    expect(committed).toContain("lane === 'cloud'")
    expect(committed).not.toContain('boostSelected(')
    expect(availability).toContain('activateDirectBoostForCurrentMeeting(')
    expect(availability).toContain('Provider readiness is a fact, never cloud-effect authority')
  })
})

describe('高性能モードの停止境界', () => {
  it("逐次通訳中のLocal待ちは後着Cloud世代に上書きされ、idleで再適用されない", () => {
    const pending = new PendingMeetingModeTransition()
    pending.queue({ mode: 'local', meetingIntentGeneration: 4 })
    pending.clear()
    pending.queue({ mode: 'cloud', meetingIntentGeneration: 5 })
    expect(pending.takeIfCurrent(5)).toEqual({ mode: 'cloud', meetingIntentGeneration: 5 })
    expect(pending.takeIfCurrent(5)).toBeNull()
  })

  it('旧世代のLocal待ちはidle到達時に破棄する', () => {
    const pending = new PendingMeetingModeTransition()
    pending.queue({ mode: 'local', meetingIntentGeneration: 4 })
    expect(pending.takeIfCurrent(5)).toBeNull()
  })

  it("拒否されたCloudは受理済みのLocal待ちを消さない", async () => {
    const pending = new PendingMeetingModeTransition()
    let generation = 4
    pending.queue({ mode: 'local', meetingIntentGeneration: generation })

    await expect(admitBoostIntent({
      currentGeneration: () => generation,
      preflight: async () => false,
      commit: () => {
        pending.clear()
        return ++generation
      }
    })).rejects.toThrow('boost_unavailable')

    expect(pending.takeIfCurrent(generation)).toEqual({
      mode: 'local',
      meetingIntentGeneration: 4
    })
  })

  it("Cloud admission待ちに後着したLocalをCloudが上書きしない", async () => {
    const pending = new PendingMeetingModeTransition()
    const preflight = deferred<boolean>()
    let generation = 4
    const boosting = admitBoostIntent({
      currentGeneration: () => generation,
      preflight: () => preflight.promise,
      commit: () => {
        pending.clear()
        return ++generation
      }
    })

    generation += 1
    pending.queue({ mode: 'local', meetingIntentGeneration: generation })
    preflight.resolve(true)

    await expect(boosting).rejects.toThrow('boost_superseded')
    expect(pending.takeIfCurrent(generation)).toEqual({
      mode: 'local',
      meetingIntentGeneration: 5
    })
  })

  it.each([
    ['connection_failed', false],
    ['stale_token', false],
    ['quota_exhausted', false],
    ['forbidden', false],
    ['protocol_error', false],
    ['backpressure', false]
  ] as const)('%s後の同時通訳自動再開=%s', (reason, expected) => {
    expect(mayAutoResumeSimultaneous(reason)).toBe(expected)
  })

  it.each(['idle', 'recording', 'translating', 'speaking', 'live'] as const)(
    '端末内への切替は%s（起動待ちを含む）を取り消してからproviderへ適用する',
    async (phase) => {
      const order: string[] = []
      let currentPhase: 'idle' | typeof phase = phase
      await coordinateMeetingModeSelection('local', {
        phaseNow: () => currentPhase,
        stopSpeak: async () => {
          order.push('cancel')
          currentPhase = 'idle'
        },
        applyOrQueue: async (mode) => { order.push(`apply:${mode}:${currentPhase}`) }
      })
      expect(order).toEqual(['cancel', 'apply:local:idle'])
    }
  )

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

describe('AP-94 状態機械の配線監査(2026-09-16): busy/保留状態は全経路で終端する', () => {
  const read = (relative: string) => readFileSync(join(process.cwd(), relative), 'utf8')

  it('quit の stopLive 失敗は会議記録の保存・ジャーナル close を飛ばさない', () => {
    expect(read('src/main/index.ts')).toContain('await speak?.stopLive().catch(() => {})')
  })

  it('ヘッダーの開始/再開は停止cleanup保留中なら停止の再試行へ振る(ショートカットと同型)', () => {
    const ui = read('src/main/runtime/UiIpcRegistry.ts')
    expect(ui).toMatch(/ipcMain\.handle\(IPC\.R2M\.LISTEN_START, \(\) =>\s*meetingRuntime\.hasPendingCleanup\(\) \? stopListening\(\) : startListening\(\)\)/u)
  })

  it('cloud healthの再評価開始(checking)を接続失敗として縮退させない', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toMatch(/const entry = getCloudHealth\(\)\.boostEntry\(\)\s+publishBoostEntry\(entry\)[\s\S]{0,400}if \(!active && entry\.kind === 'checking'\) return/u)
    expect(billing.indexOf("if (!active && entry.kind === 'checking') return"))
      .toBeLessThan(billing.indexOf("if (!active) publishBoostDegraded('connection_failed')"))
  })

  it('保存時のcloud health再probeはキー変更だけ(旧buildのprocessingMode=cloudは理由にならない)', () => {
    const save = read('src/shared/processingModeSave.ts')
    expect(save).toMatch(/return keyPatched\s*\n\}/u)
    expect(save).not.toContain("savedMode === 'cloud'")
  })

  it('Keychain再試行の成功はcloud healthを新キーで引き直す', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toMatch(/hydrateCredential\(\{ retry: true \}\)[\s\S]{0,400}if \(getOpenAiApiKey\(\) !== null\) getCloudHealth\(\)\.refresh\(\)/u)
  })

  it('待機中に縮退した boost_ready は活性回復で fresh entry から復帰する', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toMatch(/current\.kind === 'boost_degraded' && current\.meeting === 'idle' && current\.recovery !== 'none'[\s\S]{0,400}recoverBoost\(current, \{ revision: entry\.proofRevision, checkedAt: entry\.checkedAt \}\)[\s\S]{0,80}leaveBoost\(current, entry\)/u)
  })

  it('cleanup失敗後(retry_required)の再押下・次の停止は前回と同じcauseでleavingを作り、ownerに捨てられない', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toContain("const leaveCause = previous.kind === 'boost_leaving' ? previous.cause : 'user'")
    expect(billing).toContain("const retryingLeave = previous.kind === 'boost_leaving' && previous.cleanup === 'retry_required'")
    expect(billing).toContain("const leaveCause = previous.kind === 'boost_leaving' ? previous.cause : cause")
  })

  it('同時通訳準備失敗のLocal化は処理状態も縮退として公開する(表示cloud・実態localを残さない)', () => {
    const audio = read('src/main/runtime/AudioRuntime.ts')
    expect(audio).toMatch(/applyEffectiveLocal: async \(\) => \{[\s\S]{0,600}degradeBoost\(current, 'provider_unavailable', \{[\s\S]{0,120}recovery: 'none'/u)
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
    expect(listen).toMatch(/const defer = options\.deferAudioUntilProcessingCommit === true\s+\/\/[^\n]*\n\s+if \(!defer\) this\.providerEffectsBlockedUntilProcessingCommit = false\s+if \(!this\.status\.listening\) return/u)
  })

  it('live の言語切替 drain 待ちは idle へ落ちる全経路で解かれる', () => {
    const speak = read('src/main/speak.ts')
    const setState = speak.indexOf('private setState(s: SpeakState): void {')
    expect(speak.slice(setState, setState + 2500)).toMatch(/if \(s\.phase === 'idle' && this\.liveLanguageDrainResolver\) \{\s+const resolve = this\.liveLanguageDrainResolver\s+this\.liveLanguageDrainResolver = null\s+resolve\(\)/u)
  })

  it('Commercial C-2: relay ready を受理できない枝は attempt を残し、理由+再接続の縮退を公開する', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    const start = billing.indexOf('onCloudAttemptReady: (activeEpoch) => {')
    const end = billing.indexOf('return cloudReadyTransition', start)
    const block = billing.slice(start, end)
    expect(block).not.toContain("applyProcessingModeAtBoundary('local'")
    expect((block.match(/await abandonRelayReadyTransition\(token\)/g) ?? []).length).toBe(3)
    expect(billing).toMatch(/async function abandonRelayReadyTransition\(token: CloudEffectToken\)[\s\S]{0,600}recovery: 'after_user_action'/u)
  })

  it('Commercial C-3: relay 側に再試行が無い lane 停止は「自動回復中」と投影しない', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toContain("onCloudLaneStopped: (reason, retry = 'none') => {")
    expect(billing).toMatch(/if \(retry === 'none' && boostSelected\(current\)[\s\S]{0,400}recovery: 'after_user_action'/u)
    const coordinator = read('src/main/commercial/relay/coordinator.ts')
    expect(coordinator).toContain("private degrade(reason: RelayUnavailableReason, retry: 'automatic' | 'none' = 'none')")
    expect(coordinator).toContain("this.hooks.onCloudLaneStopped(reason, retryPolicy)")
  })

  it('Commercial C-4: 会議開始時の入場理由を落とさない(consent/support/relay の service_unavailable)', () => {
    const audio = read('src/main/runtime/AudioRuntime.ts')
    expect(audio).toMatch(/entry\.action === 'accept_consent'\s*\?\s*'consent_required'/u)
    expect(audio).toMatch(/entry\.action === 'contact_support'\s*\?\s*'account_blocked'/u)
    expect(audio).toContain("relay && reason === 'service_unavailable' ? { recovery: 'after_user_action' as const } : {}")
  })

  it('Commercial C-6/C-9: recovery_pending は購入試行がある時だけ、authority_lost の再試行は logout を再実行', () => {
    const billing = read('src/main/runtime/BillingRuntime.ts')
    expect(billing).toContain("purchaseRecoveryStartedAt = commercialEdition.hasPendingPurchase?.() === true ? Date.now() : null")
    expect(billing).toMatch(/previous\.cause === 'authority_lost' &&\s+previous\.cleanup === 'retry_required' && commercialEdition\?\.retryAccountCleanup\)[\s\S]{0,300}await commercialEdition\.retryAccountCleanup\(\)/u)
    const edition = read('src/main/commercial/edition.ts')
    expect(edition).toContain('retryAccountCleanup: () => logoutResources().then(() => undefined)')
    expect(edition).toContain('hasPendingPurchase: () => purchase.hasPendingAttempt()')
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
