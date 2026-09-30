import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import { editionApi } from '@edition/preload'
import type { CommercialPreloadApi, PersonalPreloadApi } from './edition/types'
import type {
  AppStatus,
  Lang,
  LiveMinutes,
  LoopbackResult,
  MinutesExportResult,
  SafeSettings,
  SettingsPatch,
  SpeakState,
  SetupSummary,
  TranscriptSegment,
  UiLanguage,
  WritableCalendar
} from '@shared/types'
import type { MinutesBackend, MinutesBackendOption, MinutesDraftResult, MinutesDraftSaveRequest, MinutesDraftSaveResult } from '@shared/minutesV2/types'
import type { MinutesDetail } from '@shared/minutesDetail'
import type { TranslationRetryResult } from '@shared/translationRetry'
import type { ShortcutAction, ShortcutBinding, ShortcutSnapshot, ShortcutUpdateResult } from '@shared/shortcuts'
import type { HistoryBatchCommand, HistoryBatchResult, HistoryContextTarget, HistoryListData, HistorySessionData } from '@shared/history'
import type { CalendarCandidateEvent } from '@shared/history'
import type { MyCalendarsView } from '@shared/myCalendars'
import type { LinkedEvent, MinutesConfirmRequest, MinutesConfirmResult } from '@shared/minutesRecord'
import type {
  LanguagePreferencesCommand,
  LanguagePreferencesCommandResult,
  LanguagePreferencesSnapshotResult
} from '@shared/languagePreferences'
import type {
  LocalTranslationPair,
  LocalTranslationReadinessResult
} from '@shared/localTranslationReadiness'

export const LANGUAGE_PREFERENCES_IPC_TIMEOUT_MS = 10_000

// S74-4: 起動引数の deep link は React の effect 購読より先に届き得る。
// preload で受けて、renderer が購読した時に1度だけ渡す。
const pendingNoteOpen: unknown[][] = []
const noteOpenListeners = new Set<(...args: unknown[]) => void>()
ipcRenderer.on(IPC.M2R.NOTE_OPEN, (_event, ...args: unknown[]) => {
  if (noteOpenListeners.size === 0) pendingNoteOpen.push(args)
  else noteOpenListeners.forEach(listener => listener(...args))
})

function invokeLanguagePreferencesWithTimeout<T>(
  promise: Promise<T>,
  timeoutResult: T
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null
  const deadline = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(timeoutResult), LANGUAGE_PREFERENCES_IPC_TIMEOUT_MS)
  })
  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== null) clearTimeout(timer)
  })
}

