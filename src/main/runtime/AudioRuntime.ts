import { app, shell, systemPreferences, powerMonitor } from 'electron'
import { MeetingIdleController } from './MeetingIdleController'
import { MeetingTopicWatch } from './MeetingTopicWatch'
import type { MeetingIdleState } from '@shared/meetingIdle'
import { join } from 'node:path'
import type {
  ListenOptions,
  LoopbackResult,
  ProcessingMode,
  SetupSummary,
  AppStatus
} from '@shared/types'
import { config } from '../config'
import { probeAppleSpeechReadiness } from '../pipeline/stt/appleSpeech'
import { startDebugServer } from '../debugServer'
import { audioRoute } from '../audioRoute/runtime'
import { appRoot } from '../paths'
import { meetingStamp } from '@shared/stamp'
import { toArrayBuffer, rmsInt16 } from '@shared/pcm'
import { ListenPipeline } from '../listen'
import { getOnDeviceLlm, getProcessingMode } from '../pipeline/llm'
import { getOpenAiApiKey } from '../credentials'
// S33-2/S33-3: 外部プロセスの取得・全停止とデバイス操作は単一マネージャ(helperProcesses)経由
import {
  audioDeviceStatus,
  createAudioDeviceStatusReader,
  createAcousticEchoSession,
  createMicFeed,
  ensureAudioDrivers,
  getMtLane,
  callObservation,
  removeLegacyAudioAggregate,
  startSystemTapSession
} from '../helperProcesses'
// S6-7: IPCは診断境界のみ呼び、CoreAudioの組立ては音声所有者に閉じる
import { runConfiguredVirtualMicSelfTest } from '../audio/diagnostics'
// S33-4a: マイク取込はmain所有のネイティブセッション(取込PCMはIPC境界を渡らない)
import { MicSessionController, type MicDeviceSnapshot } from '../audio/micSession'
import type { AcousticEchoSession } from '../audio/acousticEcho'
import { gainListenSttAfterAec, splitListenMicFrame } from '../audio/listenMicSignal'
import { resolveVirtualMicName } from '@shared/virtualMic'
import { SpeakController, type ConsecutiveReadiness } from '../speak'
import { admitSpeechUtterance } from '../speak/utteranceAdmission'
import {
  createMeetingSimultaneousFaultStop,
  createMeetingSimultaneousHandler,
  type MeetingSimultaneousHandlerDependencies
} from '../meetingProcessingMode'
import { LanguageBootstrap } from '../language/LanguageBootstrap'
import { LanguageRuntimeCoordinator } from '../language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from '../speak/languageSwitch'
import { prepareTranslationFeatureStart } from '../language/translationFeatureStart'
import { resolveTranslationFeatureAvailability, type QuotaState } from '../language/translationFeatureAvailability'
import { liveLostGuard, translationGuardText, startFailureGuard } from '@shared/translationGuard'
import type {
  TranslationFeature,
  TranslationFeatureAvailability
} from '../language/translationFeatureAvailability'
import {
  buildRecordingStartInput
} from '../audio/recordingStartInput'
import { startRecordingCore } from '../audio/startRecordingCore'
import {
  resolveLanguageCatalogForRuntime,
  selectApplicationForProcessingMode
} from '../language/runtimeCatalog'
import {
  createApplicationSelection,
  type CloudAttemptEpoch,
  type EpochPair,
  type RelayCloudAttemptEpoch,
  type RunnableCapabilitySelection
} from '@shared/languageProfile'
import { fromWireV1, toWireV1 } from '@shared/generated/languageCapabilities'
import { isSelectableLanguageId } from '@shared/coreLanguages'
import { listenLanguagePair } from '@shared/languagePreferences'
import { CaptureTapLifecycle, shouldStartSystemAudioTap } from '../runtimeAudioGate'
import { createListeningRecoverySubscription } from '../billing/listeningRecovery'

import {
  cockpit,
  commercialEdition,
  commercialUiPreviewRun,
  currentUiLanguage,
  languageBootstrap,
  languagePreferences,
  languageRuntime,
  languageUiParityRun,
  listen,
  localTranslationReadiness,
  meetingRuntime,
  setLanguageBootstrap,
  setLanguageRuntime,
  setListen,
  setPrepareFeatureStart,
  setRefreshTranslationGuards,
  setSpeak,
  speak
} from './compositionState'
import {
  applyPendingProcessingMode,
  applyProcessingMode,
  boostCloudActive,
  cloudReadyTransition,
  currentGeneration,
  meetingStartedForBoost,
  processingSnapshot,
  publishSimultaneousRuntime,
  purchaseRecoveryStartedAt,
  recoverPurchaseSingleFlight,
  relay,
  reportSessionFailure,
  restoreDefaultProcessingMode,
  setBoostAllowance,
  simultaneousIntent
} from './BillingRuntime'

let meetingIdle: MeetingIdleController | null = null
export const getMeetingIdleState = (): MeetingIdleState => meetingIdle?.snapshot() ?? null
export const respondToIdleWarning = (value: unknown): Promise<void> =>
  meetingIdle ? meetingIdle.respond(value) : Promise.reject(new Error('meeting-idle-not-ready'))
const noteMeetingInputLevel = (rms: number): void => meetingIdle?.observeInputLevel(rms)

/**
 * Phase 9 composition-root split (move-only): Audio runtime of the main process.
 *
 * Owns the ListenPipeline / SpeakController construction and their cross wiring,
 * the system-audio tap lifecycle (S40-1), the WebRTC AEC session (S64), the
 * MicSessionController (S33-4a), Apple speech asset readiness (S62), NinjaMic
 * self-test state, the Language Settings V2 runtime wiring (LanguageRuntime
 * Coordinator + safe switch boundary), the feature-start gate
 * (`prepareFeatureStart`, published to compositionState for Billing's Listen lane),
 * `startListening` (the one Start command shared by button and quick caption, A-12/
 * A-16), and the audio IPC bodies (RECORDING_SET, LISTEN_STOP, THREAD_RESET,
 * SPEAK_LIVE, SETUP_RUN, SETUP_DIAG). Bodies were moved verbatim
 * from `src/main/index.ts`.
 *
 * CORE-2/CORE-3 semantics are untouched: capture -> STT ingest and default-device
 * handling are exactly the calls index.ts made. Imports `compositionState` and
 * `BillingRuntime` only; never `UiIpcRegistry`.
 */

/** Read by the quit cleanup in index.ts. */
export let mic: MicSessionController | null = null
let acousticEcho: AcousticEchoSession | null = null
export let listenTapLifecycle: CaptureTapLifecycle | null = null
let latestNinjaMicSelfTest: LoopbackResult = 'unavailable'

/**
 * S7-12: マイク権限の確認と要求(macOS TCC)。
 * 開発時はdev用Electronの既得権限で動くため欠落が露見しないが、パッケージ版は
 * 独自バンドルIDで権限が未決定のまま。Chromiumのキャプチャは権限なしでも
 * 「無音フレーム」を返す経路があり、書き起こし全滅として現れる(実地)。
 * 未決定ならOSプロンプトを出し、拒否済みならユーザーへ設定手順を告知する。
 */
