import { app, BrowserWindow, dialog, globalShortcut, ipcMain, nativeImage, shell } from 'electron'
import { join } from 'node:path'
import 'dotenv/config'
import { IPC } from '@shared/ipc'
import type { ListenOptions, UserSettings } from '@shared/types'
import { config } from './config'
import { startDebugServer } from './debugServer'
import { startPttListener } from './hotkeys'
import { inkdownStatus } from './inkdown'
import { audioStatus, ensureDrivers, interpreterOff, removeLegacyAggregate } from './audioSetup'
import { startSystemTap, type SystemTapHandle } from './pipeline/capture/systemTap'
import { appRoot } from './paths'
import { ListenPipeline } from './listen'
import { stopWhisperServer } from './pipeline/stt/localWhisper'
import { applyToEnv, loadSettings, saveSettings } from './settings'
import { SpeakController } from './speak'

let cockpit: BrowserWindow | null = null
let listen: ListenPipeline
let speak: SpeakController
let stopFn: (() => void) | null = null
let tap: SystemTapHandle | null = null

function createCockpit(): void {
  cockpit = new BrowserWindow({
    width: 1280,
    height: 420,
    minWidth: 900,
    minHeight: 320,
    title: '自動通訳くん',
    // コクピットは画面端/サブディスプレイ常駐を想定
    alwaysOnTop: false, // 設定でトグル予定
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  cockpit.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })
  cockpit.webContents.on('did-finish-load', () => listen.announce())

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
          (message) => listen.announceMessage(message)
        )
      : null
}

app.whenReady().then(() => {
  // 開発起動時のDockアイコン(パッケージ版はbuild/icon.icnsがバンドルされる)
  if (!app.isPackaged) {
    const icon = nativeImage.createFromPath(join(__dirname, '../../build/icon.png'))
    if (!icon.isEmpty()) app.dock?.setIcon(icon)
  }

  const settings = loadSettings()
  applyToEnv(settings) // GUI設定 > .env

  listen = new ListenPipeline(() => cockpit)
  speak = new SpeakController(
    () => cockpit,
    (): ListenOptions => listen.getLangs(),
    listen.getStore(),
    // S4-2/S7-4: フェーズをListenへ連動(相手ch停止はTTS発話中のみ、meチャンネルの取込判定)
    (phase) => listen.setSpeakPhase(phase),
    // 自分のAI発話も発言ログ・議事録へ記録
    (source, spoken) => listen.addSpeakSegment(source, spoken),
    (message) => listen.announceMessage(message),
    // S6-8: 通訳モード区間の実マイク名(rendererのマイク解決用)
    (label) => listen.setInterpreterMic(label)
  )

  // S9/V1/V2/V5: 実デバイスを切り替えずパイプラインへ直接注入する。
  // startDebugServer内でJIDO_E2E=1を必須にしているため、通常起動ではソケットを作らない。
  void startDebugServer(listen, speak).catch((err) => {
    console.error(`E2E debug server failed: ${(err as Error).message}`)
  })

  // Listen(R15 タップ方式): 既定デバイスは一切変更せず、システム出力をタップして会議音声を取得
  ipcMain.handle(IPC.R2M.LISTEN_START, async (_e, opts?: ListenOptions) => {
    const status = await listen.start(opts)
    // S7-7: アプリのマイクは「システム既定入力と同一の実機」へ自動追従させる
    void audioStatus()
      .then((st) => {
        const d = st.devices.find((x) => x.uid === st.defaultInput)
        listen.setSystemMic(d?.name ?? null)
      })
      .catch(() => {})
    if (status.listening && !tap && process.env.JIDO_E2E !== '1') {
      tap = startSystemTap(
        join(appRoot, 'vendor/bin/audio-tap'),
        (pcm) => listen.pushAudio(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer),
        (msg) => listen.announceMessage(`会議音声タップ: ${msg}`)
      )
    }
    return status
  })
  ipcMain.handle(IPC.R2M.LISTEN_STOP, async () => {
    tap?.stop()
    tap = null
    return listen.stop()
  })
  ipcMain.handle(IPC.R2M.MINUTES_EXPORT, () => listen.exportMinutes())
  ipcMain.handle(IPC.R2M.MINUTES_CHOOSE_FOLDER, async () => {
    if (!cockpit) return null
    const res = await dialog.showOpenDialog(cockpit, {
      title: '議事録の保存先フォルダを選択',
      buttonLabel: 'このフォルダにする',
      properties: ['openDirectory', 'createDirectory']
    })
    return res.canceled ? null : (res.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.R2M.INKDOWN_STATUS, () => inkdownStatus())

  // 自分のマイクフレーム: 通訳モード中はSpeakへ、Listen中(idle)はme書き起こしへ(S7-4)。
  // 各pushは内部でフェーズ判定するため両方へ渡してよい
  ipcMain.on(IPC.R2M.AUDIO_MIC_FRAME, (_e, frame: ArrayBuffer) => {
    speak.pushAudio(frame)
    listen.pushMyAudio(frame)
  })
  ipcMain.handle(IPC.R2M.SPEAK_COMMIT, (_e, text: string) => speak.commitText(text))
  ipcMain.handle(IPC.R2M.SPEAK_CANCEL, () => speak.cancel())
  ipcMain.handle(IPC.R2M.SPEAK_PLAYBACK_DONE, () => speak.onPlaybackDone())

  // 設定(GUIで完結)
  ipcMain.handle(IPC.R2M.SETTINGS_GET, () => loadSettings())
  ipcMain.handle(IPC.R2M.SETTINGS_SET, async (_e, s: UserSettings) => {
    saveSettings(s)
    await listen.refreshProviders() // LLM再検出(OpenAI/ローカル)含む
    setupHotkeys(s)
  })
  ipcMain.handle(IPC.R2M.OPEN_PRIVACY_SETTINGS, () =>
    shell.openExternal(
      'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
    )
  )
  ipcMain.handle(IPC.R2M.SETUP_RUN, () => ensureDrivers(cockpit))

  setupHotkeys(settings)
  createCockpit()

  // 起動時の自動セットアップ(S6-1): 仮想マイクドライバ導入(初回のみ管理者認証)
  if (process.env.JIDO_E2E !== '1') {
    void (async () => {
      try {
        const summary = await ensureDrivers(cockpit)
        if (summary.error) {
          listen.announceMessage(`セットアップ未完了: ${summary.error}`)
        }
        await removeLegacyAggregate() // 旧方式「自動通訳くん Output」が残っていたら掃除
      } catch (err) {
        listen.announceMessage(`自動セットアップに失敗: ${(err as Error).message}`)
      }
    })()
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createCockpit()
  })
})

app.on('will-quit', (e) => {
  globalShortcut.unregisterAll()
  stopFn?.()
  tap?.stop()
  stopWhisperServer()
  // 通訳モード中に終了しても既定入力を実マイクへ必ず復元する(S6-8)
  e.preventDefault()
  void interpreterOff()
    .catch(() => {})
    .finally(() => app.exit(0))
})

app.on('window-all-closed', () => {
  app.quit()
})
