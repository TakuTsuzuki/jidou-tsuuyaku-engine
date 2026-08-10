import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '@shared/ipc'
import type {
  AppStatus,
  InkdownStatus,
  ListenOptions,
  LocalModelsStatus,
  SafeSettings,
  SettingsPatch,
  SetupSummary
} from '@shared/types'

/** rendererへ公開するAPI。チャンネルはIPC定数のみ許可 */
const api = {
  sendMicAudio: (frame: ArrayBuffer) => ipcRenderer.send(IPC.R2M.AUDIO_MIC_FRAME, frame),
  /** S9-6拡張: BH16最終ミックスのデバッグ録音フレーム(JIDO_DEBUG時のみmainが受理) */
  sendDebugBh16Audio: (frame: ArrayBuffer) =>
    ipcRenderer.send(IPC.R2M.AUDIO_DEBUG_BH16_FRAME, frame),
  /** S9-6拡張v3: BH16へ注入したAI音声枝のみの実信号(worklet出力タップ)。JIDO_DEBUG時のみ */
  sendDebugTxAudio: (frame: ArrayBuffer) => ipcRenderer.send(IPC.R2M.AUDIO_DEBUG_TX_FRAME, frame),
  listenStart: (opts?: ListenOptions) => ipcRenderer.invoke(IPC.R2M.LISTEN_START, opts),
  listenStop: () => ipcRenderer.invoke(IPC.R2M.LISTEN_STOP),
  setListenLangs: (opts: ListenOptions) => ipcRenderer.invoke(IPC.R2M.LISTEN_SET_LANGS, opts),
  threadReset: (): Promise<void> => ipcRenderer.invoke(IPC.R2M.THREAD_RESET),
  speakCommit: (textEn: string) => ipcRenderer.invoke(IPC.R2M.SPEAK_COMMIT, textEn),
  speakLive: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.R2M.SPEAK_LIVE, on),
  exportMinutes: () => ipcRenderer.invoke(IPC.R2M.MINUTES_EXPORT),
  chooseMinutesFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.R2M.MINUTES_CHOOSE_FOLDER),
  getInkdownStatus: (): Promise<InkdownStatus> => ipcRenderer.invoke(IPC.R2M.INKDOWN_STATUS),
  speakPlaybackDone: () => ipcRenderer.invoke(IPC.R2M.SPEAK_PLAYBACK_DONE),
  /** S14: worklet投入カウンタの定期報告(累計値+投入ピーク+BH16経路状態) */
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
  getLocalModelsStatus: (): Promise<LocalModelsStatus> =>
    ipcRenderer.invoke(IPC.R2M.LOCAL_MODELS_STATUS),
  fetchLocalModels: (): Promise<LocalModelsStatus> =>
    ipcRenderer.invoke(IPC.R2M.LOCAL_MODELS_FETCH),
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
