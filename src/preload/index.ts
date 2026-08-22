import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import { editionApi } from '@edition/preload'
import type { CommercialPreloadApi, PersonalPreloadApi } from './edition/types'
import type {
  AppStatus,
  ListenOptions,
  LoopbackResult,
  SafeSettings,
  SettingsPatch,
  SetupSummary
} from '@shared/types'
import type { HistoryListData, HistorySessionData } from '@shared/history'
import type {
  LanguageCatalog,
  LanguageCommand,
  LanguageControllerSnapshot,
  LanguageSetupLifecycleCommand,
  LanguageSetupProgressResult,
  LanguageUpdateCheckResult
} from '@shared/languageProfile'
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
  // S33-4a: sendMicAudio/sendDebugVmicAudioは撤去(マイク取込・仮想マイク観測録音とも
  // main所有のネイティブセッションへ移設。マイクPCMはIPC境界を渡らない)
  // S33-4b: sendDebugTxAudio/speakPlaybackDone/reportAudioFlowも撤去(再生とsink選択が
  // main所有のネイティブ再生になり、音声PCM・再生完了・流量カウンタはIPC境界を渡らない)
  listenStart: () => ipcRenderer.invoke(IPC.R2M.LISTEN_START),
  listenStop: () => ipcRenderer.invoke(IPC.R2M.LISTEN_STOP),
  setListenLangs: (opts: ListenOptions) => ipcRenderer.invoke(IPC.R2M.LISTEN_SET_LANGS, opts),
  threadReset: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.THREAD_RESET),
  speakCommit: (textEn: string) => ipcRenderer.invoke(IPC.R2M.SPEAK_COMMIT, textEn),
  /** S31-1: 通訳ボタン(GUI)。ホットキーと同じ状態機械へ入る */
  speakPtt: (action: 'tap' | 'hold-start' | 'hold-end'): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.SPEAK_PTT, action),
  speakLive: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_LIVE, on),
  exportMinutes: () => ipcRenderer.invoke(IPC.R2M.MINUTES_EXPORT),
  /** S31-3: リアルタイム議事録の即時再生成(保存はしない) */
  refreshMinutes: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.MINUTES_REFRESH),
  chooseMinutesFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_CHOOSE_FOLDER),
  /** S26: 会議履歴の一覧・閲覧・整理(フォルダ/リネーム/削除はmainのメタ+Trash経由) */
  historyList: (): Promise<HistoryListData> => ipcRenderer.invoke(IPC.R2M.HISTORY_LIST),
  historyGet: (stamp: string): Promise<HistorySessionData | null> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_GET, stamp),
  historyCreateFolder: (name: string): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_CREATE_FOLDER, name),
  historyRename: (kind: 'session' | 'folder', id: string, name: string): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_RENAME, { kind, id, name }),
  historyContextMenu: (
    target: { kind: 'session'; stamp: string } | { kind: 'folder'; id: string }
  ): Promise<{ action: 'none' | 'rename' | 'changed' }> =>
    ipcRenderer.invoke(IPC.R2M.HISTORY_CONTEXT_MENU, target),
  /** S26-8⑧: ペインのコンテキストメニュー(オブジェクト→ペイン→グローバルの3層) */
  paneMenu: (payload: {
    pane: 'transcript' | 'minutes'
    segment?: { original: string; full: string }
    hasContent: boolean
    canExport: boolean
    exporting: boolean
  }): Promise<{
    action: 'none' | 'copyAll' | 'copyMinutes' | 'export' | 'reset' | 'settings'
  }> => ipcRenderer.invoke(IPC.R2M.PANE_MENU, payload),
  /** S26-7: ヘッダーのオーバーフローメニュー(低頻度操作の収納先) */
  headerMenu: (state: {
    hasTranscript: boolean
    exporting: boolean
  }): Promise<{ action: 'none' | 'reset' | 'export' }> =>
    ipcRenderer.invoke(IPC.R2M.HEADER_MENU, state),
  /** 取得はAPIキー実値を含まないSafeSettings(不変条件: キーはmainのみ) */
  getSettings: (): Promise<SafeSettings> => ipcRenderer.invoke(IPC.R2M.SETTINGS_GET),
  /** 差分のみ送る。APIキーは新しい値を入れた時だけpatchに含める(空文字=削除) */
  saveSettings: (patch: SettingsPatch): Promise<SafeSettings> =>
    ipcRenderer.invoke(IPC.R2M.SETTINGS_SET, patch),
  languageSnapshot: (): Promise<LanguageControllerSnapshot> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_SNAPSHOT_GET),
  languageCatalog: (): Promise<LanguageCatalog> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_CATALOG_GET),
  languageCommand: (command: LanguageCommand): Promise<unknown> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_COMMAND, command),
  languageSetupLifecycle: (
    command: LanguageSetupLifecycleCommand
  ): Promise<LanguageSetupProgressResult> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_SETUP_LIFECYCLE, command),
  languageSetupReset: (expectedRawSha256: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_SETUP_RESET, expectedRawSha256),
  languageUpdateCheck: (): Promise<LanguageUpdateCheckResult> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_UPDATE_CHECK),
  languageCloseReady: (flushed: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_CLOSE_READY, flushed),
  languageQuitReady: (flushed: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC.R2M.LANGUAGE_QUIT_READY, flushed),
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
  openPrivacySettings: () => ipcRenderer.invoke(IPC.R2M.OPEN_PRIVACY_SETTINGS),
  runSetup: (): Promise<SetupSummary> => ipcRenderer.invoke(IPC.R2M.SETUP_RUN),
  /** S6-7(S33-4b): AI音声経路の自己診断(mainのネイティブループバック検証) */
  runAudioSelfTest: (): Promise<LoopbackResult> => ipcRenderer.invoke(IPC.R2M.SETUP_DIAG),
  /** S7-15: 初期状態のpull同期(push購読前のannounce取り逃がし対策) */
  getStatus: (): Promise<AppStatus> => ipcRenderer.invoke(IPC.R2M.STATUS_GET),
  retryWhisperModel: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.STT_MODEL_RETRY),
  billingParityFixture: (command?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(IPC.R2M.BILLING_PARITY_FIXTURE, command),
  ...editionApi,
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const valid = Object.values(IPC.M2R) as string[]
    if (!valid.includes(channel)) throw new Error(`unknown channel: ${channel}`)
    const wrapped = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => {
      ipcRenderer.removeListener(channel, wrapped)
    }
  }
}

contextBridge.exposeInMainWorld('cockpit', api)

/** Build-time union: Personal omits these methods at runtime; edition aliases prevent Personal callers. */
export type CockpitApi = typeof api & CommercialPreloadApi & PersonalPreloadApi
