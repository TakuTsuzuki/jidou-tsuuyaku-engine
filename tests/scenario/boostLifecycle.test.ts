/**
 * AP-94 (T2): 組み上げた main の Boost 状態機械を fake port で回す scenario テスト。
 *
 * 本物: BillingRuntime / ProcessingStateOwner / processingState / cloudHealth / credentials /
 *       meetingProcessingMode / compositionState(setter 経由で fake を差す)。
 * fake: listen(STT/翻訳の実体は無い。lane と status だけ)、speak(常に idle)、edition(Personal)、
 *       pipeline/llm(processingMode の箱)、settings、electron、fetch(cloud health probe)。
 *
 * 利用者から見える手順そのままの順序で IPC 本体(setMeetingProcessingMode / restoreDefaultProcessingMode)
 * を呼び、公開される MeetingProcessingState と実効 processingMode の両方を検査する。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppStatus } from '@shared/types'
import {
  localProcessing,
  processingPresentation,
  type CoreLaneSnapshot,
  type MeetingProcessingState
} from '@shared/processingState'

const harness = vi.hoisted(() => ({
  userDataDir: '/tmp/jido-scenario-userdata',
  mode: 'local' as 'local' | 'cloud',
  hydrate: null as null | ((options?: { retry?: boolean }) => Promise<void>)
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => harness.userDataDir,
    isPackaged: false,
    getLocale: () => 'ja',
    on: () => undefined
  },
  dialog: { showErrorBox: vi.fn() },
  Notification: class { static isSupported(): boolean { return false } }
}))
vi.mock('../../src/main/settings', () => ({
  loadSettings: () => ({ processingMode: 'local', uiLanguage: 'ja' }),
  saveSettings: () => undefined
}))
vi.mock('../../src/main/pipeline/llm', () => ({
  getProcessingMode: () => harness.mode,
  setProcessingMode: (mode: 'local' | 'cloud') => { harness.mode = mode },
  configureManagedCloudLlmProvider: () => undefined
}))
vi.mock('@edition/main', () => ({
  EDITION: 'personal',
  createCommercialEdition: () => ({
    relay: null,
    managedLlm: null,
    install: () => undefined,
    setBillingEventSink: () => undefined,
    hydrateCredential: (options?: { retry?: boolean }) => harness.hydrate?.(options) ?? Promise.resolve(),
    replaceDirectProviderCredential: async () => undefined,
    recoverPurchase: async () => undefined,
    handleDeepLink: async () => undefined
  })
}))

import {
  setListen,
  setSpeak,
  setLanguageRuntime,
  setPrepareFeatureStart
} from '../../src/main/runtime/compositionState'
import {
  bootCloudAuthority,
  bootCommercialEdition,
  bootProcessingStateOwner,
  checkBoostEntry,
  meetingStartedForBoost,
  processingSnapshot,
  restoreDefaultProcessingMode,
  setMeetingProcessingMode
} from '../../src/main/runtime/BillingRuntime'
import { getCloudHealth } from '../../src/main/cloudHealth'
import { setOpenAiCredentialAccessBlocked, setStoredOpenAiApiKey } from '../../src/main/credentials'

const IDLE: CoreLaneSnapshot = { remoteStt: 'unavailable', myStt: 'unavailable', translation: 'local', minutes: 'unavailable' }

/** 会議の lane は「listening かつ 実効 cloud」なら cloud、それ以外は local。 */
class FakeListen {
  status: AppStatus = { listening: false, processingState: localProcessing({ kind: 'checking' }) } as AppStatus
  restartFailures = 0
  sttReady = true
  /** AP-97: cloud への再起動後、STT ready が遅れて立つまでの時間(0=即時) */
  sttReadyDelayMs = 0
  /** AP-97: 議事録 lane が cloud になるか(OpenAI probe 失敗の模擬) */
  minutesCloud = true
  onCoreLanesChanged?: () => void
  /** 処理モード切替(applyProcessingModeChange)の記録。mode は呼ばれた時点の実効モード */
  modeChanges: Array<{ mode: string; defer?: boolean }> = []
  messages: string[] = []
  getStatus(): AppStatus { return { ...this.status } }
  getLangs(): { meetingLang: string; myLang: string } { return { meetingLang: 'en', myLang: 'ja' } }
  setProcessingDegradedSink(): void { /* 事実の sink は runtime が登録する */ }
  setProcessingState(state: MeetingProcessingState): void { this.status = { ...this.status, processingState: state } }
  setBoostEntry(): void { /* owner 経由でのみ更新する(production と同じ) */ }
  setBoostDegraded(): void { /* 同上 */ }
  currentMeetingId(): string | null { return this.status.listening ? 'meeting-1' : null }
  announceMessage(message: string): void { this.messages.push(message) }
  logMeetingMeta(): void { /* noop */ }
  async refreshProviders(): Promise<void> { /* noop */ }
  async refreshMinutesProvider(): Promise<boolean> { return harness.mode === 'cloud' && this.minutesCloud }
  async applyProcessingModeChange(options: { deferAudioUntilProcessingCommit?: boolean } = {}): Promise<void> {
    this.modeChanges.push({ mode: harness.mode, defer: options.deferAudioUntilProcessingCommit })
    if (this.restartFailures > 0) {
      this.restartFailures -= 1
      this.sttReady = false
      throw new Error('synthetic processing-mode change failure')
    }
    if (this.sttReadyDelayMs > 0 && harness.mode === 'cloud') {
      // cloud 切替の直後に STT ready が立っていない状況(他要因の認識準備中)を模擬する。自動復帰で lane 事実が変わる
      this.sttReady = false
      setTimeout(() => { this.sttReady = true; this.onCoreLanesChanged?.() }, this.sttReadyDelayMs)
      return
    }
    this.sttReady = true
  }
  holdProviderEffectsUntilProcessingCommit(): void { /* noop */ }
  releaseProviderEffectsAfterProcessingCommit(): void { /* noop */ }
  processingLaneSnapshot(): CoreLaneSnapshot {
    if (!this.status.listening) return IDLE
    // S69-2: en/ja は Apple STT(端末内)。Boost で cloud になる必須 lane は議事録
    return { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: harness.mode === 'cloud' && this.minutesCloud ? 'cloud' : 'local' }
  }
  cloudCoreReady(): boolean { return this.status.listening && this.sttReady && harness.mode === 'cloud' && this.minutesCloud }
}