async function ensureMicAccess(): Promise<boolean> {
  if (languageUiParityRun || process.platform !== 'darwin') return true
  const status = systemPreferences.getMediaAccessStatus('microphone')
  console.log(`[mic] access status: ${status}`)
  if (status === 'not-determined') {
    const granted = await systemPreferences.askForMediaAccess('microphone')
    console.log(`[mic] access ${granted ? 'granted' : 'denied'} by prompt`)
    if (granted) return true
  } else if (status === 'granted') {
    return true
  }
  listen.announceMessage(
    '⚠ マイクへのアクセスが許可されていません。システム設定 > プライバシーとセキュリティ > マイク で「自動通訳くん」を許可して、アプリを再起動してください'
  )
  return false
}

/** Status-only permission recheck used after journal/STT preparation. */
function hasMicAccess(): boolean {
  return languageUiParityRun ||
    process.platform !== 'darwin' ||
    systemPreferences.getMediaAccessStatus('microphone') === 'granted'
}

/**
 * S40-1(AP-26): ヘルパーが生きたまま無音を流し続ける故障の自己修復。
 * exitしないためsystemTap内の再起動機構では救えないので、所有者が張り替える。
 * 発火条件と回数上限はListenPipeline側(config.captureHealth)が持つ。
 */
function restartListenTap(): void {
  if (!listen.getStatus().listening) return
  void listenTapLifecycle?.restart().then((result) => {
    if (!result.ok && listen.getStatus().listening) {
      listen.announceMessage(
        '会議音声タップの自動復帰に失敗しました。録音は停止してから再開してください'
      )
    }
  })
}

/** S40-1: マイク権限の設定画面(案内だけでは直せないため導線を開く。1起動につき1回) */
let micSettingsOpened = false
function openMicPrivacySettings(): void {
  if (micSettingsOpened || process.platform !== 'darwin') return
  micSettingsOpened = true
  void shell
    .openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone')
    .catch(() => {})
}

/** Language Settings V2 controller bootstrap over the runtime catalog. */
export function bootLanguageBootstrap(): void {
  const languageCatalog = resolveLanguageCatalogForRuntime(process.env, app.isPackaged)
  setLanguageBootstrap(new LanguageBootstrap(
    app.getPath('userData'),
    languageCatalog
  ))
}

/** S6-11 route recovery, then the ListenPipeline (relay providers when admitted). */
export function bootListenPipeline(): void {
  // S6-11: 経路の調停器を起こす。生成と同時に journal を読み、前回の復元責務を回収する
  audioRoute()

  setListen(new ListenPipeline(() => cockpit, {
    aiOutIntervals: () => (speak ? speak.aiOutIntervals() : []),
    onForceResume: () => {
      if (speak && speak.phaseNow() !== 'idle') speak.cancel()
    },
    minutesTranslator: getMtLane('minutes')
  }))
}

/**
 * Listen sinks, the S64 AEC session, the S40-1 tap lifecycle and the
 * SpeakController with its Listen cross wiring. Runs after bootProcessingStateOwner.
 */
export function bootCaptureAndSpeak(settings: import('@shared/types').UserSettings): void {
  // S64: system tapをfar-end、実マイクをnear-endとしてWebRTC AEC3へ投入する。
  // STT lane gainはAEC後だけに掛け、録音・相関証拠はraw micを保持する。
  acousticEcho = createAcousticEchoSession('listen', {
    maxLatencyMs: config.listen.acousticEcho.maxLatencyMs,
    maxReferenceSkewMs: config.listen.acousticEcho.maxReferenceSkewMs,
    referenceWaitMs: config.listen.acousticEcho.referenceWaitMs,
    restartDelayMs: config.listen.acousticEcho.restartDelayMs,
    readyTimeoutMs: config.listen.acousticEcho.readyTimeoutMs,
    onFrame: (processed) => {
      listen.pushMyAudio(gainListenSttAfterAec(processed))
    },
    onMessage: (message) => listen.announceMessage(message)
  })
  if (languageUiParityRun && process.env.JIDO_E2E_HEADER_ISSUE === '1') {
    listen.announceMessage('NinjaMic diagnostics ABI: Command failed: /Users/private/workspace/vendor/bin/helper --token secret')
    listen.setSystemIssue({
      code: 'audio-output-setup',
      messageId: 'audio-output-check-failed'
    })
  }
  listenTapLifecycle = new CaptureTapLifecycle({
    ensurePermission: async () => hasMicAccess(),
    timeoutMs: 10_000,
    startTap: () => {
      if (!shouldStartSystemAudioTap(false, languageUiParityRun)) {
        return { ready: Promise.resolve(true), stop: () => undefined }
      }
      // S6-10(v2)/S35-8: 会議音声の録音はListen所有の会議フォルダ録音(remote ch)へ配る。
      return startSystemTapSession(
        'listen',
        join(appRoot, 'vendor/bin/audio-tap'),
        (pcm, timing) => {
          acousticEcho?.pushRemote(pcm, timing)
          // remote STT/recordingは従来どおりsystem tapのraw PCMを受け取る。
          listen.pushAudio(toArrayBuffer(pcm))
        },
        (msg) => listen.announceMessage(`会議音声タップ: ${msg}`)
      )
    }
  })
  listen.setBrief(settings.meetingBrief) // R12: 保存済みの会議ブリーフ(議題・用語集)を復元
  setSpeak(new SpeakController(
    () => cockpit,
    (): ListenOptions => listen.getLangs(),
    listen.getStore(),
    // S4-2/S7-4: フェーズをListenへ連動(meチャンネルの投入判定)+取込セッションの区間制御
    (phase) => {
      listen.setSpeakPhase(phase)
      mic?.setPhase(phase)
      // relay の lane(Listen/同時通訳)は同時通訳の意図の調停が cloud attempt で持つ(S3)。
      // 旧 relay.setMode('listen') は mode を変えない no-op だったので置かない
      if (phase === 'idle') applyPendingProcessingMode()
    },
    // 自分のAI発話も発言ログ・議事録へ記録
    // S4-6: idはSpeak側が採番。送達補正(同一idの再呼び出し)が同じセグメントを上書きする
    // S35 Phase2: windowは発話の実区間(me行のstartMs/endMs実尺。補正呼び出しでは来ない)
    (id, source, spoken, window, speechOutcome, translationFailure) =>
      listen.addSpeakSegment(id, source, spoken, window, speechOutcome, translationFailure),
    (message) => listen.announceMessage(message),
    // S6-8: 通訳モード区間の実マイク名(取込セッションの解決優先+表示用)
    (label) => {
      listen.setInterpreterMic(label)
      mic?.setRealMicLabel(label)
    },
    // S17-5: live中のme記録はS-Tが唯一の情報源。partialもListenと同じIPCで更新する
    (draft) => listen.addSpeakTranscript(draft),
    undefined,
    undefined,
    relay ?? undefined
  ))
  // AP-103 follow-up: 経路の開始失敗理由をスイッチの注釈へ(coordinator の reportStartFailure と対で使う)
  speak.setRouteFailureListener((reason) => { lastRouteFailureReason = reason })
  // AP-114 / S-A3: 同時通訳の成立後に続けられなくなったら(経路喪失・マイク取り込み/再接続の枯渇)、
  // 意図を OFF にして live を止め、理由をスイッチの注釈に残す
  speak.setLiveLostListener((reason) => {
    // S3(監査 2026-09-24): 障害停止も利用者の OFF と同じ停止経路を通す(意図 OFF・再開許可の取消・
    // 静かな停止・relay の Listen への格下げ)。スイッチの注釈は off の公開より前に残す(AP-103)
    // 監査 2026-09-29: 成立後の停止を開始の失敗(経路を切り替えられなかった)と取り違えない
    rememberSimultaneousFailure(liveLostGuard(reason))
    void simultaneousFaultStop().catch((error: unknown) => {
      listen.announceMessage(`同時通訳の停止に失敗: ${(error as Error).message}`)
    })
  })
  // D-10: Listen の保険ウォッチドッグは speak 自身の期限(既知尺+余裕)を過ぎるまで発火しない
  listen.setSpeakWatchdogDeadline(() => speak.phaseWatchdogDeadline())
  // S35-8: aiチャンネル録音の書き込み先はListenが所有する現在の会議フォルダ
  speak.aiAudioTarget = () => listen.aiAudioTarget()
  speak.onInputLevel = noteMeetingInputLevel
  listen.onInputLevel = noteMeetingInputLevel
  // Standalone speech uses a local scope; an active/stopping meeting remains
  // the owner when present. Neither admission path starts remote audio.
  speak.admitConsecutiveUtterance = admitConsecutiveUtterance
}

