import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AppStatus,
  ListenOptions,
  SafeSettings,
  SettingsPatch,
  SetupSummary
} from '@shared/types'
import type { HistoryListData, HistorySessionData } from '@shared/history'

/** rendererへ公開するAPI。チャンネルはIPC定数のみ許可 */
const api = {
  sendMicAudio: (frame: ArrayBuffer) => ipcRenderer.send(IPC.R2M.AUDIO_MIC_FRAME, frame),
  /** S9-6拡張: 仮想マイク最終ミックスのデバッグ録音フレーム(JIDO_DEBUG時のみmainが受理) */
  sendDebugVmicAudio: (frame: ArrayBuffer) =>
    ipcRenderer.send(IPC.R2M.AUDIO_DEBUG_VMIC_FRAME, frame),
  /** S9-6拡張v3: 仮想マイクへ注入したAI音声枝のみの実信号(worklet出力タップ)。JIDO_DEBUG時のみ */
  sendDebugTxAudio: (frame: ArrayBuffer) => ipcRenderer.send(IPC.R2M.AUDIO_DEBUG_TX_FRAME, frame),
  listenStart: (opts?: ListenOptions) => ipcRenderer.invoke(IPC.R2M.LISTEN_START, opts),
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
  speakPlaybackDone: () => ipcRenderer.invoke(IPC.R2M.SPEAK_PLAYBACK_DONE),
  /** S14: worklet投入カウンタの定期報告(累計値+投入ピーク+仮想マイク経路状態) */
  reportAudioFlow: (
    workletPushed: number,
    underruns: number,
    rebuffers: number,
    pushPeak?: number,
    routed?: boolean | null
  ) =>
    ipcRenderer.send(IPC.R2M.AUDIO_FLOW_REPORT, {
      workletPushed,
      underruns,
      rebuffers,
      pushPeak,
      routed
    }),
  /** 取得はAPIキー実値を含まないSafeSettings(不変条件: キーはmainのみ) */
  getSettings: (): Promise<SafeSettings> => ipcRenderer.invoke(IPC.R2M.SETTINGS_GET),
  /** 差分のみ送る。APIキーは新しい値を入れた時だけpatchに含める(空文字=削除) */
  saveSettings: (patch: SettingsPatch): Promise<SafeSettings> =>
    ipcRenderer.invoke(IPC.R2M.SETTINGS_SET, patch),
  openPrivacySettings: () => ipcRenderer.invoke(IPC.R2M.OPEN_PRIVACY_SETTINGS),
  runSetup: (): Promise<SetupSummary> => ipcRenderer.invoke(IPC.R2M.SETUP_RUN),
  /** S7-15: 初期状態のpull同期(push購読前のannounce取り逃がし対策) */
  getStatus: (): Promise<AppStatus> => ipcRenderer.invoke(IPC.R2M.STATUS_GET),
  on: (channel: string, listener: (...args: unknown[]) => void) => {
    const valid = Object.values(IPC.M2R) as string[]
    if (!valid.includes(channel)) throw new Error(`unknown channel: ${channel}`)
    const wrapped = (_e: Electron.IpcRendererEvent, ...args: unknown[]): void => listener(...args)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }
}

contextBridge.exposeInMainWorld('cockpit', api)

export type CockpitApi = typeof api
