import {
  app,
  dialog,
  globalShortcut,
  shell,
  systemPreferences
} from 'electron'
import { join } from 'node:path'
import 'dotenv/config'
import { IPC } from '@shared/ipc'
import type {
  ListenOptions,
  LoopbackResult,
  ProcessingMode,
  SetupSummary
} from '@shared/types'
import { config } from './config'
import { EDITION } from '@edition/main'
import { startDebugServer } from './debugServer'
import { recoverAudioRouteAtStartup } from './speak/audioRoute'
import { appRoot } from './paths'
import { meetingStamp } from '@shared/stamp'
import { toArrayBuffer } from '@shared/pcm'
import { ListenPipeline } from './listen'
import { getProcessingMode } from './pipeline/llm'
import { getCloudHealth } from './cloudHealth'
import { getOpenAiApiKey } from './credentials'
// S33-2/S33-3: 外部プロセスの取得・全停止とデバイス操作は単一マネージャ(helperProcesses)経由
import {
  audioDeviceStatus,
  createAcousticEchoSession,
  createMicFeed,
  disposeAllHelperProcesses,
  ensureAudioDrivers,
  removeLegacyAudioAggregate,
  restoreDefaultInput,
  startSystemTapSession,
  stopTrackedSessions
} from './helperProcesses'
// S6-7: IPCは診断境界のみ呼び、CoreAudioの組立ては音声所有者に閉じる
import { runConfiguredVirtualMicSelfTest } from './audio/diagnostics'
// S33-4a: マイク取込はmain所有のネイティブセッション(取込PCMはIPC境界を渡らない)
import { MicSessionController, type MicDeviceSnapshot } from './audio/micSession'
import type { AcousticEchoSession } from './audio/acousticEcho'
import { gainListenSttAfterAec, splitListenMicFrame } from './audio/listenMicSignal'
import { resolveVirtualMicName } from '@shared/virtualMic'
import { guardedQuit } from '@shared/quitGuard'
import { loadSettings } from './settings'
import { SpeakController } from './speak'
import { createMeetingSimultaneousHandler } from './meetingProcessingMode'
import {
  boostIntentIsCurrent,
  degradeBoost,
  localProcessing,
  startBoost,
  withBoostAllowance,
  type AdmissionProof
} from '@shared/processingState'
import { LanguageBootstrap } from './language/LanguageBootstrap'
import { LanguageRuntimeCoordinator } from './language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from './speak/languageSwitch'
import { prepareTranslationFeatureStart } from './language/translationFeatureStart'
import type {
  TranslationFeature,
  TranslationFeatureAvailability
} from './language/translationFeatureAvailability'
import {
  buildRecordingStartInput
} from './audio/recordingStartInput'
import { startRecordingCore } from './audio/startRecordingCore'
import {
  resolveLanguageCatalogForRuntime,
  selectApplicationForProcessingMode
} from './language/runtimeCatalog'
import {
  createApplicationSelection,
  type CloudAttemptEpoch,
  type EpochPair,
  type RelayCloudAttemptEpoch,
  type RunnableCapabilitySelection
} from '@shared/languageProfile'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { isSelectableLanguageId } from '@shared/coreLanguages'
import { CaptureTapLifecycle, shouldStartSystemAudioTap } from './runtimeAudioGate'
import { createListeningRecoverySubscription } from './billing/listeningRecovery'
import { trustedIpcMain } from './ipcTrust'
import { registerLastResortProcessHandlers } from './ipcSend'
import { ProcessLifecycleJournal } from './lifecycleJournal'
import {
  bumpMeetingModeIntentGeneration,
  cockpit,
  commercialEdition,
  commercialUiPreviewRun,
  currentUiLanguage,
  languageBootstrap,
  languagePreferences,
  languageRuntime,
  languageUiParityRun,
  lifecycleJournal,
  listen,
  localTranslationReadiness,
  meetingModeIntentGeneration,
  meetingRuntime,
  parityFixtureRequested,
  setLanguageBootstrap,
  setLanguageRuntime,
  setLifecycleJournal,
  setListen,
  setPrepareFeatureStart,
  setSpeak,
  speak
} from './runtime/compositionState'
import * as ui from './runtime/UiIpcRegistry'
import { bindUiIpcRegistry, restoreMainWindow, stopFn } from './runtime/UiIpcRegistry'
import * as billing from './runtime/BillingRuntime'
import {
  activateCommercialBoostForCurrentMeeting,
  activateDirectBoostForCurrentMeeting,
  applyPendingProcessingMode,
  applyProcessingMode,
  boostCloudActive,
  boostIntentStillOwnsResult,
  checkBoostEntry,
  cloudEffectsCommitted,
  cloudReadyTransition,
  effectiveProcessingMode,
  meetingScopeNow,
  processingSnapshot,
  publishBoostDegraded,
  publishProcessingState,
  publishSimultaneousRuntime,
  purchaseRecoveryStartedAt,
  recoverPurchaseSingleFlight,
  refreshBoostEntry,
  relay,
  resolveBoostEntry,
  restoreDefaultProcessingMode,
  setMeetingProcessingMode,
  simultaneousIntent
} from './runtime/BillingRuntime'