const selectRuntimeCapability = (
  pair: Parameters<typeof createApplicationSelection>[0],
  mode: Parameters<typeof createApplicationSelection>[1],
  processingMode: ProcessingMode = getProcessingMode()
) => {
  if (!languageBootstrap) throw new Error('language_controller_unavailable')
  const cloud = processingMode === 'cloud'
  const cloudPath = cloud ? (relay ? 'relay' as const : 'direct' as const) : false
  return selectApplicationForProcessingMode(
    pair,
    mode,
    processingMode,
    cloudPath,
    languageBootstrap.catalog
  )
}
const toListenOptions = (selection: {
  pair: { myLanguage: string; meetingLanguage: string }
}): ListenOptions => {
  if (
    !isSelectableLanguageId(selection.pair.myLanguage) ||
    !isSelectableLanguageId(selection.pair.meetingLanguage)
  ) {
    throw new Error('language_not_selectable')
  }
  return {
    myLang: toWireV1(selection.pair.myLanguage),
    meetingLang: toWireV1(selection.pair.meetingLanguage)
  }
}

// D-3: 言語の組の導き方は main・画面・字幕で1つ(listenLanguagePair)
const preferencesToListenOptions = (): ListenOptions => listenLanguagePair(languagePreferences.snapshot)

/** S3: 同時通訳 OFF の再開許可の取り消し先(bootLanguageRuntime で結線) */
let languageSwitchBoundary: SpeakLanguageSwitchBoundary | null = null
let featureLanguageBootstrap: LanguageBootstrap
let featureLanguageRuntime: LanguageRuntimeCoordinator

/** LanguageRuntimeCoordinator over listen/speak with the safe switch boundary. */
export function bootLanguageRuntime(): void {
  const runtimeLanguageBootstrap = languageBootstrap
  // AP-103 / AP-128: 言語設定が変わるたびに通訳(同時・逐次)の開始ゲートを再公開する(開始時に初めて拒否しない)
  languagePreferences.subscribe(() => { forgetSimultaneousStartFailure(); publishTranslationGuards() })
  const switchBoundary = new SpeakLanguageSwitchBoundary({
    phaseNow: () => speak.phaseNow(),
    waitUntilIdle: () => speak.waitUntilIdle(),
    stopLiveInput: () => speak.stopLiveInputForLanguageSwap(),
    cancelUnsentLive: () => speak.cancelUnsentLiveForLanguageSwap(),
    drainCommittedLive: () => speak.drainCommittedLiveForLanguageSwap(),
    applySelection: async (activeEpoch) => {
      const pending = runtimeLanguageBootstrap.controller.snapshot.pending
      if (!pending || pending.activeEpoch !== activeEpoch) return
      // local-required selections publish once from prepareLocal below, after
      // the provider is ready. Cloud-only selections have no local publisher,
      // so the safe boundary is their sole audio-runtime publication point.
      if (pending.applications.local.kind === 'required') return
      await listen.setLangsLive(toListenOptions(pending))
      speak.onLangsChanged()
    },
    // S3: 境界で live を止めた時点の意図(世代つき)。OFF・経路喪失・入力喪失は requestOff で世代を進める
    liveIntent: () => {
      const token = simultaneousIntent.currentToken()
      return token ? { stillOn: () => simultaneousIntent.isCurrent(token) } : null
    },
    resumeLive: async () => { await speak.startLive() }
  })
  languageSwitchBoundary = switchBoundary
  const runtimeCoordinator = new LanguageRuntimeCoordinator(languageBootstrap.controller, {
    select: selectRuntimeCapability,
    prepareLocal: async (selection) => ({
      publish: async () => {
        await listen.setLangsLive(toListenOptions(selection))
        speak.onLangsChanged()
      },
      close: async () => undefined
    }),
    boundary: switchBoundary,
    setCloudAttempt: async (attempt: CloudAttemptEpoch | null) => {
      if (!attempt) {
        await relay?.setCloudAttempt(null)
        return false
      }
      if (attempt.path === 'relay') {
        if (!relay) return false
        const meetingId = listen.currentMeetingId()
        if (!meetingId) return false
        const relayAttempt = attempt as RelayCloudAttemptEpoch
        return relay.currentCloudAttempt()
          ? relay.setCloudAttempt(relayAttempt)
          : relay.startMeeting(meetingId, relayAttempt)
      }
      // Personal direct: 認識と字幕翻訳は端末内のまま(S62-1/S69-2)。cloud 側の新 target は次の発話から有効で、
      // Listen の STT を張り直す必要は無い(張り直すと未確定の発話を失う)。
      return true
    },
    log: (change) => listen.logLanguageChange(change),
    publish: () => undefined,
    listen: {
      isRunning: () => listen.getStatus().listening,
      applyPair: async (pair) => {
        if (
          !isSelectableLanguageId(pair.myLanguage) ||
          (pair.meetingLanguage !== null && !isSelectableLanguageId(pair.meetingLanguage))
        ) return
        await listen.setLangsLive({
          myLang: toWireV1(pair.myLanguage),
          meetingLang: pair.meetingLanguage === null ? toWireV1(pair.myLanguage) : toWireV1(pair.meetingLanguage)
        })
      }
    }
  })
  setLanguageRuntime(runtimeCoordinator)
  featureLanguageBootstrap = languageBootstrap
  featureLanguageRuntime = runtimeCoordinator
}

const announceTranslationGuard = (
  result: Exclude<TranslationFeatureAvailability, { available: true }>
): void => {
  // AP-103: 文言の正本は shared/translationGuard。スイッチの無効理由と同じ文になる
  // S4-7: 会議が動いていないときに「録音と文字起こしは継続します」と書かない(発話アシストは会議なしでも使える)
  listen.announceMessage(translationGuardText(result.reason, 'ja', { meetingActive: listen.getStatus().listening }))
  publishTranslationGuards()
}

const sameRuntimeSelection = (
  current: EpochPair,
  next: RunnableCapabilitySelection
): boolean => (
  current.pair.myLanguage === next.pair.myLanguage &&
  current.pair.meetingLanguage === next.pair.meetingLanguage &&
  current.mode === next.mode &&
  current.displayPath === next.displayPath
)

