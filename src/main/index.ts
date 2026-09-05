import { app, dialog, globalShortcut } from 'electron'
import 'dotenv/config'
import { EDITION } from '@edition/main'
import { guardedQuit } from '@shared/quitGuard'
import { loadSettings } from './settings'
import { getCloudHealth } from './cloudHealth'
// S33-2/S33-3: 外部プロセスの取得・全停止とデバイス操作は単一マネージャ(helperProcesses)経由
import {
  disposeAllHelperProcesses,
  restoreDefaultInput,
  stopTrackedSessions
} from './helperProcesses'
import { registerLastResortProcessHandlers } from './ipcSend'
import { ProcessLifecycleJournal } from './lifecycleJournal'
import {
  commercialEdition,
  languageUiParityRun,
  lifecycleJournal,
  listen,
  meetingRuntime,
  parityFixtureRequested,
  setLifecycleJournal,
  speak
} from './runtime/compositionState'
import * as ui from './runtime/UiIpcRegistry'
import * as billing from './runtime/BillingRuntime'
import * as audio from './runtime/AudioRuntime'

// Phase 9 composition root: app lifecycle + the wiring of the three runtimes only.
// Boot order inside whenReady is the order the former inline blocks ran (R10).
ui.bindUiIpcRegistry(billing.uiRegistryDeps)

registerLastResortProcessHandlers(undefined, (message, reason) => {
  console.error(message, reason)
  lifecycleJournal?.recordProcessFault(
    message.endsWith('uncaughtException') ? 'uncaughtException' : 'unhandledRejection',
    reason
  )
})

if (parityFixtureRequested && app.isPackaged) {
  throw new Error('E2E parity fixture is forbidden in a packaged application')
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
    ui.restoreMainWindow?.()
  })
}
billing.registerCommercialDeepLinks()

app.whenReady().then(() => {
  lifecycleJournal?.recordReady()
  audio.bootWhisperModel()
  billing.bootNotificationDedupe()
  ui.bootDockIcon()
  // S55 v2: safeStorage may wait indefinitely on a locked/stale Keychain ACL. Every edition
  // reads only non-secret settings on the main thread; Personal hydrates its key in the
  // same-executable worker after the first usable window is visible.
  const settings = loadSettings({ deferOpenAiCredential: true })
  ui.bootLanguageServices()
  audio.bootLanguageBootstrap()
  billing.bootCommercialEdition(settings)
  audio.bootListenPipeline()
  billing.bootProcessingStateOwner()
  audio.bootCaptureAndSpeak(settings)
  audio.bootLanguageRuntime()
  billing.bootCloudAuthority()
  audio.bootDiagnostics()
  ui.registerIpcHandlers({ ...audio.ipcPorts, ...billing.ipcPorts })
  audio.bootMicSession()
  ui.bootWindows(settings)
  billing.flushPendingDeepLink()
  audio.bootStartupAudioSetup()
  ui.scheduleTitleMigration(settings)
  ui.bindAppActivation()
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
      ui.stopFn?.()
      audio.listenTapLifecycle?.stop()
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
      audio.mic?.dispose()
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