/** rendererへ公開するAPI。チャンネルはIPC定数のみ許可 */
const api = {
  pricingModelPreview: (): Promise<import('@shared/billing/pricingModel').PricingModelOverride | null> => ipcRenderer.invoke(IPC.R2M.PRICING_MODEL_PREVIEW),
  getShortcuts: (): Promise<ShortcutSnapshot> => ipcRenderer.invoke(IPC.R2M.SHORTCUTS_GET),
  setShortcut: (action: ShortcutAction, binding: ShortcutBinding): Promise<ShortcutUpdateResult> => ipcRenderer.invoke(IPC.R2M.SHORTCUTS_SET, { action, binding }),
  beginShortcutCapture: (): Promise<{ token: string }> => ipcRenderer.invoke(IPC.R2M.SHORTCUT_CAPTURE_BEGIN),
  endShortcutCapture: (token: string): Promise<void> => ipcRenderer.invoke(IPC.R2M.SHORTCUT_CAPTURE_END, token),
  setLaunchAtLogin: (enabled: boolean): Promise<ShortcutUpdateResult> => ipcRenderer.invoke(IPC.R2M.SHORTCUT_LOGIN_SET, enabled),
  speakAssistShow: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_ASSIST_SHOW),
  speakCancel: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_CANCEL),
  // S33-4a: sendMicAudio/sendDebugVmicAudioは撤去(マイク取込・仮想マイク観測録音とも
  // main所有のネイティブセッションへ移設。マイクPCMはIPC境界を渡らない)
  // S33-4b: sendDebugTxAudio/speakPlaybackDone/reportAudioFlowも撤去(再生とsink選択が
  // main所有のネイティブ再生になり、音声PCM・再生完了・流量カウンタはIPC境界を渡らない)
  listenStart: () => ipcRenderer.invoke(IPC.R2M.LISTEN_START),
  listenStop: () => ipcRenderer.invoke(IPC.R2M.LISTEN_STOP),
  setMeetingProcessingMode: (mode: 'local' | 'cloud'): Promise<AppStatus> =>
    ipcRenderer.invoke(IPC.R2M.MEETING_PROCESSING_MODE_SET, mode),
  checkBoostEntry: (): Promise<AppStatus> =>
    ipcRenderer.invoke(IPC.R2M.BOOST_ENTRY_CHECK),
  getTranscript: (): Promise<TranscriptSegment[]> => ipcRenderer.invoke(IPC.R2M.TRANSCRIPT_GET),
  captionToggle: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_TOGGLE),
  captionShow: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_SHOW),
  captionClose: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_CLOSE),
  captionOpenMain: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_OPEN_MAIN),
  threadReset: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.THREAD_RESET),
  /** S47: 録音(音声の永続保存)のセッション単位オプトイン。既定オフ */
  setRecording: (request: { enabled: boolean; policyVersion?: 'recording-v1'; attestedAt?: string }): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.RECORDING_SET, request),
  speakCommit: (textEn: string) => ipcRenderer.invoke(IPC.R2M.SPEAK_COMMIT, textEn),
  /** S31-1: 通訳ボタン(GUI)。ホットキーと同じ状態機械へ入る */
  speakPtt: (action: 'tap' | 'hold-start' | 'hold-end'): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.SPEAK_PTT, action),
  speakLive: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_LIVE, on),
  /** S5-2: 発言ログだけを書き出す(LLM生成なし) */
  exportTranscript: () => ipcRenderer.invoke(IPC.R2M.TRANSCRIPT_EXPORT),
  /** S49: 指定粒度でリアルタイム議事録を先頭から即時再生成(保存はしない) */
  refreshMinutes: (detail: MinutesDetail): Promise<boolean> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_REFRESH, detail),
  chooseMinutesFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_CHOOSE_FOLDER),
  minutesRecordGet: (stamp: string): Promise<{
    confirmedAt: string | null
    linkedEvent: LinkedEvent | null
    linkedNone: boolean
    calendarEvent: { eventId: string; calendarId: string | null } | null
  }> => ipcRenderer.invoke(IPC.R2M.MINUTES_RECORD_GET, stamp),
  calendarCandidates: (stamp: string): Promise<{
    window: { startMs: number; endMs: number }
    candidates: CalendarCandidateEvent[]
    myCalendarsSet: boolean
    myCalendarsStale: boolean
  }> => ipcRenderer.invoke(IPC.R2M.CALENDAR_CANDIDATES, stamp),
  minutesConfirm: (request: MinutesConfirmRequest): Promise<MinutesConfirmResult> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_CONFIRM, request),
  /** S73: カレンダー連携 ON の操作に紐づけて OS の許可を求める */
  requestCalendarAccess: (): Promise<{ granted: boolean; authorization: string }> =>
    ipcRenderer.invoke(IPC.R2M.CALENDAR_REQUEST_ACCESS),
  listCalendars: (): Promise<WritableCalendar[]> => ipcRenderer.invoke(IPC.R2M.CALENDAR_LIST),
  /** S78-4: 自分のカレンダーの選択肢と状態 */
  myCalendars: (): Promise<MyCalendarsView> => ipcRenderer.invoke(IPC.R2M.CALENDAR_MY_CALENDARS),
  /** S73-7: 連携前の会議を遡ってカレンダーへ残す */
  calendarBackfillCandidates: (): Promise<Array<{ stamp: string; title: string; startMs: number }>> =>
    ipcRenderer.invoke(IPC.R2M.CALENDAR_BACKFILL_CANDIDATES),
  calendarSyncNote: (stamp?: string): Promise<Pick<MinutesExportResult, 'calendar' | 'calendarError'>> =>
    ipcRenderer.invoke(IPC.R2M.CALENDAR_SYNC_NOTE, stamp),
  /** S76: 詳細議事録 v2(生成先の選択 → 生成 → 校正 → 保存) */
  minutesDraftOptions: (stamp?: string): Promise<{ stamp: string | null; options: MinutesBackendOption[] }> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_DRAFT_OPTIONS, stamp),
  minutesDraftStart: (request: { stamp?: string; backend: MinutesBackend }): Promise<MinutesDraftResult> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_DRAFT_START, request),
  minutesDraftCancel: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.MINUTES_DRAFT_CANCEL),
  minutesDraftSave: (request: MinutesDraftSaveRequest): Promise<MinutesDraftSaveResult> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_DRAFT_SAVE, request),
  calendarBackfill: (stamps: string[]): Promise<{ written: number; failed: number; message?: string }> =>
    ipcRenderer.invoke(IPC.R2M.CALENDAR_BACKFILL, stamps),
  /** S26: 会議履歴の一覧・閲覧・整理(フォルダ/リネーム/削除はmainのメタ+Trash経由) */
  historyList: (): Promise<HistoryListData> => ipcRenderer.invoke(IPC.R2M.HISTORY_LIST),
  historyGet: (stamp: string): Promise<HistorySessionData | null> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_GET, stamp),
  historyCreateFolder: (name: string): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_CREATE_FOLDER, name),
  historyRename: (kind: 'session' | 'folder', id: string, name: string): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_RENAME, { kind, id, name }),
  historyContextMenu: (
    target: HistoryContextTarget & { uiLanguage?: UiLanguage }
  ): Promise<{ action: 'none' | 'rename' | 'changed'; batchResult?: HistoryBatchResult }> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_CONTEXT_MENU, target),
  historyBatch: (command: HistoryBatchCommand): Promise<HistoryBatchResult> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_BATCH, command),
  /** S26-8⑧: ペインのコンテキストメニュー(オブジェクト→ペイン→グローバルの3層) */
  paneMenu: (payload: {
    pane: 'transcript' | 'minutes'
    segment?: { original: string; full: string }
    hasContent: boolean
    canExport: boolean
    exporting: boolean
    uiLanguage?: UiLanguage
  }): Promise<{
    action: 'none' | 'copyAll' | 'copyMinutes' | 'export' | 'exportTranscript' | 'reset' | 'settings'
  }> => ipcRenderer.invoke(IPC.R2M.PANE_MENU, payload),
  /** S26-7: ヘッダーのオーバーフローメニュー(低頻度操作の収納先) */
  headerMenu: (state: {
    hasTranscript: boolean
    exporting: boolean
    listening: boolean
    recording: boolean
    live: boolean
    liveAvailable: boolean
    liveRequiresBoost: boolean
    uiLanguage?: UiLanguage
  }): Promise<{ action: 'none' | 'reset' | 'export' | 'toggle-recording' | 'toggle-live' | 'show-caption' }> =>
    ipcRenderer.invoke(IPC.R2M.HEADER_MENU, state),
  /** 取得はAPIキー実値を含まないSafeSettings(不変条件: キーはmainのみ) */
  getSettings: (): Promise<SafeSettings> => ipcRenderer.invoke(IPC.R2M.SETTINGS_GET),
  /** 差分のみ送る。APIキーは新しい値を入れた時だけpatchに含める(空文字=削除) */
  inspectHotkeys: (): Promise<import('@shared/types').HotkeyClaimResult> => ipcRenderer.invoke(IPC.R2M.HOTKEYS_INSPECT),
  saveSettings: (patch: SettingsPatch): Promise<SafeSettings> =>
    ipcRenderer.invoke(IPC.R2M.SETTINGS_SET, patch),
  languagePreferencesSnapshot: (): Promise<LanguagePreferencesSnapshotResult> =>
    invokeLanguagePreferencesWithTimeout(
      ipcRenderer.invoke(IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET),
      { ok: false, reason: 'deadline_exceeded' }
    ),
  languagePreferencesCommand: (
    command: LanguagePreferencesCommand
  ): Promise<LanguagePreferencesCommandResult> =>
    invokeLanguagePreferencesWithTimeout(
      ipcRenderer.invoke(IPC.R2M.LANGUAGE_PREFERENCES_COMMAND, command),
      { ok: false, reason: 'deadline_exceeded' }
    ),
  localTranslationReadiness: (
    pair: LocalTranslationPair
  ): Promise<LocalTranslationReadinessResult> =>
    invokeLanguagePreferencesWithTimeout(
      ipcRenderer.invoke(IPC.R2M.LANGUAGE_LOCAL_READINESS, pair),
      { ok: false, reason: 'deadline_exceeded' }
    ),
  prepareLocalTranslation: (
    pair: LocalTranslationPair
  ): Promise<LocalTranslationReadinessResult> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_LOCAL_PREPARE, pair),
  openPrivacySettings: (pane: 'input-monitoring' | 'calendars' = 'input-monitoring') =>
    ipcRenderer.invoke(IPC.R2M.OPEN_PRIVACY_SETTINGS, pane),
  runSetup: (): Promise<SetupSummary> => ipcRenderer.invoke(IPC.R2M.SETUP_RUN),
  /** S6-7(S33-4b): AI音声経路の自己診断(mainのネイティブループバック検証) */
  runAudioSelfTest: (): Promise<LoopbackResult> => ipcRenderer.invoke(IPC.R2M.SETUP_DIAG),
  /** S7-15: 初期状態のpull同期(push購読前のannounce取り逃がし対策) */
  getStatus: (): Promise<AppStatus> => ipcRenderer.invoke(IPC.R2M.STATUS_GET),
  /** T124/R19: 再読込後の通訳送出状態をpull同期する */
  getSpeakState: (): Promise<SpeakState> => ipcRenderer.invoke(IPC.R2M.SPEAK_STATE_GET),
  /** T124: 再読込後のリアルタイム議事録をpull同期する */
  getLiveMinutes: (): Promise<LiveMinutes | null> =>
    ipcRenderer.invoke(IPC.R2M.LIVE_MINUTES_GET),
  /** S66-2: one-action retry of a failed translation; main decides failed→queued, everything else is a no-op. */
  retryTranslation: (segmentId: string, lang: Lang): Promise<TranslationRetryResult> =>
    ipcRenderer.invoke(IPC.R2M.TRANSLATION_RETRY, { segmentId, lang }),
  billingParityFixture: (command?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(IPC.R2M.BILLING_PARITY_FIXTURE, command),
  ...editionApi,
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const valid = Object.values(IPC.M2R) as string[]
    if (!valid.includes(channel)) throw new Error(`unknown channel: ${channel}`)
    if (channel === IPC.M2R.NOTE_OPEN) {
      noteOpenListeners.add(listener)
      pendingNoteOpen.splice(0).forEach(args => listener(...args))
      return () => { noteOpenListeners.delete(listener) }
    }
    const wrapped = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => {
      ipcRenderer.removeListener(channel, wrapped)
    }
  }
}

