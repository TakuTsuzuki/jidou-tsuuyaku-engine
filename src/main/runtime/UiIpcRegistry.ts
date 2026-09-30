import type { MeetingIdleState } from '@shared/meetingIdle'
import { openExternalUrl } from '../externalOpen'
import { activityBounds, activityVisible, type MeetingActivityState } from '@shared/meetingActivity'
import { app, BrowserWindow, dialog, nativeImage, nativeTheme, Notification, screen } from 'electron'
import { join } from 'node:path'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { defaultTmpRoots, isEphemeralUserData } from '@shared/ephemeralProfile'
import { IPC } from '@shared/ipc'
import type {
  AppStatus,
  LoopbackResult,
  SetupSummary,
  UiLanguage,
  UserSettings
} from '@shared/types'
import { resolveUiLanguage, uiText } from '@shared/uiLanguage'
import type { BoostEntry } from '@shared/processingState'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import {
  clampCaptionBounds,
  defaultCaptionBounds,
  type WindowBounds
} from '@shared/windowSurface'
import { config } from '../config'
import { startShortcutServiceProcess } from '../hotkeys'
import { NativeShortcutService } from '../shortcutService'
import { ShortcutController, MeetingShortcutToggle, type ShortcutExecution } from '../shortcutController'
import { migrateShortcuts, type ShortcutAction, type ShortcutUpdateResult } from '@shared/shortcuts'
import { changeHotkeyPreferences } from '../hotkeyClaims'
import type { HotkeyClaimResult, MinutesExportResult } from '@shared/types'
import {
  createFolder,
  calendarEventOf,
  candidateEventIdOf,
  linkedEventOf,
  linkedNoneOf,
  confirmedAtOf,
  getHistorySession,
  historyDisplayTitle,
  listHistory,
  setCalendarEvent,
  setLinkedEvent,
  setConfirmedAt,
  renameHistoryItem,
  runHistoryBatch,
  sessionStamps,
  showHistoryContextMenu
} from '../history'
import { noteIsDeleted } from '../noteQueue'
import { MinutesDraftService } from '../minutesV2/draftService'
import { cloudMinutesAvailability, resolveExplicitLlm } from '../pipeline/llm'
import { loadProfile } from '../pipeline/profile/store'
import { saveMinutesToFolder } from '../minutesFile'
import { attachTextContextMenu, showHeaderMenu, showPaneMenu } from '../headerMenu'
import { migrateMeetingTitles } from '../autoTitleMigration'
import { createCalendarHelperRunner, listCalendars, listEventCalendars, listMyMeetingEvents, requestCalendarAccess, requestContactsAccess } from '../calendarSync'
import { currentMeetingEvent, MEETING_PROMPT_LEAD_MS, MeetingStartPrompt } from '../meetingStartPrompt'
import { calendarPromptText, callPromptText, createMinutesQuestionSlot, MeetingCallPrompt } from '../meetingCallPrompt'
import type { CaptureReader } from '@shared/interpreterPath'
import { myCalendarsView } from '@shared/myCalendars'
import {
  confirmMinutes,
  defaultMinutesSync,
  getMinutesRecord,
  listCalendarBackfill,
  listMinutesCalendarCandidates,
  readMinutesSession,
  runCalendarBackfill,
  syncNoteToCalendarNow,
  readNoteCalendarContext,
  type CalendarBackfillDeps,
  type MinutesConfirmDeps
} from '../minutesConfirm'
import { getCloudHealth } from '../cloudHealth'
import {
  loadSettings,
  mergeSettingsPatch,
  parseSettingsPatch,
  saveSettings,
  toSafeSettings
} from '../settings'
import { LanguagePreferencesStore } from '../language/LanguagePreferencesStore'
import { LanguagePreferencesService } from '../language/LanguagePreferencesService'
import { registerLanguagePreferencesIpc } from '../language/registerLanguagePreferencesIpc'
import { LocalTranslationReadinessService } from '../language/LocalTranslationReadinessService'
import { registerLocalTranslationReadinessIpc } from '../language/registerLocalTranslationReadinessIpc'
import {
  prepareApplePair,
  probeApplePairReadiness
} from '../pipeline/translate/appleMt'
import { prepareAppleSpeechAsset, probeAppleSpeechReadiness } from '../pipeline/stt/appleSpeech'
import { prepareSpeechLanguages } from '../pipeline/stt/prepareSpeechLanguages'
import { contentFreeRendererConsoleLine } from '../debugPrivacy'
import {
  allowedExternalHttpsUrl,
  authorizeRendererWebContents,
  externalHttpsHosts,
  revokeRendererWebContents,
  trustedIpcMain
} from '../ipcTrust'
import { registerBroadcastWindow, sendToWindow, withUsableWindow } from '../ipcSend'
import {
  cockpit,
  commercialEdition,
  currentUiLanguage,
  pricingModelPreview,
  languageRuntime,
  languageUiParityRun,
  lifecycleJournal,
  listen,
  meetingRuntime,
  providerBootstrap,
  setCockpit,
  setLanguagePreferences,
  setLocalTranslationReadiness,
  speak
} from './compositionState'

/**
 * Phase 9 composition-root split (move-only): UI runtime of the main process.
 *
 * Owns the BrowserWindow lifecycle (cockpit + caption rail), global hotkeys, quick
 * caption, the Language Settings V2 services behind the preload contract, and every
 * `ipcMain.handle` registration of the product. Function bodies were moved verbatim
 * from `src/main/index.ts`.
 *
 * Billing/Audio collaborators are injected (`UiIpcRegistryDeps` at bind time,
 * `UiIpcHandlerPorts` at registration time) so this module never imports the other
 * runtimes; `index.ts` is the only place that connects them.
 */

const ipcMain = trustedIpcMain

export interface UiIpcRegistryDeps {
  recoverPurchaseSingleFlight: () => Promise<void>
  refreshBoostEntry: () => Promise<BoostEntry>
}

/** Handlers owned by the other runtimes, registered here on their channel. */
export interface UiIpcHandlerPorts {
  getMeetingIdleState: () => MeetingIdleState
  respondToIdleWarning: (value: unknown) => Promise<void>
  startListening: () => Promise<unknown>
  setRecording: (value: unknown) => Promise<void>
  stopListening: () => Promise<AppStatus>
  checkBoostEntry: () => Promise<AppStatus>
  setMeetingProcessingMode: (value: unknown) => Promise<AppStatus>
  resetThread: () => Promise<void>
  speakLive: (on: unknown) => Promise<void>
  runAudioSetup: () => Promise<SetupSummary>
  runSetupDiagnostics: () => Promise<LoopbackResult>
  /** S75-3: 入力 IO 中の全プロセスと自分のプロセス木。null=観測不能 */
  observeCall: () => Promise<{ readers: CaptureReader[]; selfPids: number[] } | null>
}

let recoverPurchaseSingleFlight: UiIpcRegistryDeps['recoverPurchaseSingleFlight']
let refreshBoostEntry: UiIpcRegistryDeps['refreshBoostEntry']

/** Connect the Billing/Audio collaborators. Must run before `bootWindows`/IPC use. */
export function bindUiIpcRegistry(deps: UiIpcRegistryDeps): void {
  ({ recoverPurchaseSingleFlight, refreshBoostEntry } = deps)
}