let languageRuntimeTransitionDepth = 0
/**
 * 通訳機能の開始準備。拒否は開始ゲートの理由(guard)を添えて返す(S4-7: 逐次通訳は理由を発話アシストへ出す)。
 * guard absent = ゲート以外の理由(クラウド接続失敗等)。案内文は announceMessage が出す
 */
const startTranslationFeature = async (
  feature: TranslationFeature,
  requestedProcessingMode: ProcessingMode = getProcessingMode(),
  stillAuthorized: () => boolean = () => true
): Promise<ConsecutiveReadiness> => {
  if (feature === 'simultaneous') forgetSimultaneousStartFailure() // 押し直しで前回の失敗理由は消える
  let quotaAllowance: import('@shared/processingState').AllowancePresentation | null = null
  const availability = await prepareTranslationFeatureStart(feature, {
    preferences: () => languagePreferences.snapshot,
    path: () => requestedProcessingMode === 'cloud' ? 'cloud' : 'local',
    select: (pair, mode) => selectRuntimeCapability(pair, mode, requestedProcessingMode),
    context: async ({ feature: requestedFeature, pair, path, hasPairCapability }) => {
      const localPairReadiness = path === 'local' && pair &&
        isSelectableLanguageId(pair.myLanguage) &&
        isSelectableLanguageId(pair.meetingLanguage)
        ? await localTranslationReadiness.recheckBeforeFeatureStart({
            source: pair.myLanguage,
            target: pair.meetingLanguage
          })
        : 'unknown'
      let ninjaDevice: 'ready' | 'missing' | 'unavailable' = 'unavailable'
      let ninjaSelfTest: LoopbackResult = latestNinjaMicSelfTest
      if (requestedFeature === 'consecutive') {
        try {
          const deviceStatus = await audioDeviceStatus()
          const virtualMic = resolveVirtualMicName(
            deviceStatus.devices
              .filter((device) => device.inputs > 0 && device.outputs > 0)
              .map((device) => device.name),
            config.virtualMic.candidates
          )
          ninjaDevice = virtualMic ? 'ready' : 'missing'
          // AP-128: 合格以外の結果を覚えたままにしない。一度の無信号(会議アプリの占有・起動直後等)で
          // 逐次通訳が再起動まで永久に開始できなくなっていた。合格するまで押下ごとに測り直す
          if (virtualMic && latestNinjaMicSelfTest !== 'ok') {
            latestNinjaMicSelfTest = await runConfiguredVirtualMicSelfTest()
          }
          ninjaSelfTest = latestNinjaMicSelfTest
        } catch {
          ninjaDevice = 'unavailable'
          ninjaSelfTest = 'unavailable'
        }
      }
      const appleSpeechReady = pair !== null &&
        (await Promise.all([pair.myLanguage, pair.meetingLanguage].map(language =>
          isSelectableLanguageId(language)
            ? probeAppleSpeechReadiness(config.appleStt, toWireV1(language))
            : 'unsupported'))).every(readiness => readiness === 'installed')
      const quotaResolution = relay
        ? await commercialEdition?.resolveQuotaState?.(requestedFeature, {
            purchaseRecoveryStartedAt,
            now: Date.now()
          }) ?? { state: { kind: 'unknown' as const }, allowance: null }
        : { state: { kind: 'available' as const }, allowance: null }
      quotaAllowance = quotaResolution.allowance
      lastQuotaState = quotaResolution.state
      lastAppleSpeechReady = appleSpeechReady
      return {
        hasPairCapability,
        path,
        localPairReadiness,
        hasCredential: relay ? relay.configured() : getOpenAiApiKey() !== null,
        // Personal BYOK has no server quota lane and never calls LF-18.
        quotaState: quotaResolution.state,
        ninjaMic: { device: ninjaDevice, selfTest: ninjaSelfTest },
        appleSpeechReady,
        preferencesReadable: languagePreferences.snapshot.hydration === 'ready'
      }
    },
    authorize: async (selection) => {
      if (!stillAuthorized()) return
      const command = {
        expectedSnapshotRevision: featureLanguageBootstrap.controller.snapshot.snapshotRevision,
        selection
      }
      const current = featureLanguageBootstrap.controller.snapshot.committed
      if (current && sameRuntimeSelection(current, selection)) return
      languageRuntimeTransitionDepth++
      try {
        await featureLanguageRuntime.changeSelection(command)
      } finally {
        languageRuntimeTransitionDepth--
      }
    },
    // A cancelled Local/OFF command must not leave behind a warning for an
    // operation the user no longer requested.
    announce: (result) => {
      if (stillAuthorized()) announceTranslationGuard(result)
    }
  })
  if (!availability.available) return { ready: false, guard: availability }
  if (!stillAuthorized()) return { ready: false }
  if (requestedProcessingMode === 'cloud' && relay) {
    const accepted = await cloudReadyTransition
    if (!stillAuthorized()) return { ready: false }
    if (!accepted || !relay.available()) {
      listen.announceMessage('クラウドに接続できませんでした。会議は端末内処理で継続しています。')
      return { ready: false }
    }
    if (quotaAllowance && stillAuthorized()) setBoostAllowance(quotaAllowance)
  }
  return { ready: true }
}
const prepareFeatureStart = async (
  feature: TranslationFeature,
  requestedProcessingMode: ProcessingMode = getProcessingMode(),
  stillAuthorized: () => boolean = () => true
): Promise<boolean> => (await startTranslationFeature(feature, requestedProcessingMode, stillAuthorized)).ready
setPrepareFeatureStart(prepareFeatureStart)

// ---- AP-103: 同時通訳の開始ゲートの現在値を、開始時と同じ判定関数で先に公開する ----------
let lastQuotaState: QuotaState = { kind: 'available' }
let lastAppleSpeechReady = true

/**
 * 開始時の `prepareFeatureStart('simultaneous','cloud')` と同じ `resolveTranslationFeatureAvailability` を、
 * いま手元にある事実(言語設定・capability・資格情報・直近の利用枠と音声認識準備)で評価する。
 * 非同期の再確認(利用枠・Apple 音声)は開始時にも行うので、ここは直近値で足りる。
 */
/**
 * 直近の押下で失敗した理由(AP-103 follow-up)。事前判定が available でも、押した後にしか分からない
 * 失敗(リース取得・helper・session)を「理由なしの OFF」にせず、次の押下までスイッチの注釈に残す。
 */
let lastSimultaneousStartFailure: ReturnType<typeof startFailureGuard> | null = null
let lastRouteFailureReason: string | null = null
export function rememberSimultaneousStartFailure(failure: unknown): void {
  // 押下後の失敗の中身は注釈(閉じた理由)へ写すと消えるので、診断のため main のログに残す(本文・鍵は含まない)
  console.warn(`[simul] start failed: ${failure instanceof Error ? failure.message : String(failure)}`)
  rememberSimultaneousFailure(startFailureGuard(lastRouteFailureReason))
}
function rememberSimultaneousFailure(guard: ReturnType<typeof startFailureGuard>): void {
  lastSimultaneousStartFailure = guard
  lastRouteFailureReason = null
  publishTranslationGuards()
}
export function forgetSimultaneousStartFailure(): void {
  lastSimultaneousStartFailure = null
  lastRouteFailureReason = null
}