/**
 * S60: one self-contained sandbox preload avoids Rollup shared chunks, while
 * the BrowserWindow-owned argument limits the caption renderer to read-only
 * display state and surface commands.
 */
const speakingAssistApi = {
  getUiLanguage: (): Promise<SafeSettings['uiLanguage']> => ipcRenderer.invoke(IPC.R2M.UI_LANGUAGE_GET),
  getStatus: api.getStatus,
  getSpeakState: api.getSpeakState,
  getShortcuts: api.getShortcuts,
  languagePreferencesSnapshot: api.languagePreferencesSnapshot,
  /** S4-7: 同じ言語・未選択で通訳を始められないとき、相手の言語をその場で選ぶ(本体ヘッダーと同じコマンド) */
  languagePreferencesCommand: api.languagePreferencesCommand,
  speakPtt: api.speakPtt,
  speakCancel: api.speakCancel,
  openMain: api.captionOpenMain,
  close: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_ASSIST_CLOSE),
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const allowed: string[] = [IPC.M2R.STATUS, IPC.M2R.SPEAK_STATE, IPC.M2R.UI_LANGUAGE_CHANGED,
      IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT, IPC.M2R.SHORTCUTS_CHANGED]
    if (!allowed.includes(channel)) throw new Error('unknown speaking-assist channel')
    return api.on(channel, listener)
  }
}
export type SpeakingAssistApi = typeof speakingAssistApi