export let restoreMainWindow: (() => void) | null = null
/** PTT key listener disposer (read by the quit cleanup in index.ts). */
export let stopFn: (() => void) | null = null
let captionWindow: BrowserWindow | null = null
let speakingAssistWindow: BrowserWindow | null = null
let activityWindow: BrowserWindow | null = null
let currentShowMeetingIndicator = true
let readMeetingIdleState: () => MeetingIdleState = () => null
/** S60-6: wall-clock start of the running meeting as the indicator shows it. */
let activityStartedAtMs: number | null = null
const meetingActivityState = (): MeetingActivityState | null =>
  activityStartedAtMs === null ? null : { startedAtMs: activityStartedAtMs }
let meetingShortcut: MeetingShortcutToggle | null = null
let meetingStartPrompt: MeetingStartPrompt | null = null
let meetingCallPrompt: MeetingCallPrompt | null = null
let shortcuts: ShortcutController | null = null
let currentScreenShareProtection = true

function createCockpit(screenShareProtection: boolean, onVisible?: () => void): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 640,
    minWidth: 900,
    minHeight: 400,
    title: '自動通訳くん',
    // コクピットは画面端/サブディスプレイ常駐を想定
    alwaysOnTop: false, // 設定でトグル予定
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  setCockpit(window)
  const rendererEntry = process.env.ELECTRON_RENDERER_URL ??
    pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const rendererWebContents = window.webContents
  authorizeRendererWebContents(rendererWebContents, rendererEntry)
  window.on('closed', () => {
    shortcuts?.endCapture(rendererWebContents.id)
    revokeRendererWebContents(rendererWebContents)
    if (cockpit === window) setCockpit(null)
  })
  rendererWebContents.on('render-process-gone', () => shortcuts?.endCapture(rendererWebContents.id))
  window.on('blur', () => shortcuts?.endCapture(rendererWebContents.id))
  // S42-4(AP-33): 使い捨てuserData(検証ハーネス起動)を正規起動と誤認しない。
  // 2026-08-23実地: 放置された署名検証インスタンスをユーザーが本物と誤認し、
  // 「APIキー未設定・クラウドに切り替わらない」として現れた。タイトルで恒久表示する
  // (ページ内容には触れないのでUI parityスクリーンショットへ影響しない)
  if (isEphemeralUserData(app.getPath('userData'), defaultTmpRoots(tmpdir()))) {
    const marker = (): string => uiText(
      currentUiLanguage(),
      '自動通訳くん [検証用の一時プロファイル — 本番設定は読まれていません]',
      '自動通訳くん [Temporary test profile — production settings are not loaded]'
    )
    window.setTitle(marker())
    window.on('page-title-updated', (event) => {
      event.preventDefault()
      withUsableWindow(window, (usableWindow) => usableWindow.setTitle(marker()))
    })
  }
  // S22: 画面共有・録画にコクピットを映さない(既定ON。設定でOFF可)。
  // macOSではNSWindow.sharingType=.noneに相当し、Zoom/Meetの共有画面に現れない
  window.setContentProtection(screenShareProtection)
  window.on('focus', () => {
    void recoverPurchaseSingleFlight()
  })
  // S26-8⑥: 選択テキスト・編集欄のmacOS標準コンテキストメニュー
  attachTextContextMenu(window, currentUiLanguage)

  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.webContents.on('will-redirect', (event) => event.preventDefault())
  const externalHosts = externalHttpsHosts(process.env.JIDO_RENDERER_EXTERNAL_HTTPS_HOSTS)
  rendererWebContents.setWindowOpenHandler(({ url }) => {
    const allowed = allowedExternalHttpsUrl(url, externalHosts)
    if (allowed) void openExternalUrl(allowed)
    return { action: 'deny' }
  })
  rendererWebContents.on('did-finish-load', () => {
    listen.announce()
    onVisible?.()
  })
  // S20-17(c): E2Eは従来の本文付き観測。配布用JIDO_DEBUGは構造情報のみ。
  if (process.env.JIDO_E2E === '1' || process.env.JIDO_DEBUG === '1') {
    rendererWebContents.on('console-message', (details) => {
      const message = details.message ?? ''
      if (process.env.JIDO_E2E !== '1') {
        const line = contentFreeRendererConsoleLine({ level: details.level, message })
        if (line) console.log(line)
        return
      }
      // 調査に要るのは自前の[dbg]と、画面が壊れる原因になるerror/warningだけ
      if (message.startsWith('[dbg]')) console.log(`[renderer] ${message}`)
      else if (details.level === 'error' || details.level === 'warning') {
        console.log(`[renderer:${details.level}] ${message}`)
      }
    })
  }
  // S30-11: 画面(renderer)の異常終了・無応答は今まで無記録だった。
  // 「アプリが落ちた」の切り分けに要るので必ず記録し、ユーザーにも知らせる
  rendererWebContents.on('render-process-gone', (_e, details) => {
    lifecycleJournal?.recordRendererGone(details)
    console.error(`[renderer] process gone: reason=${details.reason} exitCode=${details.exitCode}`)
    listen?.announceMessage(`画面プロセスが停止しました(${details.reason})。⌘Rで再読み込みできます`)
  })
  rendererWebContents.on('unresponsive', () => {
    lifecycleJournal?.recordUnresponsive()
    console.error('[renderer] unresponsive')
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(rendererEntry)
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }
  // Show immediately, but admit startup dialogs/credential work only after
  // the document loads. A visible empty BrowserWindow is not a usable UI.
  window.show()
  lifecycleJournal?.recordWindowShown()
  return window
}

const CAPTION_BOUNDS_FILE = 'caption-window-bounds.v1.json'

function readCaptionBounds(file = CAPTION_BOUNDS_FILE): WindowBounds {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  const fallback = defaultCaptionBounds(display.workArea)
  try {
    const parsed = JSON.parse(readFileSync(join(app.getPath('userData'), file), 'utf8')) as Partial<WindowBounds>
    if (typeof parsed.x !== 'number' || typeof parsed.y !== 'number' ||
      typeof parsed.width !== 'number' || typeof parsed.height !== 'number') return fallback
    const remembered = { x: parsed.x, y: parsed.y, width: parsed.width, height: parsed.height }
    const rememberedDisplay = screen.getDisplayMatching(remembered)
    return clampCaptionBounds(remembered, rememberedDisplay.workArea)
  } catch {
    return fallback
  }
}

function persistCaptionBounds(window: BrowserWindow, file = CAPTION_BOUNDS_FILE): void {
  if (window.isDestroyed()) return
  const destination = join(app.getPath('userData'), file)
  const temporary = `${destination}.tmp`
  try {
    const bounds = window.getBounds()
    writeFileSync(temporary, `${JSON.stringify(bounds)}\n`, { encoding: 'utf8', mode: 0o600 })
    renameSync(temporary, destination)
  } catch (error) {
    console.warn(`[caption] could not persist window bounds: ${(error as Error).message}`)
  }
}