export function simultaneousGuardPreview(): TranslationFeatureAvailability {
  const snapshot = languagePreferences.snapshot
  const stored = snapshot.preferences
  const pair = { selfLanguage: stored.selfLanguage, otherLanguage: stored.otherLanguage }
  let hasPairCapability = false
  if (snapshot.hydration === 'ready' && stored.otherLanguage !== null && stored.otherLanguage !== stored.selfLanguage) {
    try {
      hasPairCapability = selectRuntimeCapability(
        { myLanguage: stored.selfLanguage, meetingLanguage: stored.otherLanguage }, 'simultaneous', 'cloud'
      ) !== null
    } catch {
      hasPairCapability = false
    }
  }
  const gate = resolveTranslationFeatureAvailability('simultaneous', pair, {
    hasPairCapability,
    path: 'cloud',
    localPairReadiness: 'installed',
    hasCredential: relay ? relay.configured() : getOpenAiApiKey() !== null,
    quotaState: relay ? lastQuotaState : { kind: 'available' },
    ninjaMic: { device: 'unavailable', selfTest: latestNinjaMicSelfTest },
    appleSpeechReady: lastAppleSpeechReady,
    preferencesReadable: snapshot.hydration === 'ready'
  })
  // 事前判定が通るのに前回の押下が失敗した: その理由を残す(事前判定が拒否ならそちらが優先)
  return gate.available && lastSimultaneousStartFailure ? lastSimultaneousStartFailure : gate
}

/** 逐次通訳の押下時と同じ処理経路の選び方(beforeConsecutiveStart と共有) */
const consecutiveProcessingMode = (): ProcessingMode => processingSnapshot().kind === 'boost_active' ? 'cloud' : 'local'

/**
 * AP-128: 逐次通訳の開始ゲートのうち、押す前に分かる理由だけを押下時と同じ判定関数で評価する。
 * 言語ペア・処理経路の対応(capability)・資格情報・言語設定の読取は手元の事実で決まる。
 * 押した後にしか分からない事実(NinjaMic の送出診断・音声認識の準備・端末内翻訳の言語データ・利用枠)は
 * ここでは「通る」とみなす(古い観測で押せなくしない)。押下時に判定し、拒否は terminal `not_started` の理由で返す
 */
export function consecutiveGuardPreview(): TranslationFeatureAvailability {
  const snapshot = languagePreferences.snapshot
  const stored = snapshot.preferences
  const pair = { selfLanguage: stored.selfLanguage, otherLanguage: stored.otherLanguage }
  const requestedMode = consecutiveProcessingMode()
  let selection: ReturnType<typeof selectRuntimeCapability> | null = null
  if (snapshot.hydration === 'ready' && stored.otherLanguage !== null && stored.otherLanguage !== stored.selfLanguage) {
    try {
      selection = selectRuntimeCapability(
        { myLanguage: stored.selfLanguage, meetingLanguage: stored.otherLanguage }, 'consecutive', requestedMode
      )
    } catch {
      selection = null
    }
  }
  // prepareTranslationFeatureStart と同じく、処理経路は静的な選択が決める(cloud 希望でも local へ倒れうる)
  const path = selection ? (selection.displayPath === 'local' ? 'local' : 'cloud') : requestedMode === 'cloud' ? 'cloud' : 'local'
  return resolveTranslationFeatureAvailability('consecutive', pair, {
    hasPairCapability: selection !== null,
    path,
    localPairReadiness: 'installed',
    hasCredential: relay ? relay.configured() : getOpenAiApiKey() !== null,
    quotaState: { kind: 'available' },
    ninjaMic: { device: 'ready', selfTest: 'ok' },
    appleSpeechReady: true,
    preferencesReadable: snapshot.hydration === 'ready'
  })
}

let lastConsecutiveGuardKey: string | null = null
/**
 * AP-103 / AP-128: 通訳(同時・逐次)の開始ゲートの現在値を status へ公開する。処理状態の公開(BoostRuntime)と
 * 言語設定の変更(AudioRuntime)の両方から呼ぶ
 */
export function publishTranslationGuards(): void {
  if (!listen) return
  const published = listen.getStatus()
  let simultaneousGuard = published.simultaneousGuard
  let consecutiveGuard = published.consecutiveGuard
  try {
    simultaneousGuard = simultaneousGuardPreview()
  } catch {
    // 判定自体の失敗は「有効」に倒さない(公開済みの値を残す)
  }
  try {
    consecutiveGuard = consecutiveGuardPreview()
  } catch {
    // 公開済みの値を残す(未計算なら押せる扱い)。押下時の判定が正で、拒否は理由つきで返る
  }
  const consecutiveKey = consecutiveGuard ? JSON.stringify(consecutiveGuard) : null
  if (consecutiveKey !== null && consecutiveKey !== lastConsecutiveGuardKey) {
    // 押下時の拒否表示は、理由の前提が変わったら古い。status より先に消す(古い理由が一瞬でも残らない順序)
    // speak は listen の直後に組み立てる。その隙間の公開では消すべき結果がまだ無い
    if (lastConsecutiveGuardKey !== null && speak) speak.dismissStartRefusal()
    lastConsecutiveGuardKey = consecutiveKey
  }
  listen.setTranslationGuards({ simultaneousGuard, consecutiveGuard })
}
setRefreshTranslationGuards(publishTranslationGuards)

/** E2E debug server (JIDO_E2E only) and the first-run mic permission prompt (S7-12). */
export function bootDiagnostics(
  ports: { setMeetingProcessingMode?: (mode: 'local' | 'cloud') => Promise<unknown> } = {}
): void {
  const setMeetingProcessingMode = ports.setMeetingProcessingMode
  // S9/V1/V2/V5: 実デバイスを切り替えずパイプラインへ直接注入する。
  // startDebugServer内でJIDO_E2E=1を必須にしているため、通常起動ではソケットを作らない。
  if (!languageUiParityRun) {
    void startDebugServer(listen, speak, {
      packaged: app.isPackaged,
      acousticEchoCounters: () => acousticEcho?.counters() ?? null,
      // S4-7: 画面のヘッダーと同じ言語設定コマンドで保存する(開始ゲートは保存された設定から判定する)。
      // 読込前の revision で書くと競合で断られる(新しい userData の起動直後)ので、読込を待ってから書く
      setLanguagePair: async ({ myLang, meetingLang }) => (await languagePreferences.execute({
        kind: 'set_pair',
        selfLanguage: fromWireV1(myLang),
        otherLanguage: meetingLang === 'auto' ? null : fromWireV1(meetingLang),
        expectedRevision: (await languagePreferences.hydrate()).preferences.revision
      })).ok,
      // S9-2b: 画面と同じ入口(IPC と同じ関数)。会議開始は Boost 調停へ届き、同時通訳は意図の調停を通る
      ui: setMeetingProcessingMode
        ? {
            startMeeting: () => startListening(),
            stopMeeting: () => stopListening(),
            setProcessingMode: (mode) => setMeetingProcessingMode(mode),
            setSimultaneous: (on) => speakLive(on)
          }
        : undefined
    }).catch((err) => {
      console.error(`E2E debug server failed: ${(err as Error).message}`)
    })
  }
  // V9のマイク上書き(JIDO_E2E_MIC)はmainの取込セッションが直接読む(下のMicSessionController)
  // S7-12: マイク中心の製品のため、初回起動時点で権限プロンプトを出す(会議中の不意の全滅を防ぐ)
  if (!languageUiParityRun) void ensureMicAccess()
}