const speak = {
  phaseNow: () => 'idle' as const,
  waitUntilIdle: async () => undefined,
  stopForLocalMode: async () => undefined,
  stopLive: async () => undefined,
  cancel: () => undefined,
  stopForMeetingEnd: async () => undefined
}

let listen: FakeListen
let fetchOk = true
const fetchMock = vi.fn(async () => {
  if (!fetchOk) throw new TypeError('fetch failed')
  return { ok: true, status: 200 }
})

const snapshot = () => processingSnapshot()
const kind = () => snapshot().kind
const busy = () => processingPresentation(snapshot()).boostBusy
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20))

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock)
  listen = new FakeListen()
  setListen(listen as never)
  setSpeak(speak as never)
  setLanguageRuntime(null)
  setPrepareFeatureStart(async () => true)
  setStoredOpenAiApiKey('sk-scenario')
  bootCommercialEdition({ processingMode: 'local' } as never)
  bootProcessingStateOwner({ personalSessionSettleMs: 300 })
  bootCloudAuthority()
})

beforeEach(async () => {
  fetchOk = true
  harness.mode = 'local'
  harness.hydrate = null
  listen.status = { listening: false, processingState: localProcessing({ kind: 'checking' }) } as AppStatus
  listen.restartFailures = 0
  listen.sttReadyDelayMs = 0
  listen.minutesCloud = true
  listen.onCoreLanesChanged = undefined
  listen.restartCalls = []
  listen.messages = []
  setStoredOpenAiApiKey('sk-scenario')
  setOpenAiCredentialAccessBlocked(false)
  bootProcessingStateOwner({ personalSessionSettleMs: 300 })
  bootCloudAuthority() // hook は reconciler を作り直すたびに繋ぎ直す(cloudHealth.onChange は追記)
  getCloudHealth().refresh()
  await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(true))
  await vi.waitFor(() => expect(snapshot().kind).toBe('local'))
})

afterEach(() => {
  vi.clearAllTimers()
})

/** 会議開始(startListen の boost_ready→startBoost 経路は AudioRuntime 側なので、ここでは local 会議として開始) */
async function startMeetingLocal(): Promise<void> {
  listen.status = { ...listen.status, listening: true }
  await meetingStartedForBoost()
}

async function stopMeeting(): Promise<void> {
  listen.status = { ...listen.status, listening: false }
  await restoreDefaultProcessingMode()
}

describe('R5/B3: Boost ON → OFF → 停止 → 再開 → Boost ON(AP-93)', () => {
  it('停止後の入場判定が終端し、クラウドボタンは押せる状態に戻り、再有効化できる', async () => {
    await startMeetingLocal()
    await setMeetingProcessingMode('cloud')
    expect(kind()).toBe('boost_active')
    expect(harness.mode).toBe('cloud')

    await setMeetingProcessingMode('local')
    expect(kind()).toBe('local')
    expect(harness.mode).toBe('local')

    await stopMeeting()
    expect(kind()).toBe('local')
    // AP-93: checking のまま残らない(=ボタン disabled にならない)
    await vi.waitFor(() => expect(busy()).toBe(false))
    expect((snapshot() as Extract<MeetingProcessingState, { kind: 'local' }>).entry.kind).toBe('ready')

    await startMeetingLocal()
    await setMeetingProcessingMode('cloud')
    expect(kind()).toBe('boost_active')
    expect(harness.mode).toBe('cloud')
  })
})