function createCaptionWindow(screenShareProtection: boolean): BrowserWindow {
  if (captionWindow && !captionWindow.isDestroyed()) return captionWindow
  const bounds = readCaptionBounds()
  const window = new BrowserWindow({
    ...bounds,
    minWidth: 320,
    minHeight: 180,
    title: uiText(currentUiLanguage(), '字幕 — 自動通訳くん', 'Captions — 自動通訳くん'),
    frame: false,
    show: false,
    resizable: true,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151719' : '#f3f2ef',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      additionalArguments: ['--jido-surface=caption'],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  captionWindow = window
  window.setAlwaysOnTop(true, 'floating')
  // AP-88: without skipTransformProcessType Electron transforms the whole process into a
  // UIElement app (no Dock icon, no Cmd+Tab, main window hidden) and never transforms back.
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  window.setContentProtection(screenShareProtection)

  const rendererEntry = process.env.ELECTRON_RENDERER_URL ??
    pathToFileURL(join(__dirname, '../renderer/index.html')).href
  const entry = new URL(rendererEntry)
  entry.searchParams.set('surface', 'caption')
  const rendererWebContents = window.webContents
  authorizeRendererWebContents(rendererWebContents, entry.href)
  const unregisterBroadcast = registerBroadcastWindow(window)
  let boundsTimer: ReturnType<typeof setTimeout> | null = null
  const scheduleBoundsSave = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => persistCaptionBounds(window), 250)
  }
  window.on('move', scheduleBoundsSave)
  window.on('resize', scheduleBoundsSave)
  window.on('closed', () => {
    if (boundsTimer) clearTimeout(boundsTimer)
    revokeRendererWebContents(rendererWebContents)
    unregisterBroadcast()
    if (captionWindow === window) captionWindow = null
  })
  rendererWebContents.on('will-navigate', (event) => event.preventDefault())
  rendererWebContents.on('will-redirect', (event) => event.preventDefault())
  rendererWebContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  rendererWebContents.on('did-finish-load', () => listen.announce())
  rendererWebContents.on('render-process-gone', (_event, details) => {
    lifecycleJournal?.recordRendererGone(details)
    console.error(`[caption] renderer gone: reason=${details.reason} exitCode=${details.exitCode}`)
  })
  rendererWebContents.on('unresponsive', () => {
    lifecycleJournal?.recordUnresponsive()
    console.error('[caption] renderer unresponsive')
  })

  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(entry.href)
  else void window.loadFile(join(__dirname, '../renderer/index.html'), { query: { surface: 'caption' } })
  window.once('ready-to-show', () => window.showInactive())
  return window
}

/** Activity is a view of Listen, including starts/stops initiated outside the cockpit. */
function bootActivityWindow(): void {
  let ready = false
  let displayId: number | undefined
  let lastIdleSnapshot: string | undefined
  let lastActivitySnapshot: string | undefined
  const tick = (): void => {
    const active = listen.getStatus().listening
    if (!active) activityStartedAtMs = null
    else if (activityStartedAtMs === null) activityStartedAtMs = Date.now()
    const idle = readMeetingIdleState()
    const focused = BrowserWindow.getFocusedWindow()
    const appInFront = !!focused && focused !== activityWindow && !focused.isDestroyed() && focused.isVisible()
    if (!activityVisible({ listening: active, indicatorEnabled: currentShowMeetingIndicator, appInFront,
      warning: idle !== null })) {
      withUsableWindow(activityWindow, window => {
        if (window.isVisible()) window.hide()
      })
      displayId = undefined
      return
    }
    if (!activityWindow || activityWindow.isDestroyed()) {
      ready = false
      lastIdleSnapshot = undefined
      lastActivitySnapshot = undefined
      const window = new BrowserWindow({
        ...activityBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea, idle !== null),
        title: '自動通訳くん — Meeting activity', type: 'panel',
        frame: false, transparent: true, hasShadow: false, show: false,
        resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true,
        webPreferences: { preload: join(__dirname, '../preload/index.js'),
          additionalArguments: ['--jido-surface=activity'], sandbox: true,
          contextIsolation: true, nodeIntegration: false, webSecurity: true }
      })
      activityWindow = window
      window.setAlwaysOnTop(true, 'floating')
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
      window.setContentProtection(currentScreenShareProtection)
      const entry = new URL(process.env.ELECTRON_RENDERER_URL ??
        pathToFileURL(join(__dirname, '../renderer/index.html')).href)
      entry.searchParams.set('surface', 'activity')
      const contents = window.webContents
      authorizeRendererWebContents(contents, entry.href)
      contents.on('will-navigate', event => event.preventDefault())
      contents.on('will-redirect', event => event.preventDefault())
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('render-process-gone', () => window.destroy())
      window.on('closed', () => {
        revokeRendererWebContents(contents)
        if (activityWindow === window) { activityWindow = null; ready = false }
      })
      window.once('ready-to-show', () => { ready = true })
      void window.loadURL(entry.href).catch(() => window.destroy())
    }
    if (!ready) return
    const displays = screen.getAllDisplays()
    const display = displays.find(item => item.id === displayId) ??
      screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    displayId = display.id
    withUsableWindow(activityWindow, window => {
      const bounds = activityBounds(display.workArea, idle !== null)
      const snapshot = JSON.stringify(idle)
      if (lastIdleSnapshot !== snapshot) {
        sendToWindow(window, IPC.M2R.MEETING_IDLE_STATE, idle)
        lastIdleSnapshot = snapshot
      }
      const activity = meetingActivityState()
      const activitySnapshot = JSON.stringify(activity)
      if (lastActivitySnapshot !== activitySnapshot) {
        sendToWindow(window, IPC.M2R.MEETING_ACTIVITY_STATE, activity)
        lastActivitySnapshot = activitySnapshot
      }
      const current = window.getBounds()
      if (current.x !== bounds.x || current.y !== bounds.y ||
        current.width !== bounds.width || current.height !== bounds.height) window.setBounds(bounds)
      if (!window.isVisible()) window.showInactive()
    })
  }
  const timer = setInterval(tick, 250)
  app.once('before-quit', () => clearInterval(timer))
}

function showCaptionWindow(screenShareProtection: boolean): void {
  if (captionWindow && !captionWindow.isDestroyed()) {
    if (!captionWindow.isVisible()) captionWindow.showInactive()
    return
  }
  createCaptionWindow(screenShareProtection)
}

function hideCaptionWindow(): void {
  withUsableWindow(captionWindow, (window) => {
    persistCaptionBounds(window)
    window.hide()
  })
}

function showSpeakingAssist(): void {
  if (withUsableWindow(speakingAssistWindow, window => window.showInactive())) return
  const file = 'speaking-assist-bounds.v1.json'
  const window = new BrowserWindow({
    ...readCaptionBounds(file), minWidth: 320, minHeight: 240,
    title: '自動通訳くん', frame: false, show: false, resizable: true,
    minimizable: false, fullscreenable: false, skipTaskbar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#151719' : '#f3f2ef',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      additionalArguments: ['--jido-surface=speak-assist'],
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true
    }
  })
  speakingAssistWindow = window
  window.setAlwaysOnTop(true, 'floating')
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  window.setContentProtection(currentScreenShareProtection)
  const entry = new URL(process.env.ELECTRON_RENDERER_URL ?? pathToFileURL(join(__dirname, '../renderer/index.html')).href)
  entry.searchParams.set('surface', 'speak-assist')
  const contents = window.webContents
  authorizeRendererWebContents(contents, entry.href)
  const unregister = registerBroadcastWindow(window)
  let boundsTimer: ReturnType<typeof setTimeout> | undefined
  const saveBounds = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => persistCaptionBounds(window, file), 250)
  }
  window.on('move', saveBounds)
  window.on('resize', saveBounds)
  window.on('close', () => persistCaptionBounds(window, file))
  window.on('closed', () => {
    if (boundsTimer) clearTimeout(boundsTimer)
    unregister(); revokeRendererWebContents(contents)
    if (speakingAssistWindow === window) speakingAssistWindow = null
  })
  contents.on('will-navigate', event => event.preventDefault())
  contents.on('will-redirect', event => event.preventDefault())
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  if (process.env.ELECTRON_RENDERER_URL) void window.loadURL(entry.href)
  else void window.loadFile(join(__dirname, '../renderer/index.html'), { query: { surface: 'speak-assist' } })
  window.once('ready-to-show', () => window.showInactive())
}

