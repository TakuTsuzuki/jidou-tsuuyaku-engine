import {
  app,
  BrowserWindow,
  Notification,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  shell,
  systemPreferences
} from 'electron'
import { join } from 'node:path'
import { appendFile, mkdirSync } from 'node:fs'
import 'dotenv/config'
import { IPC } from '@shared/ipc'
import type { ListenOptions, ProcessingMode, SettingsPatch, UserSettings } from '@shared/types'
import { config } from './config'
import { createCommercialEdition } from '@edition/main'
import { startDebugServer } from './debugServer'
import { startPttListener } from './hotkeys'
import {
  createFolder,
  getHistorySession,
  listHistory,
  renameHistoryItem,
  showHistoryContextMenu
} from './history'
import { attachTextContextMenu, showHeaderMenu, showPaneMenu } from './headerMenu'
import { migrateMeetingTitles } from './autoTitleMigration'
import { recoverAudioRouteAtStartup } from './speak/audioRoute'
import { MeetingRecorder } from './pipeline/capture/recorder'
import { appRoot } from './paths'
import { meetingStamp } from '@shared/stamp'
import { applyGainInt16, downsample48to16, downsample48to24, STT_LANE_GAIN, toArrayBuffer } from '@shared/pcm'
import { ListenPipeline } from './listen'
import { getProcessingMode, setProcessingMode } from './pipeline/llm'
import { getCloudHealth } from './cloudHealth'
// S33-2/S33-3: 外部プロセスの取得・全停止とデバイス操作は単一マネージャ(helperProcesses)経由
import {
  audioDeviceStatus,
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
import { resolveVirtualMicName } from '@shared/virtualMic'
import { guardedQuit } from '@shared/quitGuard'
import {
  applyToEnv,
  loadLegacyLanguageSettings,
  loadSettings,
  mergeSettingsPatch,
  saveSettings,
  toSafeSettings
} from './settings'
import { SpeakController } from './speak'
import { LanguageBootstrap } from './language/LanguageBootstrap'
import { LanguageRuntimeCoordinator } from './language/LanguageRuntimeCoordinator'
import { SpeakLanguageSwitchBoundary } from './speak/languageSwitch'
import { LanguageHydrator, type LanguageHydrateEmission } from './language/LanguageHydrator'
import { LanguagePreferencesStore } from './language/LanguagePreferencesStore'
import { LanguagePreferencesService } from './language/LanguagePreferencesService'
import { registerLanguagePreferencesIpc } from './language/registerLanguagePreferencesIpc'
import {
  buildRecordingStartInput
} from './audio/recordingStartInput'
import { startRecordingCore } from './audio/startRecordingCore'
import { legacyListenOptionsToPreferencesCommand } from './language/legacyListenLanguageShim'
import {
  resolveLanguageCatalogForRuntime,
  selectApplicationForProcessingMode
} from './language/runtimeCatalog'
import {
  createApplicationSelection,
  type CloudAttemptEpoch,
  type LanguageCommand,
  type LanguageSetupLifecycleCommand,
  type RelayCloudAttemptEpoch
} from '@shared/languageProfile'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { isSelectableLanguageId } from '@shared/coreLanguages'
import { BillingNotificationDedupeStore } from './billing/notificationStore'
import { CaptureTapLifecycle, shouldStartSystemAudioTap } from './runtimeAudioGate'
import { createListeningRecoverySubscription } from './billing/listeningRecovery'
import {
  resolveWhisperModelPath,
  WhisperModelManager
} from './pipeline/stt/WhisperModelManager'

let cockpit: BrowserWindow | null = null
let listen: ListenPipeline
let speak: SpeakController
let mic: MicSessionController | null = null
let stopFn: (() => void) | null = null
let listenTapLifecycle: CaptureTapLifecycle | null = null
let pendingProcessingMode: ProcessingMode | null = null
let commercialEdition: ReturnType<typeof createCommercialEdition> | null = null
let pendingCommercialDeepLink: string | null = null
let purchaseRecoveryFlight: Promise<void> | null = null
let billingNotificationDedupe: BillingNotificationDedupeStore | null = null
let languageBootstrap: LanguageBootstrap | null = null
let languageHydrator: LanguageHydrator | null = null
let languageRuntime: LanguageRuntimeCoordinator | null = null
let whisperModelManager: WhisperModelManager | null = null
let languageCloseApprovedWebContentsId: number | null = null
let languageQuitApproved = false
let languageQuitStartedAt: number | null = null
let languageQuitTimer: ReturnType<typeof setTimeout> | null = null
const languageUiParityRun =
  process.env.JIDO_E2E_UI_PARITY === '1' &&
  process.env.JIDO_E2E === '1' &&
  process.env.NODE_ENV === 'test' &&
  !app.isPackaged
const parityFixtureRequested =
  process.env.JIDO_E2E_UI_PARITY === '1' &&
  process.env.JIDO_E2E === '1' &&
  process.env.NODE_ENV === 'test'

if (parityFixtureRequested && app.isPackaged) {
  throw new Error('E2E parity fixture is forbidden in a packaged application')
}

function recoverPurchaseSingleFlight(): Promise<void> {
  if (!commercialEdition) return Promise.resolve()
  if (purchaseRecoveryFlight) return purchaseRecoveryFlight
  purchaseRecoveryFlight = commercialEdition.recoverPurchase().finally(() => {
    purchaseRecoveryFlight = null
  })
  return purchaseRecoveryFlight
}

function showBillingNotification(kind: 'warning-10' | 'exhausted'): void {
  if (cockpit?.isFocused() || !Notification.isSupported()) return
  const meetingId = listen?.currentMeetingId()
  const cloudGeneration = languageBootstrap?.controller.currentCloudAttempt()?.activeEpoch
  if (!meetingId || !cloudGeneration ||
    !billingNotificationDedupe?.claim({ meetingId, cloudGeneration, eventKind: kind })) return
  const notification = new Notification({
    title: kind === 'exhausted' ? '会議は続いています' : 'クラウド利用枠が少なくなっています',
    body: kind === 'exhausted'
      ? 'クラウド処理を停止し、利用可能なローカル処理で続行しています。'
      : 'アプリで料金と利用状況をご確認ください。'
  })
  notification.on('click', () => {
    if (cockpit?.isMinimized()) cockpit.restore()
    cockpit?.focus()
    cockpit?.webContents.send(IPC.M2R.COMMERCIAL_RELAY_EVENT, {
      type: 'billing_notification_click',
      surface: kind === 'exhausted' ? 'open_recovery' : 'open_summary'
    })
  })
  notification.show()
}

function publishLanguageSnapshot(): void {
  if (languageBootstrap) cockpit?.webContents.send(IPC.M2R.LANGUAGE_SNAPSHOT, languageBootstrap.snapshot)
}

function onLanguageHydrateEmission(emission: LanguageHydrateEmission): void {
  if (!languageBootstrap) return
  if (emission.kind === 'loading') {
    languageBootstrap.controller.beginHydration(emission.hydrateGeneration)
    publishLanguageSnapshot()
    return
  }
  const { hydrateGeneration, ...state } = emission
  void languageBootstrap
    .acceptHydration(state, hydrateGeneration)
    .then(publishLanguageSnapshot)
    .catch(() => {
      languageBootstrap?.controller.failHydration(
        { kind: 'read_error', retryable: true },
        hydrateGeneration
      )
      publishLanguageSnapshot()
    })
}

function startLanguageHydration(): number {
  if (!languageBootstrap) throw new Error('language_controller_unavailable')
  languageHydrator ??= new LanguageHydrator(onLanguageHydrateEmission, 10_000)
  return languageHydrator.start((signal) => languageBootstrap!.readHydration(signal))
}

function continueLanguageQuit(): void {
  if (languageQuitApproved) return
  languageQuitApproved = true
  if (languageQuitTimer) clearTimeout(languageQuitTimer)
  languageQuitTimer = null
  app.quit()
}

/** S20-1/S20-3: 実効モードの変更はSpeak idle境界だけで行う。 */
async function applyProcessingMode(mode: ProcessingMode): Promise<void> {
  setProcessingMode(mode)
  await listen.refreshProviders().catch((err) => {
    listen.announceMessage(`処理モードの切替に失敗: ${(err as Error).message}`)
  })
}

/**
 * S32-4: 実効モード = cloud設定 かつ クラウド活性(オンライン+APIキー)。
 * オフライン・キー無しの間はcloud設定でも実効localへ倒す(UIは「クラウドなし」を表示)。
 * ユーザーが明示的にlocalを選んだ場合はそのまま。
 */
function effectiveProcessingMode(saved: ProcessingMode): ProcessingMode {
  const relay = commercialEdition?.relay
  if (saved === 'cloud' && relay?.configured()) return relay.available() ? 'cloud' : 'local'
  return saved === 'cloud' && !getCloudHealth().isActive() ? 'local' : saved
}

function applyPendingProcessingMode(): void {
  const mode = pendingProcessingMode
  if (!mode || !speak || speak.phaseNow() !== 'idle') return
  pendingProcessingMode = null
  void applyProcessingMode(mode)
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

function createCockpit(): void {
  languageCloseApprovedWebContentsId = null
  cockpit = new BrowserWindow({
    width: 1280,
    height: 640,
    minWidth: 900,
    minHeight: 400,
    title: '自動通訳くん',
    // コクピットは画面端/サブディスプレイ常駐を想定
    alwaysOnTop: false, // 設定でトグル予定
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  // S22: 画面共有・録画にコクピットを映さない(既定ON。設定でOFF可)。
  // macOSではNSWindow.sharingType=.noneに相当し、Zoom/Meetの共有画面に現れない
  cockpit.setContentProtection(loadSettings().screenShareProtection)
  cockpit.on('focus', () => {
    void recoverPurchaseSingleFlight()
  })
  cockpit.on('close', (event) => {
    if (
      languageBootstrap?.snapshot.hydration === 'needs_setup' &&
      cockpit &&
      languageCloseApprovedWebContentsId !== cockpit.webContents.id &&
      !languageQuitApproved
    ) {
      event.preventDefault()
      cockpit.webContents.send(IPC.M2R.LANGUAGE_CLOSE_REQUEST)
    }
  })
  // S26-8⑥: 選択テキスト・編集欄のmacOS標準コンテキストメニュー
  attachTextContextMenu(cockpit)

  cockpit.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  cockpit.webContents.on('did-finish-load', () => {
    listen.announce()
    if (languageBootstrap) {
      cockpit?.webContents.send(IPC.M2R.LANGUAGE_SNAPSHOT, languageBootstrap.snapshot)
    }
  })
  // S20-17(c): renderer側の音声経路(sink解決・再生失敗)はmainのログに出ないと調査不能。
  // JIDO_E2E/JIDO_DEBUG時だけrendererのconsoleをmainのstdoutへ転送する
  if (process.env.JIDO_E2E === '1' || process.env.JIDO_DEBUG === '1') {
    cockpit.webContents.on('console-message', (details) => {
      const message = details.message ?? ''
      // 調査に要るのは自前の[dbg]と、画面が壊れる原因になるerror/warningだけ
      if (message.startsWith('[dbg]')) console.log(`[renderer] ${message}`)
      else if (details.level === 'error' || details.level === 'warning') {
        console.log(`[renderer:${details.level}] ${message}`)
      }
    })
  }
  // S30-11: 画面(renderer)の異常終了・無応答は今まで無記録だった。
  // 「アプリが落ちた」の切り分けに要るので必ず記録し、ユーザーにも知らせる
  cockpit.webContents.on('render-process-gone', (_e, details) => {
    console.error(`[renderer] process gone: reason=${details.reason} exitCode=${details.exitCode}`)
    listen?.announceMessage(`画面プロセスが停止しました(${details.reason})。⌘Rで再読み込みできます`)
  })
  cockpit.webContents.on('unresponsive', () => {
    console.error('[renderer] unresponsive')
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    cockpit.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    cockpit.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function setupHotkeys(settings: UserSettings): void {
  // ⌥Space: トグル型(録音開始→停止→barge-in)。権限不要のフォールバック
  if (!globalShortcut.isRegistered(config.hotkeys.pushToTalk)) {
    globalShortcut.register(config.hotkeys.pushToTalk, () => speak.onHotkeyTap())
  }
  // 登録キー(GUIで選択): 長押し/ダブルタップ録音(要 入力監視権限)
  stopFn?.()
  // S31-1: キー未設定は「監視なし」を明示する(UIのバッジが⌥Spaceへ倒れる)
  listen.setPttReady(false)
  stopFn =
    settings.pttKey !== 'none'
      ? startPttListener(
          settings.pttKey,
          {
            down: () => speak.onFnDown(),
            up: () => speak.onFnUp(),
            hold: () => speak.onFnHold(),
            combo: () => speak.onFnCombo()
          },
          (message) => listen.announceMessage(message),
          (ready) => listen.setPttReady(ready)
        )
      : null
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
  app.on('second-instance', (_event, argv) => {
    const deepLink = argv.find((arg) => arg.includes('://'))
    if (deepLink) void commercialEdition?.handleDeepLink(deepLink)
    const win = BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
}

// macOS delivers custom protocol invocations through open-url. Register before ready so the
// callback is not lost while Electron is starting; the Commercial edition validates it later.
app.on('open-url', (event, url) => {
  event.preventDefault()
  if (commercialEdition) void commercialEdition.handleDeepLink(url)
  else pendingCommercialDeepLink = url
})

app.whenReady().then(() => {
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
  billingNotificationDedupe = new BillingNotificationDedupeStore(
    join(app.getPath('userData'), 'billing-notification-dedupe.json')
  )
  // 開発起動時のDockアイコン(パッケージ版はbuild/icon.icnsがバンドルされる)
  if (!app.isPackaged) {
    const icon = nativeImage.createFromPath(join(__dirname, '../../build/icon.png'))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }

  const settings = loadSettings()
  const languagePreferences = new LanguagePreferencesService({
    store: new LanguagePreferencesStore(app.getPath('userData')),
    preferredSystemLanguages: app.getPreferredSystemLanguages()
  })
  registerLanguagePreferencesIpc(ipcMain, languagePreferences)
  languagePreferences.subscribe((next) => {
    cockpit?.webContents.send(IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, next)
  })
  void languagePreferences.hydrate()
  const languageCatalog = resolveLanguageCatalogForRuntime(process.env, app.isPackaged)
  const languageLocale = languageUiParityRun
      ? process.env.JIDO_E2E_LANGUAGE_LOCALE || 'ja-JP'
      : app.getLocale()
  languageBootstrap = new LanguageBootstrap(
    app.getPath('userData'),
    languageCatalog,
    loadLegacyLanguageSettings(),
    languageLocale
  )
  startLanguageHydration()
  applyToEnv(settings) // GUI設定 > .env
  commercialEdition = createCommercialEdition({
    currentLanguageCloudAttempt: () => {
      const attempt = languageBootstrap?.controller.currentCloudAttempt() ?? null
      return attempt?.path === 'relay' ? attempt as RelayCloudAttemptEpoch : null
    }
  })
  commercialEdition.install()
  ipcMain.handle(IPC.R2M.BILLING_PARITY_FIXTURE, (event, command: unknown) => {
    if (!languageUiParityRun) return null
    if (typeof command === 'object' && command !== null &&
      (command as { kind?: unknown }).kind === 'set-state') {
      const state = (command as { state?: unknown }).state
      const allowed = new Set([
        'loading', 'empty', 'checkout_ready', 'processing', 'credited',
        'expired', 'needs_review', 'delayed', 'paused', 'offline'
      ])
      if (typeof state !== 'string' || !allowed.has(state)) return null
      event.sender.send(IPC.M2R.COMMERCIAL_RELAY_EVENT, { type: 'billing_parity_state', state })
      return { ok: true }
    }
    if (typeof command === 'object' && command !== null &&
      (command as { kind?: unknown }).kind === 'set-banner') {
      event.sender.send(IPC.M2R.COMMERCIAL_RELAY_EVENT, { type: 'quota_exhausted' })
      return { ok: true }
    }
    return {
      amountJpy: 1000,
      balanceJpy: 2000,
      computedAt: '2026-08-20T12:34:56Z',
      estimatedSecondsByMode: { listen: 6000, consecutive: 3000, simul: 2000 },
      warnLevel: 20,
      catalogSnapshotId: 'catalog_e2e_read_only',
      legalDocuments: [
        'commercial_transactions', 'terms', 'privacy', 'refund_policy'
      ].map((kind) => ({ kind, version: '2026-08-20', sha256: 'a'.repeat(64) }))
    }
  })
  const relay = commercialEdition.relay?.configured() ? commercialEdition.relay : null
  // S39/T99: Commercial relay構成ではprovider keyを端末から使わない。旧Personal設定が
  // userDataに残っていてもOpenAI直叩きへ戻さず、relay障害時はApple/whisperへ縮退する。
  if (relay) delete process.env.OPENAI_API_KEY
  // S20-1: JIDO_PROCESSING_MODEは検証用の逃がし弁(E2E localプロファイル等)。保存設定より優先
  const envMode = process.env.JIDO_PROCESSING_MODE
  setProcessingMode(
    envMode === 'local' || envMode === 'cloud'
      ? envMode
      : relay && settings.processingMode === 'cloud'
        ? 'cloud'
        : settings.processingMode
  )

  // S6-11: 前回クラッシュでaudio-state.jsonが残っていたら既定入力を実マイクへ復元
  void recoverAudioRouteAtStartup()

  listen = new ListenPipeline(
    () => cockpit,
    () => (speak ? speak.aiOutIntervals() : []),
    relay?.sttProvider,
    relay?.translationProvider
  )
  listen.setWhisperModelState(whisperModelManager.snapshot())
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
        (pcm) => listen.pushAudio(toArrayBuffer(pcm)),
        (msg) => listen.announceMessage(`会議音声タップ: ${msg}`)
      )
    }
  })
  listen.setBrief(settings.meetingBrief) // R12: 保存済みの会議ブリーフ(議題・用語集)を復元
  speak = new SpeakController(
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
    (id, source, spoken, window) => listen.addSpeakSegment(id, source, spoken, window),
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
  )
  // S35-8: aiチャンネル録音の書き込み先はListenが所有する現在の会議フォルダ
  speak.aiAudioTarget = () => listen.aiAudioTarget()

  const selectRuntimeCapability = (
    pair: Parameters<typeof createApplicationSelection>[0],
    mode: Parameters<typeof createApplicationSelection>[1]
  ) => {
    if (!languageBootstrap) throw new Error('language_controller_unavailable')
    const processingMode = getProcessingMode()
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
  const switchBoundary = new SpeakLanguageSwitchBoundary({
    phaseNow: () => speak.phaseNow(),
    waitUntilIdle: () => speak.waitUntilIdle(),
    stopLiveInput: () => speak.stopLiveInputForLanguageSwap(),
    cancelUnsentLive: () => speak.cancelUnsentLiveForLanguageSwap(),
    drainCommittedLive: () => speak.drainCommittedLiveForLanguageSwap(),
    // effective targetsはlocal publishで不可分に反映する。ここで先行書込みしない。
    applySelection: async () => undefined,
    resumeLive: () => speak.startLive()
  })
  languageRuntime = new LanguageRuntimeCoordinator(languageBootstrap.controller, {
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
        return relay.setCloudAttempt(attempt as RelayCloudAttemptEpoch)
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
    publish: publishLanguageSnapshot
  })
  languageBootstrap.setRuntimeCommandHandler(async (command) => {
    if (!languageBootstrap || !languageRuntime) throw new Error('language_runtime_unavailable')
    if (!listen.getStatus().listening) {
      // idle Headerは会議epochを作らず、次回の原子profile選択として保存する。
      selectRuntimeCapability(command.pair, command.mode)
      const profile = languageBootstrap.snapshot.profile
      if (!profile) throw new Error('language_profile_not_ready')
      await languageBootstrap.controller.saveProfile(
        {
          ...profile,
          primaryLanguage: command.pair.myLanguage,
          defaultMeetingLanguage: command.pair.meetingLanguage,
          preferredMode: command.mode
        },
        command.expectedSnapshotRevision
      )
      return
    }
    await languageRuntime.change(command)
  })

  // S32-2: クラウド活性(オンライン+APIキー)の監視。起動時は常にクラウド前提で、
  // 最初のプローブ失敗から「クラウドなし」表示+whisper縮退+実効local化(idle境界)へ倒す
  const onCloudAvailability = (active: boolean): void => {
    listen.setCloudActive(active)
    // S20-1: 実効モードの反映はSpeak idle境界のみ。JIDO_PROCESSING_MODE(検証用の
    // 逃がし弁)使用時はクラウド活性でモードを動かさない(E2Eの決定性を守る)
    if (process.env.JIDO_PROCESSING_MODE) return
    const desired = effectiveProcessingMode(loadSettings().processingMode)
    if (desired === getProcessingMode()) return
    if (speak.phaseNow() === 'idle') {
      pendingProcessingMode = null
      void applyProcessingMode(desired)
    } else {
      pendingProcessingMode = desired
    }
  }
  commercialEdition?.setBillingEventSink((event) => {
    cockpit?.webContents.send(IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
  })
  void recoverPurchaseSingleFlight()
  if (relay) {
    let relayWasUnavailable = false
    relay.setHooks({
      onMessage: (message) => listen.announceMessage(message),
      onUiEvent: (event) => {
        cockpit?.webContents.send(IPC.M2R.COMMERCIAL_RELAY_EVENT, event)
        if (event.type === 'quota_exhausted') showBillingNotification('exhausted')
        if (event.type === 'quota_warning' && event.level === 10) showBillingNotification('warning-10')
      },
      onAvailability: (state) => {
        relayWasUnavailable ||= !state.available
        onCloudAvailability(state.available)
        if (state.available && relayWasUnavailable) relayWasUnavailable = false
      },
      onCloudLaneStopped: () => {
        if (speak.phaseNow() === 'live') speak.stopLive()
        else if (speak.phaseNow() !== 'idle') speak.cancel()
      },
      onCloudAttemptReady: (activeEpoch) => {
        languageRuntime?.cloudReady(activeEpoch)
        void listen.restartSttForProviderChange()
      },
      onCloudAttemptFailed: (activeEpoch, reason, retryable) => {
        languageRuntime?.cloudFailed(
          activeEpoch,
          reason === 'forbidden' ? 'forbidden' : reason,
          retryable
        )
      },
      onLanguageSwitchCloudGap: (gap) => {
        listen.logMeetingMeta({ event: 'language_switch_cloud_gap', ...gap })
        listen.announceMessage('言語切り替え中にクラウドへ送れなかった音声区間がありました。録音と議事録は継続しています。')
      }
    })
  } else if (!languageUiParityRun) {
    const cloudHealth = getCloudHealth()
    cloudHealth.onChange(onCloudAvailability)
    cloudHealth.start()
  }

  // S9/V1/V2/V5: 実デバイスを切り替えずパイプラインへ直接注入する。
  // startDebugServer内でJIDO_E2E=1を必須にしているため、通常起動ではソケットを作らない。
  if (!languageUiParityRun) {
    void startDebugServer(listen, speak).catch((err) => {
      console.error(`E2E debug server failed: ${(err as Error).message}`)
    })
  }
  // V9のマイク上書き(JIDO_E2E_MIC)はmainの取込セッションが直接読む(下のMicSessionController)
  // S7-12: マイク中心の製品のため、初回起動時点で権限プロンプトを出す(会議中の不意の全滅を防ぐ)
  if (!languageUiParityRun) void ensureMicAccess()

  // Listen(R15 タップ方式): 既定デバイスは一切変更せず、システム出力をタップして会議音声を取得
  ipcMain.handle(
    IPC.R2M.LISTEN_START,
    async () => {
      const input = buildRecordingStartInput(
        { systemAudioPermission: 'required', tapReadyTimeoutMs: 10_000 },
        languagePreferences.snapshot
      )
      return startRecordingCore(input, {
        currentStatus: () => listen.getStatus(),
        ensurePermission: ensureMicAccess,
        prepareMeeting: () => {
          listen.setInitialCapabilitySelection(null)
          listen.setSessionStamp(meetingStamp(new Date()))
        },
        startListen: async (recordingInput) => {
          const sttHint = recordingInput.sttHint === 'auto'
            ? 'auto'
            : toWireV1(recordingInput.sttHint)
          return listen.start(preferencesToListenOptions(), { sttHint })
        },
        startTap: async () => {
          const result = await listenTapLifecycle?.start()
          return result ?? { ok: false, reason: 'tap_start_failed' }
        },
        announceTapFailure: () => listen.announceMessage(
          '会議音声の取得を開始できませんでした。システムオーディオ録音の許可を確認して再度開始してください'
        ),
        rollback: async () => {
          const failedStatus = await listen.stop()
          await relay?.stopMeeting()
          languageRuntime?.endMeeting()
          return failedStatus
        }
      })
    }
  )
  ipcMain.handle(IPC.R2M.LISTEN_STOP, async () => {
    listenTapLifecycle?.stop()
    speak.stopLive()
    const status = await listen.stop()
    await relay?.stopMeeting()
    languageRuntime?.endMeeting()
    return status
  })
  ipcMain.handle(IPC.R2M.LISTEN_SET_LANGS, async (_e, payload: unknown) => {
    const command = legacyListenOptionsToPreferencesCommand(
      payload,
      languagePreferences.snapshot.preferences.revision
    )
    if ('ok' in command && !command.ok) return command
    const result = await languagePreferences.execute(command)
    if (!result.ok) return result
    const next = result.snapshot.preferences
    const opts: ListenOptions = {
      myLang: isSelectableLanguageId(next.selfLanguage)
        ? toWireV1(next.selfLanguage)
        : 'en',
      meetingLang: isSelectableLanguageId(next.otherLanguage)
        ? toWireV1(next.otherLanguage)
        : 'auto'
    }
    const localDone = listen.setLangsLive(opts)
    const relayDone = relay?.setLanguages(opts)
    speak.onLangsChanged()
    await Promise.allSettled([relayDone])
    await localDone
    return result
  })
  ipcMain.handle(IPC.R2M.THREAD_RESET, () => {
    listen.resetThread(meetingStamp(new Date()))
  })
  // S31-1: 通訳ボタン(GUI)。ホットキーと同じ状態機械を叩く=経路を二重に持たない
  ipcMain.handle(IPC.R2M.SPEAK_PTT, (_e, action: 'tap' | 'hold-start' | 'hold-end') => {
    if (action === 'tap') speak.onHotkeyTap()
    else if (action === 'hold-start') speak.onPointerHoldStart()
    else speak.onPointerHoldEnd()
  })
  ipcMain.handle(IPC.R2M.MINUTES_EXPORT, () => listen.exportMinutes())
  // S31-3: 議事録パネルの「更新」。生成のみでファイルは書かない
  ipcMain.handle(IPC.R2M.MINUTES_REFRESH, () => listen.refreshLiveMinutesNow())
  ipcMain.handle(IPC.R2M.MINUTES_CHOOSE_FOLDER, async () => {
    if (!cockpit) return null
    const res = await dialog.showOpenDialog(cockpit, {
      title: '議事録の保存先フォルダを選択',
      buttonLabel: 'このフォルダにする',
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  // S20/S26-6: 会議履歴(閲覧+フォルダ整理・リネーム・ゴミ箱移動。音声経路には触れない)
  ipcMain.handle(IPC.R2M.HISTORY_LIST, () => listHistory())
  ipcMain.handle(IPC.R2M.HISTORY_GET, (_e, stamp: string) => getHistorySession(String(stamp)))
  ipcMain.handle(IPC.R2M.HISTORY_CREATE_FOLDER, (_e, name: string) => createFolder(String(name)))
  ipcMain.handle(
    IPC.R2M.HISTORY_RENAME,
    (_e, p: { kind: 'session' | 'folder'; id: string; name: string }) =>
      renameHistoryItem(p.kind === 'folder' ? 'folder' : 'session', String(p.id), String(p.name))
  )
  ipcMain.handle(
    IPC.R2M.HISTORY_CONTEXT_MENU,
    (_e, target: { kind: 'session'; stamp: string } | { kind: 'folder'; id: string }) =>
      showHistoryContextMenu(cockpit, target)
  )
  ipcMain.handle(
    IPC.R2M.HEADER_MENU,
    (_e, state: { hasTranscript: boolean; exporting: boolean }) => showHeaderMenu(cockpit, state)
  )
  ipcMain.handle(
    IPC.R2M.PANE_MENU,
    (
      _e,
      p: {
        pane: 'transcript' | 'minutes'
        segment?: { original: string; full: string }
        hasContent: boolean
        canExport: boolean
        exporting: boolean
      }
    ) => showPaneMenu(cockpit, p)
  )

  // S9-6拡張: JIDO_DEBUG=1のときだけ、実地デバッグ用に「マイク入力」「仮想マイク送出AI音声」
  // 「仮想マイク最終ミックス(=相手が実際に聞く音)」をuserData/debug/へWAV保存する
  let dbgMicRec: MeetingRecorder | null = null
  let dbgVmicRec: MeetingRecorder | null = null
  if (process.env.JIDO_DEBUG === '1') {
    const dbgDir = join(app.getPath('userData'), 'debug')
    const stamp = meetingStamp(new Date())
    dbgMicRec = new MeetingRecorder(
      dbgDir,
      { maxTotalBytes: 512 * 1024 * 1024, chunkMs: 10 * 60_000, sampleRate: 16_000 },
      `dbg-mic-${stamp}`
    )
    const dbgSpeakRec = new MeetingRecorder(
      dbgDir,
      { maxTotalBytes: 512 * 1024 * 1024, chunkMs: 10 * 60_000, sampleRate: 24_000 },
      `dbg-speak-out-${stamp}`
    )
    speak.onDebugAudioOut = (buf) => dbgSpeakRec.push(Buffer.from(buf))
    // 相手が実際に聞く音: 仮想マイク入力をmainがネイティブ取込して録音する(16k PCM16)。
    // S33-4a: 旧renderer並行キャプチャ+AUDIO_DEBUG_VMIC_FRAME(IPC逆流)の置き換え
    dbgVmicRec = new MeetingRecorder(
      dbgDir,
      { maxTotalBytes: 512 * 1024 * 1024, chunkMs: 10 * 60_000, sampleRate: 16_000 },
      `dbg-vmic-${stamp}`
    )
    const dbgVmicFeed = createMicFeed('debug-vmic', {
      outputRate: 16_000,
      chunkFrames: 800, // 50ms
      onFrame: (frame) => dbgVmicRec?.push(Buffer.from(frame)),
      onExit: () => setTimeout(startDbgVmic, 5_000)
    })
    // 仮想マイクが未導入・列挙前でも5秒周期で自己回復する(デバッグ専用の簡易リトライ)
    function startDbgVmic(): void {
      void audioDeviceStatus()
        .then((st) => {
          const name = resolveVirtualMicName(
            st.devices.filter((d) => d.inputs > 0).map((d) => d.name),
            config.virtualMic.candidates
          )
          if (name) dbgVmicFeed.start(name)
          else setTimeout(startDbgVmic, 5_000)
        })
        .catch(() => setTimeout(startDbgVmic, 5_000))
    }
    startDbgVmic()
    // 旧dbg-tx-ai(renderer worklet出力タップ)はS33-4bで撤去: ネイティブ再生では
    // 仮想マイクへの注入枝=AI音声のみ(原声ミックスなし=R19v4)であり、
    // dbg-vmic(最終ミックスのネイティブ取込)が同じ信号を同じ時間軸で記録する
    // S9-6拡張v3: live中の内部テキスト(source=入力書き起こし/spoken=送出訳)をJSONLで永続化。
    // /stateの1秒サンプリング(末尾200字)では失われるdeltaを絶対時刻つきで残す
    const dbgTextsPath = join(dbgDir, `dbg-texts-${stamp}.jsonl`)
    mkdirSync(dbgDir, { recursive: true })
    speak.onDebugText = (kind, text) => {
      appendFile(dbgTextsPath, JSON.stringify({ t: Date.now(), kind, text }) + '\n', () => {})
    }
    console.log(
      `[debug] 録音先: ${dbgDir} (dbg-mic-${stamp}.wav / dbg-speak-out-${stamp}.wav / ` +
        `dbg-vmic-${stamp}.wav=相手が聞く最終ミックス(=注入AI枝) / dbg-texts-${stamp}.jsonl)`
    )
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
    // S7-19(v4): 48k取込をここで一度だけ整数比変換し、16k(Listen me/ローカルSTT/simul)と
    // 24k(realtime直送)へ分配する
    onFrame: (frame48) => {
      const i48 = new Int16Array(frame48)
      // S7-19(v2): STTレーンのみゲイン補償(raw取込でVAD下限割れを防ぐ)。24kはraw直送
      const i16 = applyGainInt16(downsample48to16(i48), STT_LANE_GAIN)
      const i24 = downsample48to24(i48)
      const frame16 = i16.buffer as ArrayBuffer
      dbgMicRec?.push(Buffer.from(frame16))
      speak.pushAudio(frame16, i24.buffer as ArrayBuffer)
      listen.pushMyAudio(frame16)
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
    mic?.setListening(listening)
    recoverPurchaseOnListening(listening)
  }
  // 起動直後の表示用(設定画面の音声デバイス欄): 一度だけ現在のデバイス状態を公開する
  void audioDeviceStatus().then(publishDeviceStatus).catch(() => {})
  // 旧AUDIO_FLOW_REPORT(rendererの再生投入カウンタ報告)はS33-4bで撤去:
  // 再生カウンタはmain内のSpeakPlayback.counters()で完結する(S14-1 v3)
  ipcMain.handle(IPC.R2M.SPEAK_COMMIT, (_e, text: string) => speak.commitText(text))
  ipcMain.handle(IPC.R2M.SPEAK_LIVE, async (_e, on: boolean) => {
    if (on) {
      await ensureMicAccess()
      await speak.startLive()
    } else {
      speak.stopLive()
    }
  })
  // 旧SPEAK_PLAYBACK_DONE(rendererの再生完了通知)はS33-4bで撤去:
  // speaking→idleはmainがネイティブ再生の排水完了を直接検知して駆動する(R10)
  // S7-15: renderer初期化時の状態pull(push購読確立前のannounce取り逃がし対策)
  ipcMain.handle(IPC.R2M.STATUS_GET, () => listen.getStatus())
  ipcMain.handle(IPC.R2M.STT_MODEL_RETRY, () => {
    whisperModelManager?.retryInBackground()
  })
  ipcMain.handle(IPC.R2M.LANGUAGE_SNAPSHOT_GET, () => languageBootstrap?.snapshot)
  ipcMain.handle(IPC.R2M.LANGUAGE_CATALOG_GET, () => languageBootstrap?.catalog)
  ipcMain.handle(IPC.R2M.LANGUAGE_COMMAND, async (_event, command: LanguageCommand) => {
    if (!languageBootstrap) throw new Error('language_controller_unavailable')
    if (!command || typeof command !== 'object') throw new Error('invalid_language_command')
    const result = await languageBootstrap.command(command)
    const snapshot = 'snapshot' in result ? result.snapshot : result
    cockpit?.webContents.send(IPC.M2R.LANGUAGE_SNAPSHOT, snapshot)
    return result
  })
  ipcMain.handle(
    IPC.R2M.LANGUAGE_SETUP_LIFECYCLE,
    (_event, command: LanguageSetupLifecycleCommand) => {
      if (!languageBootstrap) throw new Error('language_controller_unavailable')
      if (command.kind === 'retry_language_hydrate') {
        if (!languageHydrator) throw new Error('language_hydrator_unavailable')
        return languageHydrator.retryLifecycle(
          command.failedHydrateGeneration,
          (signal) => languageBootstrap!.readHydration(signal)
        )
      }
      return languageBootstrap.lifecycle(command)
    }
  )
  ipcMain.handle(IPC.R2M.LANGUAGE_SETUP_RESET, async (_event, expectedRawSha256: string) => {
    if (!languageBootstrap) throw new Error('language_controller_unavailable')
    if (!/^[a-f0-9]{64}$/u.test(expectedRawSha256)) throw new Error('invalid_raw_sha256')
    const result = await languageBootstrap.resetProgress(expectedRawSha256)
    if (result.kind === 'setup_progress_reset') {
      startLanguageHydration()
    }
    return result
  })
  ipcMain.handle(IPC.R2M.LANGUAGE_UPDATE_CHECK, () => ({
    kind: 'unavailable' as const,
    reason: 'updater_not_configured' as const
  }))
  ipcMain.handle(IPC.R2M.LANGUAGE_CLOSE_READY, (event, flushed: boolean) => {
    if (!flushed || !cockpit || event.sender.id !== cockpit.webContents.id) return
    languageCloseApprovedWebContentsId = event.sender.id
    cockpit.close()
  })
  ipcMain.handle(IPC.R2M.LANGUAGE_QUIT_READY, (event, _flushed: boolean) => {
    if (!cockpit || event.sender.id !== cockpit.webContents.id) return
    continueLanguageQuit()
  })

  // 設定(GUIで完結)。GETはキー実値を含まないSafeSettings、SETは差分パッチを受ける。
  // 旧実装は全設定(APIキー平文含む)をrendererと往復させており不変条件違反だった
  ipcMain.handle(IPC.R2M.SETTINGS_GET, () => toSafeSettings(loadSettings()))
  ipcMain.handle(IPC.R2M.SETTINGS_SET, async (_e, patch: SettingsPatch) => {
    const prev = loadSettings()
    const next = mergeSettingsPatch(prev, patch)
    saveSettings(next)
    // 副作用は変更キーに応じて選択する。言語変更のたびにLLM再検出やfn-listenerの
    // kill→respawnを走らせない(レイテンシ最優先+PTT監視の瞬断防止)
    let providersRefreshed = false
    if (
      next.processingMode !== prev.processingMode
    ) {
      // S32-4: 実効モードはクラウド活性と合成する(オフラインでcloudを選んでも実効はlocal)
      const desired = effectiveProcessingMode(next.processingMode)
      if (speak.phaseNow() === 'idle') {
        pendingProcessingMode = null
        await applyProcessingMode(desired)
        providersRefreshed = true
      } else {
        // 保存は済ませ、現在セッションのproviderは固定。idle復帰時に次セッション用へ反映する。
        pendingProcessingMode = desired
      }
    }
    if (patch.openaiApiKey !== undefined) {
      // S32-2: キーの有無はクラウド活性の構成要素(活性が変われば上のonChangeが走る)
      getCloudHealth().refresh()
    }
    if (patch.openaiApiKey !== undefined && !providersRefreshed) {
      await listen.refreshProviders() // LLM再検出(OpenAI/ローカル)
    }
    if (patch.pttKey !== undefined && patch.pttKey !== prev.pttKey) setupHotkeys(next)
    if (patch.meetingBrief !== undefined) listen.setBrief(next.meetingBrief)
    // S22: 画面共有保護の変更は稼働中ウィンドウへ即時反映
    if (patch.screenShareProtection !== undefined) {
      cockpit?.setContentProtection(next.screenShareProtection)
    }
    return toSafeSettings(next)
  })
  ipcMain.handle(IPC.R2M.OPEN_PRIVACY_SETTINGS, () =>
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
    )
  )
  ipcMain.handle(IPC.R2M.SETUP_RUN, () => ensureAudioDrivers(cockpit))
  // S6-7(S33-4b): 自己診断はmainがネイティブ再生+ネイティブ取込のループバックで行う
  ipcMain.handle(IPC.R2M.SETUP_DIAG, runConfiguredVirtualMicSelfTest)

  setupHotkeys(settings)
  createCockpit()
  if (pendingCommercialDeepLink) {
    void commercialEdition.handleDeepLink(pendingCommercialDeepLink)
    pendingCommercialDeepLink = null
  }

  // 起動時の自動セットアップ(S6-1): 仮想マイクドライバ導入(初回のみ管理者認証)
  if (process.env.JIDO_E2E !== '1') {
    void (async () => {
      try {
        const summary = await ensureAudioDrivers(cockpit)
        if (summary.error) {
          listen.announceMessage(`セットアップ未完了: ${summary.error}`)
        }
        await removeLegacyAudioAggregate() // 旧方式「自動通訳くん Output」が残っていたら掃除
      } catch (err) {
        listen.announceMessage(`自動セットアップに失敗: ${(err as Error).message}`)
      }
    })()
  }

  // S31-4: 日時タイトルのまま溜まっている過去会議へ一度きりの自動命名を走らせる。
  // 起動直後の重い処理を避けるため少し遅らせ、E2Eでは実行しない
  if (process.env.JIDO_E2E !== '1') {
    setTimeout(() => {
      void migrateMeetingTitles(() => cockpit).catch((err: unknown) => {
        console.warn(`[history] 過去会議の自動命名に失敗: ${(err as Error).message}`)
      })
    }, 5_000)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createCockpit()
    void recoverPurchaseSingleFlight()
  })
  app.on('browser-window-focus', () => {
    void recoverPurchaseSingleFlight()
  })
})

/** S30-11: 終了処理が固まってもプロセスを残さないための上限(この時間で強制exit) */
const QUIT_CLEANUP_TIMEOUT_MS = 8_000

app.on('before-quit', (event) => {
  if (
    languageQuitApproved ||
    languageBootstrap?.snapshot.hydration !== 'needs_setup' ||
    !cockpit ||
    cockpit.isDestroyed()
  ) {
    return
  }
  event.preventDefault()
  if (languageQuitStartedAt !== null) return
  languageQuitStartedAt = Date.now()
  cockpit.webContents.send(IPC.M2R.LANGUAGE_QUIT_REQUEST, {
    deadlineMs: QUIT_CLEANUP_TIMEOUT_MS
  })
  languageQuitTimer = setTimeout(continueLanguageQuit, QUIT_CLEANUP_TIMEOUT_MS)
})

app.on('will-quit', (e) => {
  globalShortcut.unregisterAll()
  stopFn?.()
  listenTapLifecycle?.stop()
  getCloudHealth().stop() // S32-2: プローブタイマーを畳む
  // S33-2: 登録簿系(FM/翻訳/TTSレーン・whisperサーバ)を単一マネージャで畳む
  // (旧: stopWhisperServer() と disposeAppleFmClients() の個別呼び出し)
  disposeAllHelperProcesses()
  speak?.stopLive()
  // 通訳モード中に終了しても既定入力を実マイクへ必ず復元する(S6-8 v4: ルートマネージャ経由)
  e.preventDefault()
  // S30-11: 片付けが1つでもハングすると app.exit(0) に到達せず、
  // 「窓は閉じたのにプロセスとヘルパーが残り続ける」ゾンビ状態になる(実地2026-08-11/AP-09)。
  // 期限とexitの一意性は純ロジック(guardedQuit)が持ち、テストで守られている
  guardedQuit({
    timeoutMs: Math.max(
      0,
      QUIT_CLEANUP_TIMEOUT_MS - (languageQuitStartedAt === null ? 0 : Date.now() - languageQuitStartedAt)
    ),
    onTimeout: () =>
      console.error(`[quit] cleanup timed out after ${QUIT_CLEANUP_TIMEOUT_MS}ms; forcing exit`),
    exit: () => app.exit(0),
    cleanup: async () => {
      // S12-4: Listen中の終了でも発言ログ・議事録を保存する(停止忘れ→⌘Qで会議記録が
      // 丸ごと消える実地リスクの防止。録音wavは連続書き込みだがmd保存はstop()のみだった)
      await listen?.stop().catch(() => {})
      await commercialEdition?.relay?.stopMeeting().catch(() => {})
      commercialEdition?.relay?.dispose()
      // S33-4a: マイク取込セッションの区間制御を畳む(feed本体はstopTrackedSessionsが安全網)
      mic?.dispose()
      // S33-2: セッション系ヘルパー(tap/voiceAgent/micFeed/embedClient)の安全網。
      // 各所有者(上のtap?.stop / speak.stopLive / listen.stop)が先に停止済みでも冪等
      stopTrackedSessions()
      // S33-3: 既定入力の復元はdisposeAllHelperProcesses(will-quit冒頭)と独立に必ず走る。
      // speak未生成の異常系は復元専用の安全網(実行権と独立、offのみ)で復元する
      await (speak ? speak.releaseAudioRoute() : restoreDefaultInput('will-quit-fallback')).catch(
        () => {}
      )
    }
  })
})

app.on('window-all-closed', () => {
  app.quit()
})