const captionApi = {
  getShortcuts: api.getShortcuts,
  getUiLanguage: (): Promise<SafeSettings['uiLanguage']> => ipcRenderer.invoke(IPC.R2M.UI_LANGUAGE_GET),
  getStatus: (): Promise<AppStatus> => ipcRenderer.invoke(IPC.R2M.STATUS_GET),
  getTranscript: (): Promise<TranscriptSegment[]> => ipcRenderer.invoke(IPC.R2M.TRANSCRIPT_GET),
  languagePreferencesSnapshot: (): Promise<LanguagePreferencesSnapshotResult> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET),
  captionClose: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_CLOSE),
  captionOpenMain: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.CAPTION_OPEN_MAIN),
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const captionChannels = [
      IPC.M2R.TRANSCRIPT,
      IPC.M2R.TRANSCRIPT_REMOVE,
      IPC.M2R.TRANSLATION,
      IPC.M2R.STATUS,
      IPC.M2R.SHORTCUTS_CHANGED,
      IPC.M2R.UI_LANGUAGE_CHANGED,
      IPC.M2R.LANGUAGE_PREFERENCES_SNAPSHOT
    ] as string[]
    if (!captionChannels.includes(channel)) throw new Error(`unknown caption channel: ${channel}`)
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  }
}