bindUiIpcRegistry({
  recoverPurchaseSingleFlight,
  refreshBoostEntry,
  applyProcessingMode,
  cloudEffectsCommitted,
  effectiveProcessingMode
})

registerLastResortProcessHandlers(undefined, (message, reason) => {
  console.error(message, reason)
  lifecycleJournal?.recordProcessFault(
    message.endsWith('uncaughtException') ? 'uncaughtException' : 'unhandledRejection',
    reason
  )
})
const ipcMain = trustedIpcMain
import {
  resolveWhisperModelPath,
  WhisperModelManager
} from './pipeline/stt/WhisperModelManager'

let mic: MicSessionController | null = null
let acousticEcho: AcousticEchoSession | null = null
let listenTapLifecycle: CaptureTapLifecycle | null = null
let whisperModelManager: WhisperModelManager | null = null
let latestNinjaMicSelfTest: LoopbackResult = 'unavailable'
if (parityFixtureRequested && app.isPackaged) {
  throw new Error('E2E parity fixture is forbidden in a packaged application')
}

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


/**
 * 二重起動の防止。2インスタンスが同時に走ると既定入力デバイスの適用を奪い合い
 * (「既定入力のドリフトを検知」の応酬)、CoreAudioが AudioUnitRender -10863 を返して
 * **マイクが無音になる**。デバッグAPIのポート8299もEADDRINUSEで片方が使えなくなる。
 * 実機テストで実際に起きたため、2つ目の起動は即終了させる。
 */
// Playwright launches isolated, unpackaged fixture instances serially. The
// triple-gated UI parity harness uses a unique userData directory and bypasses
// the OS-wide production lock so it cannot be rejected by another dev app.
if (!languageUiParityRun && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // S57: start is intentionally fire-and-forget. The asynchronous writer has
  // no credential, network, audio, or renderer dependency and therefore cannot
  // extend the critical path to the first visible window.
  const journal = new ProcessLifecycleJournal({
    userDataPath: app.getPath('userData'),
    build: {
      appVersion: app.getVersion(),
      electronVersion: process.versions.electron ?? 'unknown',
      edition: EDITION
    }
  })
  setLifecycleJournal(journal)
  void journal.start()
  app.on('child-process-gone', (_event, details) => {
    lifecycleJournal?.recordChildGone(details)
  })
  app.on('second-instance', (_event, argv) => {
    const deepLink = argv.find((arg) => arg.includes('://'))
    if (deepLink) void commercialEdition?.handleDeepLink(deepLink)
    restoreMainWindow?.()
  })
}

billing.registerCommercialDeepLinks()