describe('R6/B4: Boost 会議中の cloud health 再評価(設定保存)で縮退しない(AP-94 #1)', () => {
  it('refresh() の checking 通知は障害ではない: boost_active と実効 cloud を維持する', async () => {
    await startMeetingLocal()
    await setMeetingProcessingMode('cloud')
    expect(kind()).toBe('boost_active')
    const changesBefore = listen.modeChanges.length

    getCloudHealth().refresh() // SETTINGS_SET が行っていた再評価
    expect(kind()).toBe('boost_active')
    expect(harness.mode).toBe('cloud')
    await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(true))
    await settle()
    expect(kind()).toBe('boost_active')
    expect(harness.mode).toBe('cloud')
    // Local への切替が走っていない
    expect(listen.modeChanges.slice(changesBefore).some((call) => call.mode === 'local')).toBe(false)
  })
})

describe('R7/B6: 待機中 Boost ready → 到達性失敗 → 回復(AP-94 #3)', () => {
  it('idle の boost_degraded は活性回復で boost_ready へ戻る', async () => {
    await setMeetingProcessingMode('cloud')
    expect(kind()).toBe('boost_ready')

    fetchOk = false
    getCloudHealth().noteApiFailure()
    await vi.waitFor(() => expect(kind()).toBe('boost_degraded'))
    expect((snapshot() as Extract<MeetingProcessingState, { kind: 'boost_degraded' }>).meeting).toBe('idle')

    fetchOk = true
    getCloudHealth().noteApiFailure()
    await vi.waitFor(() => expect(kind()).toBe('boost_ready'))
  })
})

describe('R8/B7: 停止 cleanup 失敗 → 「停止を再試行」で端末内へ戻る(AP-94 #4)', () => {
  it('retry_required は前回の cause で再試行され、owner に捨てられない', async () => {
    await startMeetingLocal()
    await setMeetingProcessingMode('cloud')
    expect(kind()).toBe('boost_active')

    listen.status = { ...listen.status, listening: false }
    listen.restartFailures = 1
    await expect(restoreDefaultProcessingMode()).rejects.toThrow()
    expect(snapshot()).toMatchObject({ kind: 'boost_leaving', cleanup: 'retry_required', cause: 'meeting_ended' })
    expect(busy()).toBe(false) // 「停止を再試行」ボタンは押せる

    await setMeetingProcessingMode('local') // = 再試行
    expect(kind()).toBe('local')
    await vi.waitFor(() => expect(busy()).toBe(false))
  })
})

describe('R10/B5: Keychain 再試行の成功は cloud health を新キーで引き直す(AP-94 #2)', () => {
  it('起動時のキー不在 probe 失敗を持ち越さず、再試行直後の入場判定が ready になる', async () => {
    setStoredOpenAiApiKey('')
    getCloudHealth().refresh() // キー無しで probe → service 失敗
    await vi.waitFor(() => expect(getCloudHealth().isActive()).toBe(false))
    setOpenAiCredentialAccessBlocked(true)
    harness.hydrate = async (options) => {
      expect(options?.retry).toBe(true)
      setStoredOpenAiApiKey('sk-after-retry')
    }
    await checkBoostEntry()
    const state = snapshot()
    expect(state.kind).toBe('local')
    expect((state as Extract<MeetingProcessingState, { kind: 'local' }>).entry.kind).toBe('ready')
  })
})

describe('AP-97: Personal の session 確立は一回きりの判定でなく lane 事実の settle を待つ', () => {
  it('cloud 切替直後に STT ready が立っていなくても、自動復帰が届けば boost_active になる', async () => {
    await startMeetingLocal()
    listen.sttReadyDelayMs = 80
    await setMeetingProcessingMode('cloud')
    // 判定の瞬間は未確立=starting(busy)。degraded/サポートへ に固定されない
    expect(kind()).toBe('boost_starting')
    await vi.waitFor(() => expect(kind()).toBe('boost_active'))
    expect(harness.mode).toBe('cloud')
    // 監視は片付き、hook は boot が張った既定(lane 変化 → kick)へ戻っている
    expect(typeof listen.onCoreLanesChanged).toBe('function')
  })

  it('議事録 lane が settle 期限まで cloud にならなければ provider_unavailable(再接続で引き直せる)へ縮退し、再要求で回復する', async () => {
    await startMeetingLocal()
    listen.minutesCloud = false
    await setMeetingProcessingMode('cloud')
    await vi.waitFor(() => expect(kind()).toBe('boost_degraded'))
    const degraded = snapshot() as Extract<MeetingProcessingState, { kind: 'boost_degraded' }>
    expect(degraded.reason).toBe('provider_unavailable')
    expect(degraded.recovery).toBe('after_user_action')
    expect(processingPresentation(degraded).boostReason).toMatchObject({ action: 'retry' })
    // 縮退後は provider を端末内へ戻している(表示と実態の一致)
    await vi.waitFor(() => expect(harness.mode).toBe('local'))

    // 利用者の「再接続」= cloud の再要求。古い attempt は捨てられ、新しい session が確立する
    listen.minutesCloud = true
    await setMeetingProcessingMode('cloud')
    await vi.waitFor(() => expect(kind()).toBe('boost_active'))
    expect(harness.mode).toBe('cloud')
  })
})