const activityApi = {
  getIdleState: (): Promise<import('@shared/meetingIdle').MeetingIdleState> => ipcRenderer.invoke(IPC.R2M.MEETING_IDLE_GET),
  respondToIdleWarning: (id: number, action: 'continue' | 'stop'): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.MEETING_IDLE_RESPOND, { id, action }),
  getActivityState: (): Promise<import('@shared/meetingActivity').MeetingActivityState | null> =>
    ipcRenderer.invoke(IPC.R2M.MEETING_ACTIVITY_GET),
  stopMeeting: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.MEETING_ACTIVITY_STOP),
  getUiLanguage: captionApi.getUiLanguage,
  captionOpenMain: captionApi.captionOpenMain,
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    if (channel !== IPC.M2R.UI_LANGUAGE_CHANGED && channel !== IPC.M2R.MEETING_IDLE_STATE &&
      channel !== IPC.M2R.MEETING_ACTIVITY_STATE) {
      throw new Error('unknown activity channel')
    }
    const wrapped = (_event: Electron.IpcRendererEvent, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => { ipcRenderer.removeListener(channel, wrapped) }
  }
}
export type MeetingActivityApi = typeof activityApi

if (process.argv.includes('--jido-surface=speak-assist')) {
  contextBridge.exposeInMainWorld('speakingAssist', speakingAssistApi)
} else if (process.argv.includes('--jido-surface=activity')) {
  contextBridge.exposeInMainWorld('meetingActivity', activityApi)
} else if (process.argv.includes('--jido-surface=caption')) {
  contextBridge.exposeInMainWorld('captionRail', captionApi)
} else {
  contextBridge.exposeInMainWorld('cockpit', api)
}

/** Build-time union: Personal omits these methods at runtime; edition aliases prevent Personal callers. */
export type CockpitApi = typeof api & CommercialPreloadApi & PersonalPreloadApi
export type CaptionRailApi = typeof captionApi