app.whenReady().then(() => {
  lifecycleJournal?.recordReady()
  const whisperModelPath = resolveWhisperModelPath(app.getPath('userData'))
  config.localWhisper.modelPath = whisperModelPath
  whisperModelManager = new WhisperModelManager({
    modelPath: whisperModelPath,
    onState: (state) => listen?.setWhisperModelState(state),
    onReady: () => {
      const status = listen?.getStatus()
      if (status?.listening && !status.sttReady) void listen.retrySttManually(true)
    }
  })
  whisperModelManager.startInBackground()
  billing.bootNotificationDedupe()
  ui.bootDockIcon()

  // S55 v2: safeStorage may wait indefinitely on a locked/stale Keychain ACL. Every edition
  // reads only non-secret settings on the main thread; Personal hydrates its key in the
  // same-executable worker after the first usable window is visible.
  const settings = loadSettings({ deferOpenAiCredential: true })
  ui.bootLanguageServices()
  const languageCatalog = resolveLanguageCatalogForRuntime(process.env, app.isPackaged)
  setLanguageBootstrap(new LanguageBootstrap(
    app.getPath('userData'),
    languageCatalog
  ))
  billing.bootCommercialEdition(settings)

  // S6-11: 前回クラッシュでaudio-state.jsonが残っていたら既定入力を実マイクへ復元
  void recoverAudioRouteAtStartup()

  setListen(new ListenPipeline(
    () => cockpit,
    () => (speak ? speak.aiOutIntervals() : []),
    relay?.sttProvider,
    relay?.translationProvider,
    undefined,
    () => {
      if (speak && speak.phaseNow() !== 'idle') speak.cancel()
    }
  ))
  billing.bootProcessingStateOwner()
  listen.setProcessingDegradedSink((reason) => publishBoostDegraded(reason))
  listen.setWhisperModelState(whisperModelManager.snapshot())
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
      if (phase === 'idle') {
        applyPendingProcessingMode()
        void relay?.setMode('listen')
      }
    },
    // 自分のAI発話も発言ログ・議事録へ記録
    // S4-6: idはSpeak側が採番。送達補正(同一idの再呼び出し)が同じセグメントを上書きする
    // S35 Phase2: windowは発話の実区間(me行のstartMs/endMs実尺。補正呼び出しでは来ない)
    (id, source, spoken, window, speechOutcome) => listen.addSpeakSegment(id, source, spoken, window, speechOutcome),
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
  // S35-8: aiチャンネル録音の書き込み先はListenが所有する現在の会議フォルダ
  speak.aiAudioTarget = () => listen.aiAudioTarget()
  // A-16: production Speak entrypoint obtains every consecutive utterance from
  // the active meeting epoch; phase names remain display state only.
  speak.admitConsecutiveUtterance = (id) => {
    const admitted = meetingRuntime.admitUtterance(id)
    return admitted.ok ? admitted.scope : null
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

  const preferencesToListenOptions = (): ListenOptions => {
    const snapshot = languagePreferences.snapshot
    if (snapshot.hydration !== 'ready') return { myLang: 'en', meetingLang: 'auto' }
    const self = snapshot.preferences.selfLanguage
    const other = snapshot.preferences.otherLanguage
    if (!isSelectableLanguageId(self)) return { myLang: 'en', meetingLang: 'auto' }
    return {
      myLang: toWireV1(self),
      meetingLang: isSelectableLanguageId(other) ? toWireV1(other) : 'auto'
    }
  }
  const runtimeLanguageBootstrap = languageBootstrap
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
    resumeLive: async () => { await speak.startLive() }
  })
  const runtimeCoordinator = new LanguageRuntimeCoordinator(languageBootstrap.controller, {
    select: selectRuntimeCapability,
    prepareLocal: async (selection) => ({
      publish: async () => {
        await listen.setLangsLive(toListenOptions(selection), { forceLocal: true })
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
      // Personal directはlocal provider publish後に新targetが次発話から有効。
      queueMicrotask(() => {
        if (languageRuntime?.cloudReady(attempt.activeEpoch)) {
          void listen.restartSttForProviderChange()
        }
      })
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
          meetingLang: pair.meetingLanguage === null ? 'auto' : toWireV1(pair.meetingLanguage)
        })
      }
    }
  })
  setLanguageRuntime(runtimeCoordinator)
  const featureLanguageBootstrap = languageBootstrap
  const featureLanguageRuntime = runtimeCoordinator

  const announceTranslationGuard = (
    result: Exclude<TranslationFeatureAvailability, { available: true }>
  ): void => {
    const messages: Record<typeof result.reason, string> = {
      other_language_missing: '相手の言語を選ぶと通訳を利用できます。録音と文字起こしは継続します。',
      same_language_pair:
        '相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。録音と文字起こしは継続します。',
      pair_unavailable: 'この言語ペアの通訳は現在の処理経路では利用できません。',
      credential_missing: 'クラウド通訳にはAPIキーまたはログインが必要です。設定を確認してください。',
      quota_exhausted: 'クラウド利用枠を使い切りました。録音と文字起こしは継続します。',
      grace: 'クラウド利用枠の猶予状態を確認してください。録音と文字起こしは継続します。',
      recovery_pending: 'クラウド利用枠を更新しています。録音と文字起こしは継続します。',
      quota_unavailable: 'クラウド利用枠を確認できないため通訳を開始できません。録音と文字起こしは継続します。',
      ninjamic_unavailable: 'NinjaMicの送出診断を確認できないため逐次通訳を開始できません。録音と文字起こしは継続します。',
      model_missing: '音声認識モデルの準備完了後に通訳を再試行してください。録音は継続します。',
      preferences_unreadable: '言語設定を読み取れないため通訳を開始できません。録音と文字起こしは継続します。',
      local_language_download_required: 'ローカル翻訳の言語データを準備してください。',
      local_language_status_unknown: 'ローカル翻訳の状態を確認できません。設定から再確認してください。'
    }
    listen.announceMessage(messages[result.reason])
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
  const prepareFeatureStart = async (
    feature: TranslationFeature,
    requestedProcessingMode: ProcessingMode = getProcessingMode(),
    stillAuthorized: () => boolean = () => true
  ): Promise<boolean> => {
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
            if (virtualMic && latestNinjaMicSelfTest === 'unavailable') {
              latestNinjaMicSelfTest = await runConfiguredVirtualMicSelfTest()
            }
            ninjaSelfTest = latestNinjaMicSelfTest
          } catch {
            ninjaDevice = 'unavailable'
            ninjaSelfTest = 'unavailable'
          }
        }
        const quotaResolution = relay
          ? await commercialEdition?.resolveQuotaState?.(requestedFeature, {
              purchaseRecoveryStartedAt,
              now: Date.now()
            }) ?? { state: { kind: 'unknown' as const }, allowance: null }
          : { state: { kind: 'available' as const }, allowance: null }
        quotaAllowance = quotaResolution.allowance
        return {
          hasPairCapability,
          path,
          localPairReadiness,
          hasCredential: relay ? relay.configured() : getOpenAiApiKey() !== null,
          // Personal BYOK has no server quota lane and never calls LF-18.
          quotaState: quotaResolution.state,
          ninjaMic: { device: ninjaDevice, selfTest: ninjaSelfTest },
          whisperModel: whisperModelManager?.snapshot().kind === 'ready' ? 'ready' : 'missing',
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
    if (!availability.available) return false
    if (!stillAuthorized()) return false
    if (requestedProcessingMode === 'cloud' && relay) {
      const accepted = await cloudReadyTransition
      if (!stillAuthorized()) return false
      if (!accepted || !relay.available()) {
        listen.announceMessage('クラウドに接続できませんでした。会議は端末内処理で継続しています。')
        return false
      }
      if (quotaAllowance && stillAuthorized()) {
        const processing = processingSnapshot()
        publishProcessingState(withBoostAllowance(processing, quotaAllowance))
      }
    }
    return true
  }

  setPrepareFeatureStart(prepareFeatureStart)
  billing.bootCloudAuthority()

  // S9/V1/V2/V5: 実デバイスを切り替えずパイプラインへ直接注入する。
  // startDebugServer内でJIDO_E2E=1を必須にしているため、通常起動ではソケットを作らない。
  if (!languageUiParityRun) {
    void startDebugServer(listen, speak, {
      packaged: app.isPackaged,
      acousticEchoCounters: () => acousticEcho?.counters() ?? null
    }).catch((err) => {
      console.error(`E2E debug server failed: ${(err as Error).message}`)
    })
  }
  // V9のマイク上書き(JIDO_E2E_MIC)はmainの取込セッションが直接読む(下のMicSessionController)
  // S7-12: マイク中心の製品のため、初回起動時点で権限プロンプトを出す(会議中の不意の全滅を防ぐ)
  if (!languageUiParityRun) void ensureMicAccess()

  // Listen(R15 タップ方式): button and quick-caption shortcut share this one
  // command. Surface choice never creates a second audio/session owner.
  const startListening = async (): Promise<unknown> => {
      const input = buildRecordingStartInput(
        { systemAudioPermission: 'required', tapReadyTimeoutMs: 10_000 }
      )
      return meetingRuntime.start(({ activate, canCommit, stop }) => startRecordingCore(input, {
        currentStatus: () => listen.getStatus(),
        ensurePermission: ensureMicAccess,
        prepareMeeting: () => {
          // S43-2: 「次のセッションから反映」の反映点。旧実装はSpeakのidle遷移だけが
          // 反映点で、通訳(Fn/live)を使わないユーザーは録音の停止→開始でも
          // pendingが永久滞留した(設定文言と実装の不一致)
          applyPendingProcessingMode()
          listen.setInitialCapabilitySelection(null)
          const stamp = meetingStamp(new Date())
          listen.setSessionStamp(stamp)
          let finalization: import('@shared/types').MeetingFinalizationOutcome = { kind: 'complete', issues: [] }
          activate({
            abortNonessential: () => speak.stopForMeetingEnd(),
            quiesceSources: () => listenTapLifecycle?.stop(),
            drainData: async () => {
              const status = await listen.stop()
              finalization = status.lastMeetingOutcome ?? {
                kind: 'failed',
                issues: [{ stage: 'translation', kind: 'error', reason: 'missing-meeting-finalization' }]
              }
              await relay?.stopMeeting()
            },
            finalizeArtifacts: () => finalization,
            releaseResources: () => languageRuntime?.endMeeting()
          })
        },
        startListen: async () => {
          const beforeStart = processingSnapshot()
          const status = await listen.start(preferencesToListenOptions())
          if (!status.listening) await stop('user')
          if (!status.listening) return listen.getStatus()
          const scope = meetingScopeNow(beforeStart.scope.generation)
          if (beforeStart.kind === 'local') {
            publishProcessingState(localProcessing(beforeStart.entry, scope, 'active'))
            return listen.getStatus()
          }
          if (beforeStart.kind !== 'boost_ready') return listen.getStatus()

          // idle proof is presentation-only. Meeting start always obtains fresh
          // account/quota/provider evidence before a session or spend effect.
          const entry = await resolveBoostEntry()
          if (entry.kind !== 'ready') {
            if (entry.kind === 'action_required' && entry.action === 'login') {
              bumpMeetingModeIntentGeneration()
              publishProcessingState(localProcessing(entry, meetingScopeNow(), 'active'))
            } else {
              publishProcessingState(degradeBoost(
                beforeStart,
                entry.kind === 'action_required' && entry.action === 'add_time'
                  ? 'quota_exhausted'
                  : 'service_unavailable',
                { scope, meeting: 'active' }
              ))
            }
            return listen.getStatus()
          }
          const proof: AdmissionProof = { revision: entry.proofRevision, checkedAt: entry.checkedAt }
          publishProcessingState(startBoost(beforeStart, proof, scope))
          if (relay) {
            const ready = await activateCommercialBoostForCurrentMeeting(
              () => boostIntentStillOwnsResult(scope.generation, beforeStart.intentId)
            )
            if (!ready) {
              const current = processingSnapshot()
              if (boostIntentIsCurrent(current, scope.generation, beforeStart.intentId)) {
                publishProcessingState(degradeBoost(current, 'connection_failed', {
                  scope, meeting: 'active'
                }))
                await languageRuntime?.deactivateCloudForLocal()
                await applyProcessingMode('local')
              }
            }
          } else {
            const ready = await activateDirectBoostForCurrentMeeting(
              scope.generation,
              beforeStart.intentId
            )
            const current = processingSnapshot()
            if (!ready && current.kind !== 'local' && current.kind !== 'boost_leaving' &&
              current.scope.generation === scope.generation) {
              await applyProcessingMode('local')
              publishProcessingState(degradeBoost(current, 'provider_unavailable', {
                scope, meeting: 'active', recovery: 'none'
              }))
            }
          }
          return listen.getStatus()
        },
        startTap: async () => {
          const result = await listenTapLifecycle?.start()
          return result ?? { ok: false, reason: 'tap_start_failed' }
        },
        announceTapFailure: () => listen.announceMessage(
          '会議音声の取得を開始できませんでした。システムオーディオ録音の許可を確認して再度開始してください'
        ),
        rollback: async () => {
          await stop('user')
          return listen.getStatus()
        },
        canCommit
      }))
  }
  ui.registerIpcHandlers({ startListening, checkBoostEntry, setMeetingProcessingMode })
  // S47: 録音(音声の永続保存)のセッション単位オプトイン。既定オフ=文字起こし・議事録のみ
  ipcMain.handle(IPC.R2M.RECORDING_SET, async (_event, value: unknown) => {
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
  })
  ipcMain.handle(IPC.R2M.LISTEN_STOP, async () => {
    const result = await meetingRuntime.stop('user')
    await restoreDefaultProcessingMode()
    return { ...listen.getStatus(), ...(result ? { lastMeetingOutcome: result.artifact } : {}) }
  })
  ipcMain.handle(IPC.R2M.THREAD_RESET, async () => {
    const stamp = meetingStamp(new Date())
    // S52-6: リセットもトグルOFF(RECORDING_SET)と同じ4系統(remote/mic/AI逐次/AI live)を
    // 閉じる。listen側2系統はresetThread内で閉じるが、AI側を閉じないとlive継続中の
    // 訳音声が「録音OFF表示」のまま旧会議フォルダへ書かれ続ける(リリース監査所見)
    const aiClose = speak.disableRecordingPersistence()
    await meetingRuntime.reset((canCommit) => listen.resetThread(stamp, canCommit))
    const [closed] = await Promise.allSettled([aiClose])
    if (closed.status === 'rejected') {
      listen.noteRecordingCloseIncomplete(['ai-sequential', 'ai-live'], closed.reason)
    }
  })

  // S9-6/S47: 配布用debugは読み取り専用・内容非保持。
  // 音声WAVはRecordingCoordinatorの会議単位opt-in経路だけが書き込む。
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
  mic = new MicSessionController({
    createFeed: (handlers) =>
      createMicFeed('mic', {
        outputRate: config.micCapture.outputRate,
        chunkFrames: config.micCapture.chunkFrames,
        ...handlers
      }),
    deviceStatus: audioDeviceStatus,
    virtualMicCandidates: config.virtualMic.candidates,
    voiceProcessing: config.micCapture.voiceProcessing,
    // V9: 実マイク経路のクローズドループ検証。E2E起動時のみ取込デバイスを上書き
    e2eMicLabel: process.env.JIDO_E2E === '1' ? (process.env.JIDO_E2E_MIC ?? null) : null,
    watchIntervalMs: config.micCapture.deviceWatchMs,
    restartDelayMs: config.micCapture.restartDelayMs,
    maxRestartsPerMinute: config.micCapture.maxRestartsPerMinute,
    // live音声はVoiceAgentが直取込し、me書き言葉はS-Tが作るため、このフレームは
    // live中どちらにも流入しない(S17-3/S17-5。振り分けはrouteMicFrame)。
    // S64: 48k取込を一度だけ分岐する。逐次通訳は従来のgain済み16k、Realtimeはraw 24k。
    // Listen meだけはraw 16kをAEC near-endへ入れ、結果を上のonFrameからSTTへ渡す。
    onFrame: (frame48, timing) => {
      const frames = splitListenMicFrame(frame48)
      // 録音同意はAECの最大200ms待ち後ではなく、capture時点で固定する。
      listen.pushMyRawAudio(frames.aecInput16)
      speak.pushAudio(frames.speakInput16, frames.realtimeInput24)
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
  // S40-1: 相手ch長時間無音のタップ張り替え(発火条件はListen側)
  listen.setRemoteRepair(restartListenTap)
  // E2EのdebugServer(/listen-start=listen.start直呼び)でも取込区間が追従するよう、
  // listening遷移はListenPipeline自身から購読する
  const recoverPurchaseOnListening = createListeningRecoverySubscription(
    recoverPurchaseSingleFlight
  )
  listen.onListeningChange = (listening) => {
    acousticEcho?.setActive(listening)
    mic?.setListening(listening)
    recoverPurchaseOnListening(listening)
  }
  speak.beforeConsecutiveStart = async () => {
    const processing = processingSnapshot()
    if (processing.kind === 'boost_admitting' || processing.kind === 'boost_starting' ||
      processing.kind === 'boost_leaving') {
      listen.announceMessage('処理モードの切り替え完了後に通訳を開始してください')
      return false
    }
    return prepareFeatureStart(
      'consecutive',
      processing.kind === 'boost_active' ? 'cloud' : 'local'
    )
  }
  // 起動直後の表示用(設定画面の音声デバイス欄): 一度だけ現在のデバイス状態を公開する
  void audioDeviceStatus().then(publishDeviceStatus).catch(() => {})
  const simultaneousIntentHandler = createMeetingSimultaneousHandler({
    authority: simultaneousIntent,
    clearResumeAuthorization: () => undefined,
    ensureMicAccess,
    currentMeetingGeneration: () => meetingModeIntentGeneration,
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
    applyEffectiveLocal: () => applyProcessingMode('local', { suppressSuccess: true }),
    publishState: publishSimultaneousRuntime
  })
  ipcMain.handle(IPC.R2M.SPEAK_LIVE, async (_e, on: unknown) => {
    await simultaneousIntentHandler(on)
  })
  ipcMain.handle(IPC.R2M.STT_MODEL_RETRY, () => {
    whisperModelManager?.retryInBackground()
  })
  const runAudioSetup = async (): Promise<SetupSummary> => {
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
  ipcMain.handle(IPC.R2M.SETUP_RUN, runAudioSetup)
  // S6-7(S33-4b): 自己診断はmainがネイティブ再生+ネイティブ取込のループバックで行う
  ipcMain.handle(IPC.R2M.SETUP_DIAG, async () => {
    latestNinjaMicSelfTest = await runConfiguredVirtualMicSelfTest()
    return latestNinjaMicSelfTest
  })

  ui.bootWindows(settings)
  billing.flushPendingDeepLink()

  // 起動時の自動セットアップ(S6-1): 仮想マイクドライバ導入(初回のみ管理者認証)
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

  ui.scheduleTitleMigration(settings)

  app.on('activate', () => {
    restoreMainWindow?.()
    void recoverPurchaseSingleFlight()
  })
  app.on('browser-window-focus', () => {
    void recoverPurchaseSingleFlight()
  })
}).catch((error: unknown) => {
  // 起動経路の最後の防波堤(監査minor): whenReady内の想定外throwを「ウィンドウも
  // ダイアログも出ない無言の起動不能」にしない。原因を見せてから終了する。
  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
  lifecycleJournal?.recordExpectedQuit('startup-fatal')
  console.error('[startup] fatal initialization error', error)
  try {
    dialog.showErrorBox(
      '起動に失敗しました',
      `初期化中にエラーが発生したため起動できませんでした。\n\n${detail}\n\n` +
      '再起動しても解決しない場合は、このメッセージを添えてサポートへご連絡ください。'
    )
  } catch {
    // dialogすら使えない環境ではログのみ
  }
  app.exit(1)
})

const QUIT_CLEANUP_TIMEOUT_MS = 8_000
let quitCleanupStarted = false
let quitExitAuthorized = false

app.on('before-quit', (e) => {
  // Cleanup must start before Electron waits for renderer windows to close.
  // app.exit() may re-enter before-quit on some Electron/test-host combinations.
  // The authorized terminal pass must not be prevented, and concurrent quit
  // requests must not start a second cleanup/guard.
  if (quitExitAuthorized) return
  e.preventDefault()
  if (quitCleanupStarted) return
  quitCleanupStarted = true
  lifecycleJournal?.recordExpectedQuit('before-quit')
  // 通訳モード中に終了しても既定入力を実マイクへ必ず復元する(S6-8 v4: ルートマネージャ経由)
  // S30-11: 片付けが1つでもハングすると app.exit(0) に到達せず、
  // 「窓は閉じたのにプロセスとヘルパーが残り続ける」ゾンビ状態になる(実地2026-08-11/AP-09)。
  // 期限とexitの一意性は純ロジック(guardedQuit)が持ち、テストで守られている
  guardedQuit({
    timeoutMs: QUIT_CLEANUP_TIMEOUT_MS,
    onTimeout: () =>
      console.error(`[quit] cleanup timed out after ${QUIT_CLEANUP_TIMEOUT_MS}ms; forcing exit`),
    exit: () => {
      quitExitAuthorized = true
      // At this point cleanup has completed or the 8s deadline has fired.
      // Electron's app.exit()/process.exit()/SIGTERM can synchronously wait on
      // an attached inspector or native teardown hook (actual packaged
      // reproduction). Cleanup is already complete (or the 8s deadline won),
      // so use Node's pinned direct-exit binding; keep SIGKILL only as the
      // mechanically unreachable fallback if that pinned binding disappears.
      const directExit = (process as NodeJS.Process & { reallyExit?: (code: number) => never }).reallyExit
      if (directExit) directExit.call(process, 0)
      process.kill(process.pid, 'SIGKILL')
    },
    cleanup: async () => {
      // Arm guardedQuit's deadline before any disposer can enter a native or
      // helper boundary. A synchronous-looking disposer outside this guard
      // previously stranded the actual packaged process indefinitely.
      globalShortcut.unregisterAll()
      stopFn?.()
      listenTapLifecycle?.stop()
      getCloudHealth().stop() // S32-2: プローブタイマーを畳む
      // S33-2: 登録簿系(FM/翻訳/TTSレーン・whisperサーバ)を単一マネージャで畳む
      // (旧: stopWhisperServer() と disposeAppleFmClients() の個別呼び出し)
      disposeAllHelperProcesses()
      await speak?.stopLive()
      // S12-4: Listen中の終了でも発言ログ・議事録を保存する(停止忘れ→⌘Qで会議記録が
      // 丸ごと消える実地リスクの防止。録音wavは連続書き込みだがmd保存はstop()のみだった)
      const stopped = await meetingRuntime.stop('quit').catch(() => null)
      if (!stopped) {
        await listen?.stop().catch(() => {})
        await commercialEdition?.relay?.stopMeeting().catch(() => {})
      }
      commercialEdition?.relay?.dispose()
      // S33-4a: マイク取込セッションの区間制御を畳む(feed本体はstopTrackedSessionsが安全網)
      mic?.dispose()
      // S33-2: セッション系ヘルパー(tap/voiceAgent/micFeed/embedClient)の安全網。
      // 各所有者(上のtap?.stop / speak.stopLive / listen.stop)が先に停止済みでも冪等
      await stopTrackedSessions()
      // S33-3: 既定入力の復元はdisposeAllHelperProcesses(will-quit冒頭)と独立に必ず走る。
      // speak未生成の異常系は復元専用の安全網(実行権と独立、offのみ)で復元する
      await (speak ? speak.releaseAudioRoute() : restoreDefaultInput('will-quit-fallback')).catch(
        () => {}
      )
      // Normal cleanup is the only path allowed to remove the active marker.
      // If the deadline wins, SIGKILL occurs first and the next start correctly
      // records the unfinished run instead of manufacturing a clean terminal.
      await lifecycleJournal?.close('clean')
    }
  })
})

app.on('window-all-closed', () => {
  // S60: on macOS the product can keep the meeting/session alive with zero
  // windows. Dock activation restores the main window; Command-Q still quits.
  if (process.platform !== 'darwin') app.quit()
})