// Listen(R15 タップ方式): button and quick-caption shortcut share this one
// command. Surface choice never creates a second audio/session owner.
let standaloneSpeechStop: { running: Promise<void> | null } | null = null
/** FIFO start/reset may await permission or disk I/O before a meeting owns admission. */
let standaloneSpeechTransition = false

export const admitConsecutiveUtterance = (id: string) => {
  if (standaloneSpeechStop || standaloneSpeechTransition) return null
  const scope = admitSpeechUtterance(meetingRuntime, id)
  if (scope && !meetingRuntime.currentToken()) {
    try {
      listen.prepareStandaloneSpeech()
    } catch (error) {
      scope.cancel()
      throw error
    }
  }
  return scope
}

/** One barrier owns standalone speech cancellation and its existing journal close. */
const stopStandaloneSpeech = (): Promise<void> => {
  if (standaloneSpeechStop?.running) return standaloneSpeechStop.running
  if (!standaloneSpeechStop && !listen.hasStandaloneSpeech()) return Promise.resolve()
  const owner = standaloneSpeechStop ??= { running: null }
  owner.running = Promise.allSettled([speak.stopForMeetingEnd(), listen.stop()])
    .then(results => {
      const errors = results.filter(result => result.status === 'rejected').map(result => result.reason)
      if (errors.length) throw new AggregateError(errors, 'standalone-speech-stop-incomplete')
      if (standaloneSpeechStop === owner) standaloneSpeechStop = null
    })
    .finally(() => { owner.running = null })
  return owner.running
}

export const startListening = async (): Promise<unknown> => {
    const input = buildRecordingStartInput(
      { systemAudioPermission: 'required', tapReadyTimeoutMs: 10_000 }
    )
    return meetingRuntime.start(async ({ activate, canCommit, stop }) => {
      if (standaloneSpeechTransition) throw new Error('speech-record-transition-pending')
      // L2: Boost の入場確認〜session 確立の settle(最大30秒)は取込の起動後に待つ
      let boostMeetingStart: Promise<void> = Promise.resolve()
      standaloneSpeechTransition = true
      try {
      await stopStandaloneSpeech()
      if (!canCommit()) return listen.getStatus()
      return await startRecordingCore(input, {
      currentStatus: () => listen.getStatus(),
      ensurePermission: async () => {
        if (!(await ensureMicAccess()) || !canCommit()) return false
        // A standalone operation that already entered before the permission
        // boundary must finish before prepareMeeting can activate a new owner.
        await stopStandaloneSpeech()
        return canCommit()
      },
      prepareMeeting: () => {
        // S43-2: 「次のセッションから反映」の反映点。旧実装はSpeakのidle遷移だけが
        // 反映点で、通訳(Fn/live)を使わないユーザーは録音の停止→開始でも
        // pendingが永久滞留した(設定文言と実装の不一致)
        applyPendingProcessingMode()
        listen.setInitialCapabilitySelection(null)
        // S72-1: 開いているノートがあれば再開(stampはそのまま)。無ければ開始時刻で採番する
        if (!listen.hasOpenNote()) listen.setSessionStamp(meetingStamp(new Date()))
        let finalization: import('@shared/types').MeetingFinalizationOutcome = { kind: 'complete', issues: [] }
        activate({
          abortNonessential: () => speak.stopForMeetingEnd(),
          quiesceSources: () => listenTapLifecycle?.stop(),
          drainData: async () => {
            const previousOutcome = listen.getStatus().lastMeetingOutcome
            const cleanupErrors: unknown[] = []
            try {
              const status = await listen.stop()
              finalization = status.lastMeetingOutcome ?? {
                kind: 'failed',
                issues: [{ stage: 'translation', kind: 'error', reason: 'missing-meeting-finalization' }]
              }
            } catch (error) {
              cleanupErrors.push(error)
              const outcome = listen.getStatus().lastMeetingOutcome
              finalization = {
                kind: 'failed',
                issues: [
                  ...(outcome !== previousOutcome ? outcome?.issues ?? [] : []),
                  { stage: 'drain', kind: 'error', reason: `listen-stop:${error instanceof Error ? error.message : 'failed'}` }
                ]
              }
            }
            // Preserve terminal provider finals before revoking relay, even if Listen cleanup failed.
            try {
              await relay?.stopMeeting()
            } catch (error) {
              cleanupErrors.push(error)
              finalization = {
                kind: 'failed',
                issues: [...finalization.issues, {
                  stage: 'release', kind: 'error', reason: `relay-stop:${error instanceof Error ? error.message : 'failed'}`
                }]
              }
            }
            if (finalization.issues.some(issue => issue.stage === 'remote-close' || issue.stage === 'my-close')) {
              cleanupErrors.push(new Error('provider-close-incomplete'))
            }
            if (cleanupErrors.length > 0) throw new AggregateError(cleanupErrors, 'meeting-drain-incomplete')
          },
          finalizeArtifacts: () => finalization,
          releaseResources: () => languageRuntime?.endMeeting()
        })
      },
      startListen: async () => {
        const status = await listen.start(preferencesToListenOptions())
        if (!status.listening) {
          // AP-94: stopListening と同じ afterStop を通し、boost_ready/boost_starting を残さない
          await stop('user')
          await restoreDefaultProcessingMode().catch(() => undefined)
          return listen.getStatus()
        }
        // 会議開始の事実。Boost 選択済みなら調停が fresh な入場確認→provider 切替→session 確立→boost_active を導く
        // (root 状態モデル §8 MEETING_STARTED / ENTRY_RECHECK_READY / SESSION_READY)。事実は即時に渡し、
        // settle は tap 起動後(afterCapture)に待つ(監査 L2: 旧実装は待つ間 相手ch を取り込まなかった=CORE-2)
        boostMeetingStart = meetingStartedForBoost()
        boostMeetingStart.catch(() => undefined)
        return listen.getStatus()
      },
      startTap: async () => {
        const result = await listenTapLifecycle?.start()
        return result ?? { ok: false, reason: 'tap_start_failed' }
      },
      afterCapture: () => boostMeetingStart,
      announceTapFailure: () => listen.announceMessage(
        '会議音声の取得を開始できませんでした。システムオーディオ録音の許可を確認して再度開始してください'
      ),
      rollback: async () => {
        await stop('user')
        // AP-94: tap開始失敗のrollbackは stopListening を通らない。処理状態の復帰も同じ形で行う
        await restoreDefaultProcessingMode().catch(() => undefined)
        return listen.getStatus()
      },
      canCommit
      })
      } finally {
        standaloneSpeechTransition = false
      }
    })
}

/** IPC RECORDING_SET body. S47: 録音(音声の永続保存)のセッション単位オプトイン。既定オフ=文字起こし・議事録のみ */
export async function setRecording(value: unknown): Promise<void> {
  const request = typeof value === 'object' && value !== null ? value as Record<string, unknown> : {}
  const enabled = request.enabled === true
  if (enabled && (request.policyVersion !== 'recording-v1' ||
    typeof request.attestedAt !== 'string' || !Number.isFinite(Date.parse(request.attestedAt)) ||
    !listen.currentMeetingId())) throw new Error('recording_authorization_required')
  if (enabled) {
    const meetingId = listen.currentMeetingId()
    if (!meetingId) throw new Error('recording_authorization_required')
    await listen.setRecordingEnabled(true, {
      policyVersion: request.policyVersion as string,
      attestedAt: request.attestedAt as string,
      meetingId
    })
    return
  }
  // All four admissions are detached synchronously before either close is
  // awaited: remote, mic, AI-sequential and AI-live.
  const aiClose = speak.disableRecordingPersistence()
  const meetingClose = listen.setRecordingEnabled(false)
  const closed = await Promise.allSettled([aiClose, meetingClose])
  const failed = closed.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (failed.length > 0) {
    listen.noteRecordingCloseIncomplete(['ai-sequential', 'ai-live'], failed[0].reason)
    throw new Error('recording_close_incomplete')
  }
}