function runQuickCaption(screenShareProtection: boolean): void {
  const visible = !!captionWindow && !captionWindow.isDestroyed() && captionWindow.isVisible()
  if (visible) hideCaptionWindow()
  else showCaptionWindow(screenShareProtection)
}

let hotkeyClaimResult: HotkeyClaimResult | undefined
const hotkeySettingsView = (settings: UserSettings) => ({ ...toSafeSettings(settings), hotkeyClaimResult })

function runShortcut(action: ShortcutAction, execution: ShortcutExecution): void {
  if (action === 'captions') { runQuickCaption(currentScreenShareProtection); return }
  if (action === 'cancel' || execution === 'cancel') {
    if (speak.phaseNow() !== 'live') speak.cancel()
    return
  }
  if (action === 'speak') {
    if (speak.phaseNow() === 'live') return
    showSpeakingAssist()
    if (execution === 'hold-start') speak.onPointerHoldStart()
    else if (execution === 'hold-end') speak.onPointerHoldEnd()
    else speak.onHotkeyTap()
    return
  }
  void meetingShortcut?.run().catch(() => { restoreMainWindow?.() })
}

function setupHotkeys(settings: UserSettings): void {
  stopFn?.()
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  const service = new NativeShortcutService(() => startShortcutServiceProcess(app.isPackaged), event => {
    controller.handle(event)
    if (event.event === 'reset' && event.reason === 'disconnected' && !stopped) scheduleRetry()
  })
  const controller = new ShortcutController({
    service,
    bindings: migrateShortcuts(settings),
    save: bindings => saveSettings({ ...loadSettings({ deferOpenAiCredential: true }), shortcuts: bindings }, { updateOpenAiCredentialCache: false }),
    run: runShortcut,
    launchAtLogin: () => app.getLoginItemSettings().openAtLogin,
    legacyAssignmentsChanged: () => {
      try {
        const journal = JSON.parse(readFileSync(join(app.getPath('userData'), 'hotkey-preferences-backup.json'), 'utf8'))
        return Array.isArray(journal) && journal.length > 0 && loadSettings({ deferOpenAiCredential: true }).hotkeySetup !== 'restored'
      } catch { return false }
    },
    changed: snapshot => {
      listen.setPttReady(snapshot.bindings.speak?.kind === 'modifier' && snapshot.availability.speak === 'ready')
      listen.setPttFallbackReady(snapshot.bindings.speak?.kind === 'key' && snapshot.availability.speak === 'ready')
      sendToWindow(cockpit, IPC.M2R.SHORTCUTS_CHANGED, snapshot)
    },
    capture: candidate => {
      withUsableWindow(cockpit, window => {
        const contents = window.webContents
        contents.send(IPC.M2R.SHORTCUT_CAPTURE, candidate)
      })
    }
  })
  shortcuts = controller
  const scheduleRetry = (): void => {
    if (retryTimer || stopped) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (stopped) return
      void controller.start().then(() => {
        if (Object.values(controller.snapshot().availability).includes('unavailable')) scheduleRetry()
      })
    }, 5_000)
    retryTimer.unref()
  }
  void controller.start().then(() => {
    if (Object.values(controller.snapshot().availability).includes('unavailable')) scheduleRetry()
  })
  stopFn = () => {
    stopped = true
    if (retryTimer) clearTimeout(retryTimer)
    controller.dispose()
    service.dispose()
    if (shortcuts === controller) shortcuts = null
  }
}

/** 開発起動時のDockアイコン(パッケージ版はbuild/icon.icnsがバンドルされる) */
export function bootDockIcon(): void {
  if (!app.isPackaged) {
    const icon = nativeImage.createFromPath(join(__dirname, '../../build/icon.png'))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }
}

/**
 * Language Settings V2 services (preferences + local readiness) and their IPC
 * registration. Runs after whenReady; nothing here touches audio or billing.
 */
export function bootLanguageServices(): void {
  const languagePreferences = new LanguagePreferencesService({
    store: new LanguagePreferencesStore(app.getPath('userData')),
    preferredSystemLanguages: app.getPreferredSystemLanguages(),
    requestRuntimePairTransition: (pair, preferencesRevision) => {
      // start()はpreferences snapshot読取からlistening=trueまで同期的に進む。ここで停止中なら
      // 次回startが保存済みpairを読み、稼働中ならcoordinatorのLWW反映が最後の保存を勝たせる。
      if (!listen?.getStatus().listening || !languageRuntime) return
      void languageRuntime.changeSavedPair({
        myLanguage: pair.selfLanguage,
        meetingLanguage: pair.otherLanguage
      }, preferencesRevision).catch(() => undefined)
    }
  })
  setLanguagePreferences(languagePreferences)
  registerLanguagePreferencesIpc(ipcMain, languagePreferences)
  const localTranslationReadiness = new LocalTranslationReadinessService({
    probe: async (pair, options) => {
      const source = toWireV1(pair.source), target = toWireV1(pair.target)
      const mt = await probeApplePairReadiness(config.appleMt, source, target, options)
      if (mt !== 'installed') return mt
      for (const language of new Set([source, target])) {
        const speech = await probeAppleSpeechReadiness(config.appleStt, language, options)
        if (speech !== 'installed') return speech
      }
      return 'installed'
    },
    prepare: async (pair) => {
      const source = toWireV1(pair.source)
      const target = toWireV1(pair.target)
      const readiness = await prepareApplePair(config.appleMt, source, target)
      if (readiness === 'installed') {
        // The existing explicit "download local language" action authorizes the matching
        // STT assets too. Run them serially so first-use TCC cannot race two helper
        // processes. Apple assets are required; failures remain visible through readiness.
        for (const language of new Set([source, target])) {
          const speech = await prepareAppleSpeechAsset(config.appleStt, language, [source, target, ...(listen?.getStatus().listening ? Object.values(listen.getLangs()) : [])])
          if (speech !== 'installed') return speech
        }
      }
      return readiness
    }
  })
  setLocalTranslationReadiness(localTranslationReadiness)
  registerLocalTranslationReadinessIpc(ipcMain, localTranslationReadiness)
  let speechPreparation = Promise.resolve()
  let speechPairKey = ''
  languagePreferences.subscribe((next) => {
    if (process.env.JIDO_E2E !== '1' && next.hydration === 'ready' && !next.pending) {
      const languages = [next.preferences.selfLanguage, next.preferences.otherLanguage]
        .filter((language): language is NonNullable<typeof language> => language !== null)
        .map(toWireV1)
      const key = languages.join(':')
      if (key !== speechPairKey) {
        speechPairKey = key
        // Serialize setup, skip superseded selections, and never wait in startup/Start.
        speechPreparation = speechPreparation.then(async () => {
          if (key === speechPairKey) {
            const activeLanguages = listen?.getStatus().listening ? Object.values(listen.getLangs()) : []
            await prepareSpeechLanguages(config.appleStt, languages, activeLanguages)
            if (listen?.getStatus().listening && !listen.getStatus().sttReady) void listen.retrySttManually()
          }
        })
      }
    }
    sendToWindow(cockpit, IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, next)
  })
  void languagePreferences.hydrate()
}