/** IPC LISTEN_STOP body. */
export async function stopListening(): Promise<AppStatus> {
  const externalStop = meetingIdle?.beginExternalStop() ?? null
  let stopped = false
  try {
    const [result] = await Promise.all([
      meetingRuntime.stop('user', restoreDefaultProcessingMode),
      stopStandaloneSpeech()
    ])
    stopped = meetingInputStopped()
    return { ...listen.getStatus(), ...(result ? { lastMeetingOutcome: result.artifact } : {}) }
  } finally {
    if (externalStop !== null) meetingIdle?.finishExternalStop(externalStop, !stopped)
  }
}

const meetingInputStopped = (): boolean => !standaloneSpeechStop && !meetingRuntime.hasPendingCleanup() &&
  !listen.getStatus().listening && speak.phaseNow() === 'idle' && !boostCloudActive()

/** IPC THREAD_RESET body. */
export async function resetThread(): Promise<void> {
  meetingIdle?.resetGrace()
  const stamp = meetingStamp(new Date())
  // S52-6: リセットもトグルOFF(RECORDING_SET)と同じ4系統(remote/mic/AI逐次/AI live)を
  // 閉じる。listen側2系統はresetThread内で閉じるが、AI側を閉じないとlive継続中の
  // 訳音声が「録音OFF表示」のまま旧会議フォルダへ書かれ続ける(リリース監査所見)
  const aiClose = speak.disableRecordingPersistence()
  let closed: PromiseSettledResult<void> = { status: 'fulfilled', value: undefined }
  try {
    await meetingRuntime.reset(async (canCommit) => {
      if (standaloneSpeechTransition) throw new Error('speech-record-transition-pending')
      standaloneSpeechTransition = true
      try {
        await stopStandaloneSpeech()
        if (canCommit()) await listen.resetThread(stamp, canCommit)
      } finally {
        standaloneSpeechTransition = false
      }
    })
  } finally {
    // AP-94: reset が拒否されても AI 録音 close の結果を必ず回収する(未処理 rejection にしない)
    ;[closed] = await Promise.allSettled([aiClose])
  }
  if (closed.status === 'rejected') {
    listen.noteRecordingCloseIncomplete(['ai-sequential', 'ai-live'], closed.reason)
  }
}

/**
 * S33-4a mic capture session, S40-1 tap repair, listening-change subscribers and
 * the consecutive feature gate on Speak. Runs after every IPC handler is registered.
 */
export function bootMicSession(): void {
  const fixtureDuration = (name: string, fallback: number): number => {
    const value = Number(process.env[name])
    return languageUiParityRun && process.env.JIDO_E2E === '1' &&
      Number.isFinite(value) && value >= 250 ? value : fallback
  }
  meetingIdle = new MeetingIdleController({
    quietMs: fixtureDuration('JIDO_E2E_IDLE_QUIET_MS', config.meetingIdle.quietMs),
    warningMs: fixtureDuration('JIDO_E2E_IDLE_WARNING_MS', config.meetingIdle.warningMs),
    now: () => performance.now(),
    listening: () => listen.getStatus().listening,
    busy: () => ['recording', 'translating', 'speaking'].includes(speak.phaseNow()),
    stop: async () => {
      await stopListening()
      if (!meetingInputStopped()) {
        throw new Error('meeting-stop-incomplete')
      }
    },
    onStopped: (reason) => {
      if (listen.getStatus().lastMeetingOutcome?.kind === 'complete') {
        listen.announceMessage(reason === 'topic'
          ? '会議が終わったようだったため、入力を終了しました。'
          : '無音が続いたため、入力を終了しました。')
      }
    },
    onContinued: () => topicWatch.restartInterval()
  })
  const topicWatch = new MeetingTopicWatch({
    intervalMs: fixtureDuration('JIDO_E2E_TOPIC_INTERVAL_MS', config.meetingTopic.intervalMs),
    check: config.meetingTopic,
    now: () => performance.now(),
    listening: () => listen.getStatus().listening,
    canSuggest: () => meetingIdle?.canSuggestEnd() ?? false,
    segments: () => listen.getTranscriptSegments(),
    judge: async ({ system, user }) => {
      const llm = await getOnDeviceLlm('meeting-end')
      if (!llm) return null
      const response = await llm.client.chat.completions.create({
        model: llm.fastModel,
        max_completion_tokens: 8,
        temperature: 0,
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
      })
      return response.choices[0]?.message?.content ?? null
    },
    suggest: () => { meetingIdle?.suggestEnd() }
  })
  const idleTimer = setInterval(() => {
    meetingIdle?.tick()
    topicWatch.tick()
  }, 1_000)
  const resetIdleGrace = (): void => meetingIdle?.resetGrace()
  powerMonitor.on('resume', resetIdleGrace)
  app.once('before-quit', () => {
    clearInterval(idleTimer)
    powerMonitor.removeListener('resume', resetIdleGrace)
  })
  // S9-6/S47: 配布用debugは読み取り専用・内容非保持。
  // 音声WAVはsetRecordingの会議単位opt-inを経てListenPipelineとAiAudioRecorderが書き込む。
  if (process.env.JIDO_DEBUG === '1') {
    console.log('[debug] content-free observation enabled (GET /state: state, counts, error class only)')
  }

  // S33-4a: 自分マイクの取込セッション(main所有のaudio-feed。S7-4のダッキング=
  // translating/speaking中の取込停止を含む区間制御はmicRouting.myMicCaptureActiveに従う)。
  // 旧: rendererのgetUserMedia取込→AUDIO_MIC_FRAME(IPC逆流)。撤去済み
  const publishDeviceStatus = (st: MicDeviceSnapshot): void => {
    const d = st.devices.find((x) => x.uid === st.defaultInput)
    listen.setSystemMic(d?.name ?? null)
    listen.setVirtualMic(
      resolveVirtualMicName(
        st.devices.map((x) => x.name),
        config.virtualMic.candidates
      )
    )
  }
  const micDeviceStatus = createAudioDeviceStatusReader('mic')
  mic = new MicSessionController({
    createFeed: (handlers) =>
      createMicFeed('mic', {
        outputRate: config.micCapture.outputRate,
        chunkFrames: config.micCapture.chunkFrames,
        ...handlers
      }),
    deviceStatus: micDeviceStatus.read,
    stopDeviceStatus: micDeviceStatus.stop,
    virtualMicCandidates: config.virtualMic.candidates,
    voiceProcessing: config.micCapture.voiceProcessing,
    // V9: 実マイク経路のクローズドループ検証。E2E起動時のみ取込デバイスを上書き
    e2eMicLabel: process.env.JIDO_E2E === '1' ? (process.env.JIDO_E2E_MIC ?? null) : null,
    watchIntervalMs: config.micCapture.deviceWatchMs,
    restartDelayMs: config.micCapture.restartDelayMs,
    maxRestartsPerMinute: config.micCapture.maxRestartsPerMinute,
    // live音声はVoiceAgentが直取込し、me書き言葉はS-Tが作るため、このフレームは
    // live中どちらにも流入しない(S17-3/S17-5。振り分けはrouteMicFrame)。
    // S64: raw16は全frame、逐次通訳のgain済み16k/Realtime raw24は消費時だけ変換する。
    // Listen meだけはraw 16kをAEC near-endへ入れ、結果を上のonFrameからSTTへ渡す。
    onFrame: (frame48, timing) => {
      const frames = splitListenMicFrame(frame48)
      noteMeetingInputLevel(rmsInt16(new Int16Array(frames.aecInput16)))
      // 録音同意はAECの最大200ms待ち後ではなく、capture時点で固定する。
      listen.pushMyRawAudio(frames.aecInput16)
      speak.pushAudio(frames)
      if (acousticEcho) acousticEcho.pushMic(frames.aecInput16, timing)
      else listen.pushMyAudio(frames.speakInput16)
    },
    onActiveMic: (label) => listen.setActiveMic(label),
    onDeviceStatus: publishDeviceStatus,
    onMessage: (message) => listen.announceMessage(message),
    // S40-1: デバイス切替でも直らない無音は権限/機構の疑い。状態を添えて案内し導線を開く
    micAuthStatus: () =>
      process.platform === 'darwin'
        ? systemPreferences.getMediaAccessStatus('microphone')
        : 'unknown',
    onCaptureBlocked: () => openMicPrivacySettings()
  })
  // D-9: 同時通訳の直接取り込みも、取り込み側の除外デバイス・通訳用実マイクと同じ入力でマイクを解決する
  speak.setCaptureHints(() => mic?.captureHints() ?? { deadNames: [], realMicLabel: null })
  // S40-1: 相手ch長時間無音のタップ張り替え(発火条件はListen側)
  listen.setRemoteRepair(restartListenTap)
  // E2EのdebugServer(/listen-start=listen.start直呼び)でも取込区間が追従するよう、
  // listening遷移はListenPipeline自身から購読する
  const recoverPurchaseOnListening = createListeningRecoverySubscription(
    recoverPurchaseSingleFlight
  )
  listen.onListeningChange = (listening) => {
    meetingIdle?.setListening(listening)
    // Stop capture first; then return already captured AEC frames while Listen still admits them.
    if (!listening) mic?.setListening(false)
    acousticEcho?.setActive(listening)
    if (listening) mic?.setListening(true)
    recoverPurchaseOnListening(listening)
  }
  speak.beforeConsecutiveStart = async () => {
    const processing = processingSnapshot()
    if (processing.kind === 'boost_admitting' || processing.kind === 'boost_starting' ||
      processing.kind === 'boost_leaving') {
      listen.announceMessage('処理モードの切り替え完了後に通訳を開始してください')
      return { ready: false }
    }
    // S4-7: 拒否理由(guard)は発話アシストへそのまま届く。押下のたびに NinjaMic 等を測り直す
    return startTranslationFeature('consecutive', consecutiveProcessingMode())
  }
  // 起動直後の表示用(設定画面の音声デバイス欄): 一度だけ現在のデバイス状態を公開する
  void audioDeviceStatus().then(publishDeviceStatus).catch(() => {})
}