/** Every product IPC handler. Channel constants live only in `src/shared/ipc.ts`. */
export function registerIpcHandlers(handlers: UiIpcHandlerPorts): void {
  readMeetingIdleState = handlers.getMeetingIdleState
  ipcMain.handle(IPC.R2M.MEETING_IDLE_GET, () => handlers.getMeetingIdleState())
  ipcMain.handle(IPC.R2M.MEETING_IDLE_RESPOND, (_event, value: unknown) => handlers.respondToIdleWarning(value))
  ipcMain.handle(IPC.R2M.MEETING_ACTIVITY_GET, () => meetingActivityState())
  ipcMain.handle(IPC.R2M.MEETING_ACTIVITY_STOP, async () => { await handlers.stopListening() })
  const {
    startListening,
    setRecording,
    stopListening,
    checkBoostEntry,
    setMeetingProcessingMode,
    resetThread,
    speakLive,
    runAudioSetup,
    runSetupDiagnostics,
    observeCall
  } = handlers
  const minutesConfirmDeps = (): MinutesConfirmDeps => {
    const settings = loadSettings({ deferOpenAiCredential: true })
    const sessionDir = (stamp: string): string => join(app.getPath('userData'), 'sessions', stamp)
    return {
      sessionDir,
      readSession: stamp => readMinutesSession(sessionDir(stamp)),
      run: createCalendarHelperRunner(),
      sync: defaultMinutesSync,
      settings: { ...settings, uiLanguage: currentUiLanguage() },
      calendarEventOf,
      setCalendarEvent,
      candidateEventIdOf,
      linkedEventOf,
      linkedNoneOf,
      confirmedAtOf,
      setLinkedEvent,
      setConfirmedAt,
      rename: (stamp, title) => renameHistoryItem('session', stamp, title),
      historyDisplayTitle,
      openerPort: config.noteOpener.port
    }
  }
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
      heldSen: 1250,
      computedAt: '2026-08-20T12:34:56Z',
      estimatedSecondsByMode: { listen: 6000, consecutive: 3000, simul: 2000 },
      warnLevelByMode: { listen: 90, consecutive: 10, simul: 5 },
      warnLevel: 20,
      catalogSnapshotId: 'catalog_e2e_read_only',
      legalDocuments: [
        'commercial_transactions', 'terms', 'privacy', 'refund_policy'
      ].map((kind) => ({ kind, version: '2026-08-20', sha256: 'a'.repeat(64) }))
    }
  })
  meetingShortcut = new MeetingShortcutToggle(
    () => listen.getStatus().listening || meetingRuntime.hasPendingCleanup(), startListening, stopListening
  )
  // S75: 会議の始まりに「会議が始まっていませんか? 議事録を取りますか?」。予定の開始時(連携 ON)と、通話の始まり(S75-3)の 2 つの合図。
  // 押したら会議(議事録)を始める。通知は 1 枠で、新しい問いは前の問いを置き換える(S75-5)
  meetingStartPrompt?.stop()
  meetingCallPrompt?.stop()
  const meetingInProgress = (): boolean => listen.getStatus().listening || meetingRuntime.hasPendingCleanup()
  const askInSlot = createMinutesQuestionSlot(({ title, body }) => {
    if (!Notification.isSupported()) return null
    const language = currentUiLanguage()
    return new Notification({
      title,
      body,
      actions: [{ type: 'button', text: uiText(language, '議事録を取る', 'Take minutes') }],
      closeButtonText: uiText(language, '今はしない', 'Not now')
    })
  })
  const askToTakeMinutes = (text: { title: string; body: string }, accept: () => void): void => askInSlot(text, () => {
    if (cockpit && !cockpit.isDestroyed()) { cockpit.show(); cockpit.focus() }
    accept()
  })
  meetingStartPrompt = new MeetingStartPrompt({
    enabled: () => loadSettings({ deferOpenAiCredential: true }).calendarSync,
    listening: meetingInProgress,
    listEvents: window => listMyMeetingEvents(createCalendarHelperRunner(), window, loadSettings({ deferOpenAiCredential: true })),
    now: () => Date.now(),
    startMinutes: () => startListening(),
    ask: (event, accept) => askToTakeMinutes(calendarPromptText(currentUiLanguage(), event.title), accept)
  })
  meetingStartPrompt.start()
  meetingCallPrompt = new MeetingCallPrompt({
    enabled: () => loadSettings({ deferOpenAiCredential: true }).meetingCallPrompt,
    listening: meetingInProgress,
    observe: observeCall,
    currentEvent: async () => {
      const now = Date.now()
      // overlapping は時間帯に重なる予定を返すので、進行中の予定も入る。読む前提は関門(S78-2)が判定する
      const events = await listMyMeetingEvents(createCalendarHelperRunner(), { startMs: now, endMs: now + MEETING_PROMPT_LEAD_MS }, loadSettings({ deferOpenAiCredential: true }))
      return currentMeetingEvent(events, now)?.title ?? null
    },
    now: () => Date.now(),
    startMinutes: () => startListening(),
    ask: (call, accept) => askToTakeMinutes(callPromptText(currentUiLanguage(), call), accept)
  })
  meetingCallPrompt.start()
  // AP-94: 停止のcleanupが保留中(hasPendingCleanup)の「再開/開始」は meeting-cleanup-pending で
  // 拒否されるだけだった。ショートカット(MeetingShortcutToggle)と同じく停止の再試行へ振る。
  ipcMain.handle(IPC.R2M.LISTEN_START, () =>
    meetingRuntime.hasPendingCleanup() ? stopListening() : startListening())
  // S47: 録音(音声の永続保存)のセッション単位オプトイン。既定オフ=文字起こし・議事録のみ
  ipcMain.handle(IPC.R2M.RECORDING_SET, (_event, value: unknown) => setRecording(value))
  ipcMain.handle(IPC.R2M.LISTEN_STOP, () => stopListening())
  ipcMain.handle(IPC.R2M.BOOST_ENTRY_CHECK, () => checkBoostEntry())
  ipcMain.handle(
    IPC.R2M.MEETING_PROCESSING_MODE_SET,
    (_event, value: unknown) => setMeetingProcessingMode(value)
  )
  ipcMain.handle(IPC.R2M.THREAD_RESET, () => resetThread())
  // S31-1: 通訳ボタン(GUI)。ホットキーと同じ状態機械を叩く=経路を二重に持たない
  ipcMain.handle(IPC.R2M.SPEAK_PTT, (_e, action: unknown) => {
    if (action === 'tap') speak.onHotkeyTap()
    else if (action === 'hold-start') speak.onPointerHoldStart()
    else if (action === 'hold-end') speak.onPointerHoldEnd()
    else throw new Error('ipc_payload_invalid')
  })
  // S73-8 / S76-3: 保存した詳細議事録をノートの予定にも書く。本文は直近の保存を 1 件だけ覚える(連携 ON 直後の再書き込み用)
  let exportedMinutes: { stamp: string; minutes: string } | null = null
  /** S73-8: 詳細議事録(校正後の保存版を含む)をこのノートの予定へ書く。minutes を渡すと連携 ON 直後の再書き込み用に覚える */
  const syncOpenNote = async (stamp: string, minutesToKeep?: string): Promise<Pick<MinutesExportResult, 'calendar' | 'calendarError'>> => {
    if (minutesToKeep?.trim()) exportedMinutes = { stamp, minutes: minutesToKeep }
    try {
      const minutes = exportedMinutes?.stamp === stamp ? exportedMinutes.minutes : null
      const calendar = await syncNoteToCalendarNow(stamp, minutes, minutesConfirmDeps())
      if (calendar === 'written') sendToWindow(cockpit, IPC.M2R.HISTORY_CHANGED, { stamp })
      return { calendar }
    } catch (error) {
      console.warn(`[calendar] detailed minutes sync failed: ${(error as Error).message}`)
      return { calendar: 'failed', calendarError: (error as Error).message }
    }
  }
  // S73-8 / S76-3: payload の stamp(履歴の会議から保存したとき)を優先し、無ければ開いている会議
  ipcMain.handle(IPC.R2M.CALENDAR_SYNC_NOTE, async (_event, requested: unknown) => {
    const stamp = typeof requested === 'string' && /^meeting-\d{8}-\d{6}$/u.test(requested) ? requested : listen.currentSessionStamp()
    return stamp ? syncOpenNote(stamp) : { calendar: 'no_note' }
  })
  // S76: 詳細議事録 v2(生成先の選択 → 生成 → 校正ポップアップ → 保存)。MINUTES-REBUILD §2
  const minutesDrafts = new MinutesDraftService({
    userDataDir: app.getPath('userData'),
    currentStamp: () => listen.currentSessionStamp(),
    liveSegments: (stamp) => listen.finalSegmentsFor(stamp),
    readCalendar: (stamp) => readNoteCalendarContext(stamp, minutesConfirmDeps()),
    resolveLlm: (backend) => resolveExplicitLlm(backend, 'minutes'),
    cloudAvailability: () => cloudMinutesAvailability(),
    historyTitle: (stamp) => historyDisplayTitle(stamp, currentUiLanguage()),
    glossary: () => {
      try { return loadProfile(app.getPath('userData')).glossary.map((entry) => entry.term) } catch { return [] }
    },
    resolveFolder: () => listen.minutesFolder(),
    saveToFolder: (dir, titleBase, body) => saveMinutesToFolder(dir, titleBase, body),
    syncCalendar: (stamp, minutes) => syncOpenNote(stamp, minutes),
    learnFromMinutes: (body, langs) => listen.learnFromMinutes(body, langs),
    notifyHistoryChanged: (stamp) => sendToWindow(cockpit, IPC.M2R.HISTORY_CHANGED, { stamp }),
    progress: (progress) => sendToWindow(cockpit, IPC.M2R.MINUTES_DRAFT_PROGRESS, progress)
  })
  ipcMain.handle(IPC.R2M.MINUTES_DRAFT_OPTIONS, (_event, stamp: unknown) => minutesDrafts.options(stamp))
  ipcMain.handle(IPC.R2M.MINUTES_DRAFT_START, (_event, request: unknown) => {
    const row = (request && typeof request === 'object' ? request : {}) as { stamp?: unknown; backend?: unknown }
    return minutesDrafts.start(row)
  })
  ipcMain.handle(IPC.R2M.MINUTES_DRAFT_CANCEL, () => minutesDrafts.cancel())
  ipcMain.handle(IPC.R2M.MINUTES_DRAFT_SAVE, (_event, request: unknown) => {
    const row = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>
    const names = row.names && typeof row.names === 'object'
      ? Object.fromEntries(Object.entries(row.names as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
      : undefined
    if (typeof row.stamp !== 'string' || typeof row.markdown !== 'string') return { ok: false, error: 'ipc_payload_invalid' }
    return minutesDrafts.save({ stamp: row.stamp, markdown: row.markdown, ...(names ? { names } : {}) })
  })
  ipcMain.handle(IPC.R2M.TRANSCRIPT_EXPORT, () => listen.exportTranscript())
  // S49: 議事録パネルの「全体を更新」/粒度変更。生成のみでファイルは書かない
  ipcMain.handle(IPC.R2M.MINUTES_REFRESH, (_event, detail: unknown) =>
    listen.refreshLiveMinutesNow(detail)
  )
  ipcMain.handle(IPC.R2M.MINUTES_CHOOSE_FOLDER, async () => {
    if (!cockpit) return null
    const language = currentUiLanguage()
    const res = await dialog.showOpenDialog(cockpit, {
      title: uiText(language, '議事録の保存先フォルダを選択', 'Choose a folder for minutes'),
      buttonLabel: uiText(language, 'このフォルダにする', 'Choose this folder'),
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.R2M.MINUTES_RECORD_GET, (_event, stamp: unknown) =>
    getMinutesRecord(String(stamp), minutesConfirmDeps()))
  ipcMain.handle(IPC.R2M.CALENDAR_CANDIDATES, (_event, stamp: unknown) =>
    listMinutesCalendarCandidates(String(stamp), minutesConfirmDeps()))
  const calendarBackfillDeps = (): CalendarBackfillDeps => ({
    ...minutesConfirmDeps(),
    listStamps: sessionStamps,
    isDeleted: noteIsDeleted,
    // 停止後も同じノートは開いたまま(S72-1)。除外するのは録音中だけ
    activeStamp: () => listen.getStatus().listening ? listen.currentSessionStamp() : null,
    nowMs: () => Date.now()
  })
  ipcMain.handle(IPC.R2M.CALENDAR_BACKFILL_CANDIDATES, async () => {
    try {
      return await listCalendarBackfill(calendarBackfillDeps())
    } catch (error) {
      console.warn(`[calendar] backfill candidates failed: ${(error as Error).message}`)
      return []
    }
  })
  ipcMain.handle(IPC.R2M.CALENDAR_BACKFILL, (_event, stamps: unknown) =>
    runCalendarBackfill(stamps, calendarBackfillDeps()))
  // S73-6(v3): 既定 ON。許可が未決なら起動時に一度だけ求め、許可された直後に、連携前に止めた直近 24 時間の会議を
  // 停止時と同じ暫定版で残す(既定 ON なら停止時に書かれていたもの)。それより前の会議は設定の一覧で選ぶ(S73-7)
  void (async () => {
    try {
      if (!loadSettings({ deferOpenAiCredential: true }).calendarSync) return
      const run = createCalendarHelperRunner()
      if ((await run('status')).authorization !== 'notDetermined') return
      const access = await requestCalendarAccess(run)
      if (!access.granted) return
      await requestContactsAccess(run)
      const deps = calendarBackfillDeps()
      const recent = (await listCalendarBackfill(deps)).filter(candidate => candidate.startMs >= Date.now() - 24 * 3_600_000)
      if (recent.length > 0) await runCalendarBackfill(recent.map(candidate => candidate.stamp), deps)
    } catch (error) {
      console.warn(`[calendar] first-run access failed: ${(error as Error).message}`)
    }
  })()
  ipcMain.handle(IPC.R2M.MINUTES_CONFIRM, (_event, request: import('@shared/minutesRecord').MinutesConfirmRequest) =>
    confirmMinutes(request, minutesConfirmDeps()))
  // S20/S26-6: 会議履歴(閲覧+フォルダ整理・リネーム・ゴミ箱移動。音声経路には触れない)
  ipcMain.handle(IPC.R2M.HISTORY_LIST, () => listHistory(listen.currentSessionStamp(), currentUiLanguage()))
  ipcMain.handle(IPC.R2M.HISTORY_GET, (_e, stamp: string) => getHistorySession(String(stamp), currentUiLanguage()))
  ipcMain.handle(IPC.R2M.HISTORY_CREATE_FOLDER, (_e, name: string) => createFolder(String(name)))
  ipcMain.handle(
    IPC.R2M.HISTORY_RENAME,
    (_e, p: { kind: 'session' | 'folder'; id: string; name: string }) =>
      renameHistoryItem(p.kind === 'folder' ? 'folder' : 'session', String(p.id), String(p.name))
  )
  ipcMain.handle(
    IPC.R2M.HISTORY_CONTEXT_MENU,
    (_e, target: import('@shared/history').HistoryContextTarget) =>
      showHistoryContextMenu(cockpit, target, listen.currentSessionStamp())
  )
  ipcMain.handle(IPC.R2M.HISTORY_BATCH, (_event, command: unknown) =>
    runHistoryBatch(command, listen.currentSessionStamp())
  )
  ipcMain.handle(
    IPC.R2M.HEADER_MENU,
    (_e, state: {
      hasTranscript: boolean
      exporting: boolean
      listening: boolean
      recording: boolean
      live: boolean
      liveAvailable: boolean
      liveRequiresBoost: boolean
      uiLanguage?: UiLanguage
    }) => showHeaderMenu(cockpit, state)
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
        uiLanguage?: UiLanguage
      }
    ) => showPaneMenu(cockpit, p)
  )
  // 旧AUDIO_FLOW_REPORT(rendererの再生投入カウンタ報告)はS33-4bで撤去:
  // 再生カウンタはmain内のSpeakPlayback.counters()で完結する(S14-1 v3)
  ipcMain.handle(IPC.R2M.SPEAK_COMMIT, (_e, text: unknown) => {
    if (typeof text !== 'string' || text.length > 20_000) throw new Error('ipc_payload_invalid')
    return speak.commitText(text)
  })
  ipcMain.handle(IPC.R2M.SPEAK_LIVE, (_e, on: unknown) => speakLive(on))
  // 旧SPEAK_PLAYBACK_DONE(rendererの再生完了通知)はS33-4bで撤去:
  // speaking→idleはmainがネイティブ再生の排水完了を直接検知して駆動する(R10)
  // S7-15: renderer初期化時の状態pull(push購読確立前のannounce取り逃がし対策)
  ipcMain.handle(IPC.R2M.PRICING_MODEL_PREVIEW, () => pricingModelPreview())
  ipcMain.handle(IPC.R2M.STATUS_GET, () => listen.getStatus())
  ipcMain.handle(IPC.R2M.TRANSCRIPT_GET, () => listen.getTranscriptSegments())
  ipcMain.handle(IPC.R2M.CAPTION_TOGGLE, () => runQuickCaption(currentScreenShareProtection))
  ipcMain.handle(IPC.R2M.CAPTION_SHOW, () => showCaptionWindow(currentScreenShareProtection))
  ipcMain.handle(IPC.R2M.CAPTION_CLOSE, () => hideCaptionWindow())
  ipcMain.handle(IPC.R2M.CAPTION_OPEN_MAIN, () => restoreMainWindow?.())
  // T124/R19: STATUSと同じpull不変条件を、再読込で失われる表示状態全体へ適用する。
  ipcMain.handle(IPC.R2M.SPEAK_STATE_GET, () => speak.getState())
  ipcMain.handle(IPC.R2M.LIVE_MINUTES_GET, () => listen.getLiveMinutes())
  // S66-2: failed→queued is decided in listen; renderer only dispatches the typed request.
  ipcMain.handle(IPC.R2M.TRANSLATION_RETRY, (_event, request: unknown) => listen.retryTranslation(request))
  ipcMain.handle(IPC.R2M.SPEAK_ASSIST_SHOW, () => showSpeakingAssist())
  ipcMain.handle(IPC.R2M.SPEAK_ASSIST_CLOSE, () => withUsableWindow(speakingAssistWindow, window => window.close()))
  ipcMain.handle(IPC.R2M.SPEAK_CANCEL, () => { if (speak.phaseNow() !== 'live') speak.cancel() })
  ipcMain.handle(IPC.R2M.SHORTCUTS_GET, () => {
    if (!shortcuts) throw new Error('shortcuts_unavailable')
    return shortcuts.snapshot()
  })
  const shortcutEditor = (sender: Electron.WebContents): ShortcutController => {
    let allowed = false
    withUsableWindow(cockpit, window => { allowed = sender === window.webContents })
    if (!shortcuts || !allowed) throw new Error('shortcut_editor_forbidden')
    return shortcuts
  }
  ipcMain.handle(IPC.R2M.SHORTCUTS_SET, (event, value: unknown) => {
    const owner = shortcutEditor(event.sender)
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).sort().join(',') !== 'action,binding') throw new Error('ipc_payload_invalid')
    const command = value as { action: unknown; binding: unknown }
    return owner.update(command.action, command.binding)
  })
  ipcMain.handle(IPC.R2M.SHORTCUT_CAPTURE_BEGIN, async event => {
    const owner = shortcutEditor(event.sender)
    const token = owner.beginCapture(event.sender.id)
    await owner.monitorModifiers()
    return { token }
  })
  ipcMain.handle(IPC.R2M.SHORTCUT_CAPTURE_END, (event, token: unknown) => {
    if (typeof token !== 'string' || token.length > 100) throw new Error('ipc_payload_invalid')
    shortcutEditor(event.sender).endCapture(event.sender.id, token)
  })
  ipcMain.handle(IPC.R2M.SHORTCUT_LOGIN_SET, (event, enabled: unknown): ShortcutUpdateResult => {
    const owner = shortcutEditor(event.sender)
    if (typeof enabled !== 'boolean') return { ok: false, reason: 'invalid', snapshot: owner.snapshot() }
    if (!app.isPackaged) return { ok: false, reason: 'unavailable', snapshot: owner.snapshot() }
    try {
      app.setLoginItemSettings({ openAtLogin: enabled })
      const snapshot = owner.snapshot()
      sendToWindow(cockpit, IPC.M2R.SHORTCUTS_CHANGED, snapshot)
      return snapshot.launchAtLogin === enabled ? { ok: true, snapshot } : { ok: false, reason: 'save-failed', snapshot }
    } catch { return { ok: false, reason: 'save-failed', snapshot: owner.snapshot() } }
  })
  // 設定(GUIで完結)。GETはキー実値を含まないSafeSettings、SETは差分パッチを受ける。
  // 旧実装は全設定(APIキー平文含む)をrendererと往復させており不変条件違反だった
  ipcMain.handle(IPC.R2M.HOTKEYS_INSPECT, async () => {
    const settings = loadSettings({ deferOpenAiCredential: true })
    const result = await changeHotkeyPreferences(settings.pttKey, false, true)
    result.pendingApps = false
    result.blocked = []
    return result
  })
  ipcMain.handle(IPC.R2M.SETTINGS_GET, () => hotkeySettingsView(loadSettings({
    deferOpenAiCredential: true
  })))
  ipcMain.handle(IPC.R2M.UI_LANGUAGE_GET, () => loadSettings({
    deferOpenAiCredential: true
  }).uiLanguage)
  // SETTINGS_SET effects include an asynchronous credential worker. Serialize the
  // complete read→merge→persist transaction so a later patch cannot be overwritten
  // by an earlier request resuming from a stale settings snapshot.
  let settingsMutationChain: Promise<unknown> = Promise.resolve()
  ipcMain.handle(IPC.R2M.SETTINGS_SET, async (_e, value: unknown) => {
    const patch = parseSettingsPatch(value)
    if (!patch) throw new Error('ipc_payload_invalid')
    const applySettingsMutation = async () => {
      if (patch.openaiApiKey !== undefined) {
        const replaceCredential = commercialEdition?.replaceDirectProviderCredential
        if (!replaceCredential) throw new Error('direct_provider_credential_unavailable')
        await replaceCredential(patch.openaiApiKey)
      }
      // Read the settings snapshot only after the asynchronous worker completes.
      // Synchronous saves from other owners (for example the minutes-folder picker)
      // that happen while Keychain is pending therefore cannot be overwritten.
      const prev = loadSettings({ deferOpenAiCredential: true })
      const next = mergeSettingsPatch(prev, patch)
      // safeStorage never runs on main. The worker above owns explicit key writes; an
      // unrelated preference save neither changes the cache nor touches the encrypted blob.
      saveSettings(next, { updateOpenAiCredentialCache: false })
      currentShowMeetingIndicator = next.showMeetingIndicator
      // 副作用は変更キーに応じて選択する。言語変更のたびにLLM再検出やfn-listenerの
      // kill→respawnを走らせない(レイテンシ最優先+PTT監視の瞬断防止)
      if (patch.openaiApiKey !== undefined) {
        // S32-2: キーの有無はクラウド活性の構成要素。再probeの結果は入場証拠の事実として
        // Boost 調停へ届き、provider の切替は調停が導く(設定保存は provider を直接動かさない=S61)
        getCloudHealth().refresh()
        await listen.refreshProviders() // LLM再検出(OpenAI/ローカル)
      }
      // Legacy restore remains explicit; new bindings never claim other applications' preferences.
      if (patch.hotkeySetup === 'restored') {
        hotkeyClaimResult = await changeHotkeyPreferences(next.pttKey, true)
        sendToWindow(cockpit, IPC.M2R.HOTKEYS_CHANGED, hotkeyClaimResult)
      }
      if (patch.meetingBrief !== undefined) listen.setBrief(next.meetingBrief)
      // S22: 画面共有保護の変更は稼働中ウィンドウへ即時反映
      if (patch.screenShareProtection !== undefined) {
        currentScreenShareProtection = next.screenShareProtection
        withUsableWindow(activityWindow, window => window.setContentProtection(next.screenShareProtection))
        withUsableWindow(speakingAssistWindow, window => window.setContentProtection(next.screenShareProtection))
        withUsableWindow(cockpit, (window) => {
          window.setContentProtection(next.screenShareProtection)
        })
        withUsableWindow(captionWindow, (window) => {
          window.setContentProtection(next.screenShareProtection)
        })
      }
      if (patch.uiLanguage !== undefined) {
        const resolvedLanguage = resolveUiLanguage(next.uiLanguage, app.getLocale())
        withUsableWindow(activityWindow, window => sendToWindow(window, IPC.M2R.UI_LANGUAGE_CHANGED, next.uiLanguage))
        sendToWindow(cockpit, IPC.M2R.UI_LANGUAGE_CHANGED, next.uiLanguage)
        sendToWindow(captionWindow, IPC.M2R.UI_LANGUAGE_CHANGED, next.uiLanguage)
        withUsableWindow(captionWindow, (window) => {
          window.setTitle(uiText(resolvedLanguage, '字幕 — 自動通訳くん', 'Captions — 自動通訳くん'))
        })
      }
      return hotkeySettingsView(next)
    }
    const result = settingsMutationChain.then(applySettingsMutation, applySettingsMutation)
    settingsMutationChain = result.then(() => undefined, () => undefined)
    return result
  })
  ipcMain.handle(IPC.R2M.OPEN_PRIVACY_SETTINGS, (_e, pane?: unknown) =>
    openExternalUrl(pane === 'calendars'
      ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
      : 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent')
  )
  // S73: 許可要求は設定 ON の操作に紐づく(停止時に初めてダイアログを出さない)
  ipcMain.handle(IPC.R2M.CALENDAR_REQUEST_ACCESS, async () => {
    try {
      const run = createCalendarHelperRunner()
      const access = await requestCalendarAccess(run)
      // S74-8: 同じ操作で連絡先も求める(出席者の表示名をメールから引く)。拒否でも連携は ON のまま
      if (access.granted) await requestContactsAccess(run)
      return access
    } catch (error) {
      console.warn(`[calendar] access request failed: ${(error as Error).message}`)
      return { granted: false, authorization: 'unknown' }
    }
  })
  ipcMain.handle(IPC.R2M.CALENDAR_LIST, async () => {
    try {
      return await listCalendars(createCalendarHelperRunner())
    } catch {
      return []
    }
  })
  // S78-4: 「自分のカレンダー」欄と確認シートの材料。許可が無ければ選択肢は空(ダイアログは出さない)
  ipcMain.handle(IPC.R2M.CALENDAR_MY_CALENDARS, async () => {
    const settings = loadSettings({ deferOpenAiCredential: true })
    try {
      const run = createCalendarHelperRunner()
      const authorization = String((await run('status')).authorization ?? 'unknown')
      const calendars = authorization === 'fullAccess' ? await listEventCalendars(run) : []
      return myCalendarsView(authorization, settings.myCalendarIds, calendars, settings.appCalendarId)
    } catch (error) {
      console.warn(`[calendar] my calendars failed: ${(error as Error).message}`)
      // helper の失敗は「許可が無い」とは別の状態として返す(画面が権限設定へ誘導しないように)
      return myCalendarsView('error', settings.myCalendarIds, [], settings.appCalendarId)
    }
  })
  ipcMain.handle(IPC.R2M.SETUP_RUN, runAudioSetup)
  // S6-7(S33-4b): 自己診断はmainがネイティブ再生+ネイティブ取込のループバックで行う
  ipcMain.handle(IPC.R2M.SETUP_DIAG, () => runSetupDiagnostics())
}

/** S55: show the first usable window, then hydrate credentials/recovery behind it. */
export function bootWindows(settings: UserSettings): void {
  currentScreenShareProtection = settings.screenShareProtection
  currentShowMeetingIndicator = settings.showMeetingIndicator
  let initialMainWindowShown = false
  restoreMainWindow = () => {
    if (withUsableWindow(cockpit, (window) => {
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
    })) return
    createCockpit(currentScreenShareProtection, () => {
      if (initialMainWindowShown) return
      initialMainWindowShown = true
      void commercialEdition?.hydrateCredential().then(async () => {
        if (providerBootstrap.usePersonalCloudMonitor) {
          getCloudHealth().refresh()
        }
        // 起動時の実効モードは常に端末内(S61)。キーの有無は入場証拠として調停へ届く。
        await refreshBoostEntry()
        await recoverPurchaseSingleFlight()
      }).catch(() => listen.announceMessage("クラウドの利用可否を確認できませんでした。再確認してください。"))
    })
  }
  setupHotkeys(settings)
  bootActivityWindow()
  if (!process.argv.includes('--jido-background') && !app.getLoginItemSettings().wasOpenedAtLogin) restoreMainWindow()
}


/** Dock activation / window focus: restore the main window and retry purchase recovery. */
export function bindAppActivation(): void {
  app.on('activate', () => {
    restoreMainWindow?.()
    void recoverPurchaseSingleFlight()
  })
  app.on('browser-window-focus', () => {
    void recoverPurchaseSingleFlight()
  })
}

/**
 * S31-4: 日時タイトルのまま溜まっている過去会議へ一度きりの自動命名を走らせる。
 * 起動直後の重い処理を避けるため少し遅らせ、E2Eでは実行しない
 */
export function scheduleTitleMigration(settings: UserSettings): void {
  if (process.env.JIDO_E2E !== '1') {
    setTimeout(() => {
      void migrateMeetingTitles(() => cockpit, settings.meetingBrief).catch((err: unknown) => {
        console.warn(`[history] 過去会議の自動命名に失敗: ${(err as Error).message}`)
      })
    }, 5_000)
  }
}