const meetingSimultaneousDependencies: MeetingSimultaneousHandlerDependencies = {
  authority: simultaneousIntent,
  clearResumeAuthorization: () => languageSwitchBoundary?.revokeResume(),
  ensureMicAccess,
  currentMeetingGeneration: () => currentGeneration(),
  boostSelected: boostCloudActive,
  prepareFeature: (feature, processingMode, stillAuthorized) =>
    prepareFeatureStart(feature, processingMode, stillAuthorized),
  // UI preview keeps the production intent/quota/relay orchestration and
  // replaces only the physical audio effect port. This is not a handler or
  // processing-state bypass.
  startLive: commercialUiPreviewRun
    ? async () => {
        speak.debugForcePhase('live')
        return true
      }
    : () => speak.startLive(),
  stopLive: commercialUiPreviewRun
    ? async () => { speak.debugForcePhase('idle') }
    : () => speak.stopLive(),
  // Boost remains ON, but OFF means self voice plus the cheaper Listen
  // cloud lane. Do not leave the relay pinned to simultaneous billing.
  shouldDowngradeToListen: () => Boolean(
    relay &&
    listen.getStatus().listening &&
    boostCloudActive()
  ),
  deactivateCloudForLocal: (stillAuthorized) =>
    languageRuntime?.deactivateCloudForLocal(stillAuthorized) ?? Promise.resolve(),
  applyEffectiveLocal: async () => {
    // 同時通訳の準備失敗: provider だけ Local にせず、session 失敗の事実として報告する。
    // 調停が boost_degraded(provider_unavailable, recovery none) を導き provider を Local へ戻す(表示と実態を揃える)
    reportSessionFailure('provider_unavailable', 'none')
    await applyProcessingMode('local', { suppressSuccess: true })
  },
  publishState: publishSimultaneousRuntime,
  reportStartFailure: rememberSimultaneousStartFailure
}
const simultaneousIntentHandler = createMeetingSimultaneousHandler(meetingSimultaneousDependencies)
const simultaneousFaultStop = createMeetingSimultaneousFaultStop(meetingSimultaneousDependencies, () => speak.stopLive({ quiet: true }))

/** IPC SPEAK_LIVE body. */
export async function speakLive(on: unknown): Promise<void> {
  await simultaneousIntentHandler(on)
}

export const runAudioSetup = async (): Promise<SetupSummary> => {
  try {
    const summary = await ensureAudioDrivers(cockpit, currentUiLanguage())
    listen.setSystemIssue(summary.issue)
    return summary
  } catch {
    const summary: SetupSummary = {
      vmic: listen.getStatus().virtualMicLabel != null,
      issue: {
        code: 'audio-output-setup',
        messageId: 'audio-output-setup-failed'
      }
    }
    listen.setSystemIssue(summary.issue)
    return summary
  }
}

/** IPC SETUP_DIAG body. S6-7(S33-4b): 自己診断はmainがネイティブ再生+ネイティブ取込のループバックで行う */
export async function runSetupDiagnostics(): Promise<LoopbackResult> {
  latestNinjaMicSelfTest = await runConfiguredVirtualMicSelfTest()
  return latestNinjaMicSelfTest
}

/** 起動時の自動セットアップ(S6-1): 仮想マイクドライバ導入(初回のみ管理者認証) */
export function bootStartupAudioSetup(): void {
  if (process.env.JIDO_E2E !== '1') {
    void (async () => {
      try {
        await runAudioSetup()
        await removeLegacyAudioAggregate() // 旧方式「自動通訳くん Output」が残っていたら掃除
      } catch {
        listen.setSystemIssue({
          code: 'audio-output-setup',
          messageId: 'audio-output-setup-failed'
        })
      }
    })()
  }
}

/** IPC bodies UiIpcRegistry registers on their channel. */
export const ipcPorts = {
  getMeetingIdleState,
  respondToIdleWarning,
  startListening,
  setRecording,
  stopListening,
  resetThread,
  speakLive,
  runAudioSetup,
  runSetupDiagnostics,
  // S75-3: 通話の始まりの観測(読むだけ。既定入出力に触れない)
  observeCall: () => callObservation()
}
