import {
  DEAD_INPUT_RMS,
  DEAD_INPUT_WINDOW_MS,
  myMicCaptureActive,
  SilentInputDetector,
  type SpeakPhase
} from '@shared/micRouting'
import { resolveCaptureDeviceName, type CaptureDeviceInfo } from '@shared/micResolve'
import { rmsInt16 } from '@shared/pcm'
import { MIC_FEED_OUTPUT_RATE } from './micFeed'

/**
 * S33-4a: main所有のマイク取込セッション制御。
 *
 * rendererのApp.tsxが持っていたマイク開閉制御を移設した(取込PCMがIPC境界を渡らない
 * =S33-1の到達基準の取込側)。取込区間の判定は従来どおり純関数
 * `micRouting.myMicCaptureActive`(消費者の付け替えのみ。S7-4のダッキング=
 * translating/speaking中の取込停止の意味論を含む)。
 *
 * 引き継いだ挙動(旧renderer実装との対応):
 * - S7-4: translating/speaking中は取込自体を止める(AI音声へのダッキング要因を除く)
 * - S7-7: 常に具体的な実マイクへ固定し、既定入力の変更は監視周期で検知して張り替える
 *   (rendererのdevicechangeイベント相当はCoreAudioのポーリングで代替)
 * - S7-16: デバイス未解決・取込失敗は監視周期で自動再試行する(通知は一度だけ)
 * - S7-18: デジタル無音が続くデバイスを除外して次の実マイクへ自動切替。
 *   除外はデバイス構成変化・Listen停止でリセット。E2E上書き(V9)には適用しない
 * - S28-1: VPIO指定で起動直後死ならraw取込へ縮退(VoiceAgentと同じ判定)
 * - S7-9相当: 停止指示はin-flightの解決より優先(世代ガード)
 */

export interface MicDeviceSnapshot {
  devices: readonly CaptureDeviceInfo[]
  defaultInput: string
}

export interface MicFeedHandlers {
  onFrame(frame: ArrayBuffer): void
  onError(message: string): void
  onExit(info: { reason: string; uptimeMs: number }): void
}

export interface MicFeedLike {
  start(deviceName: string, voiceProcessing?: boolean): void
  stop(): void
}

export interface MicSessionControllerOptions {
  /** 取込ヘルパーの生成(helperProcesses.createMicFeed('mic', …)を注入する) */
  createFeed(handlers: MicFeedHandlers): MicFeedLike
  /** CoreAudioデバイス一覧(helperProcesses.audioDeviceStatus) */
  deviceStatus(): Promise<MicDeviceSnapshot>
  virtualMicCandidates: readonly string[]
  /** 取込フレーム(48kHz PCM16 mono/50ms)。分配(16k/24k)は呼び出し元が行う */
  onFrame(frame48: ArrayBuffer): void
  /** いま実際に取込中のデバイス名(S25設定画面の表示用)。null=取込停止 */
  onActiveMic?(deviceName: string | null): void
  /** デバイス一覧の観測ごとに通知(systemMicLabel等の表示更新用) */
  onDeviceStatus?(status: MicDeviceSnapshot): void
  onMessage?(message: string): void
  /** V9: E2E上書き(JIDO_E2E_MIC)。S7-18の除外を適用しない */
  e2eMicLabel?: string | null
  /** JIDO_CAPTURE_EC=1: VPIO(音響AEC)。既定false=raw素通し(S7-19) */
  voiceProcessing?: boolean
  watchIntervalMs?: number
  restartDelayMs?: number
  maxRestartsPerMinute?: number
}

export class MicSessionController {
  private listening = false
  private phase: SpeakPhase = 'idle'
  private realMicLabel: string | null = null
  private readonly deadNames = new Set<string>()
  private feed: MicFeedLike | null = null
  private running = false
  private resolving = false
  /** 再起動上限超過。desiredがfalseへ戻る(=区間が終わる)までは再試行しない */
  private suspended = false
  private disposed = false
  private currentDevice: string | null = null
  private lastDeviceNames: string | null = null
  private noDeviceWarned = false
  private generation = 0
  private watchTimer: ReturnType<typeof setInterval> | null = null
  private watchInFlight = false
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private restartCount = 0
  private restartWindowStart = 0
  private vp: boolean
  private readonly silent = new SilentInputDetector(DEAD_INPUT_RMS, DEAD_INPUT_WINDOW_MS)

  constructor(private readonly opts: MicSessionControllerOptions) {
    this.vp = opts.voiceProcessing ?? false
  }

  /** Listen状態の反映(ListenPipelineのlistening遷移から) */
  setListening(listening: boolean): void {
    if (this.listening === listening) return
    this.listening = listening
    // S7-18: Listen停止で死亡判定をリセット(次セッションは既定解決からやり直す)
    if (!listening) this.deadNames.clear()
    this.sync()
  }

  /** Speakフェーズの反映(SpeakControllerのonPhaseから) */
  setPhase(phase: SpeakPhase): void {
    if (this.phase === phase) return
    this.phase = phase
    this.sync()
  }

  /** 通訳モード区間の実マイク名(S4-3。切替前にmainが保存した名前。null=区間終了) */
  setRealMicLabel(label: string | null): void {
    this.realMicLabel = label
  }

  /** 診断用: いま取込中のデバイス名 */
  activeDeviceName(): string | null {
    return this.running ? this.currentDevice : null
  }

  dispose(): void {
    this.disposed = true
    this.sync()
  }

  // ---- 区間の状態機械 ----

  private desired(): boolean {
    return !this.disposed && myMicCaptureActive(this.listening, this.phase)
  }

  private sync(): void {
    if (!this.desired()) {
      this.suspended = false
      this.noDeviceWarned = false
      this.clearRestartTimer()
      this.stopWatch()
      this.stopFeed()
      return
    }
    this.ensureWatch()
    if (!this.running && !this.resolving && !this.restartTimer && !this.suspended) {
      void this.startFeed()
    }
  }

  private async startFeed(): Promise<void> {
    this.resolving = true
    const generation = ++this.generation
    try {
      const snapshot = await this.opts.deviceStatus()
      if (generation !== this.generation || !this.desired()) return
      this.observeDevices(snapshot)
      const name = this.resolve(snapshot)
      if (!name) {
        this.warnNoDevice()
        return // S7-16: 監視周期が再試行する
      }
      this.launch(name)
    } catch (err) {
      this.warnNoDevice(`マイクデバイスの取得に失敗: ${(err as Error).message}`)
    } finally {
      if (generation === this.generation) this.resolving = false
    }
  }

  private launch(deviceName: string): void {
    if (!this.feed) {
      this.feed = this.opts.createFeed({
        onFrame: (frame) => this.handleFrame(frame),
        onError: (message) => this.opts.onMessage?.(`マイク取込: ${message}`),
        onExit: (info) => this.handleExit(info)
      })
    }
    this.currentDevice = deviceName
    this.silent.reset()
    this.noDeviceWarned = false
    this.running = true
    this.feed.start(deviceName, this.vp)
    this.opts.onActiveMic?.(deviceName)
  }

  private stopFeed(): void {
    this.generation++ // in-flightの解決を無効化(S7-9相当)
    this.resolving = false
    if (!this.running) return
    this.running = false
    this.currentDevice = null
    this.feed?.stop()
    this.opts.onActiveMic?.(null)
  }

  /** デバイス再解決つきの張り替え(S7-7の追従・S7-18の切替) */
  private restartWith(deviceName: string): void {
    this.running = false
    this.feed?.stop()
    this.launch(deviceName)
  }

  // ---- フレーム観測(S7-18) ----

  private handleFrame(frame: ArrayBuffer): void {
    if (!this.running) return // 停止直後の遅延フレームは流さない
    this.opts.onFrame(frame)
    if (this.opts.e2eMicLabel) return // V9: ループバックの無音は正当
    const pcm = new Int16Array(frame)
    const frameMs = (pcm.length / MIC_FEED_OUTPUT_RATE) * 1000
    if (
      this.silent.observe(rmsInt16(pcm), frameMs) &&
      this.currentDevice &&
      !this.deadNames.has(this.currentDevice)
    ) {
      const dead = this.currentDevice
      this.deadNames.add(dead)
      this.opts.onMessage?.(
        `マイク「${dead}」がデジタル無音のため除外し、別のマイクへ自動切替します(S7-18)`
      )
      this.running = false
      this.feed?.stop()
      void this.startFeed()
    }
  }

  // ---- 異常終了の再起動(S7-16/S28-1) ----

  private handleExit(info: { reason: string; uptimeMs: number }): void {
    if (!this.running) return
    this.running = false
    if (!this.desired()) return
    // S28-1: VPIOが環境起因で初期化できない場合(起動直後死)はrawへ縮退して継続する
    if (this.vp && info.uptimeMs < 2_000) {
      this.vp = false
      this.opts.onMessage?.('音響AEC(VoiceProcessingIO)を初期化できないためraw取込へ縮退します')
    } else {
      this.opts.onMessage?.(`マイク取込が異常終了しました(${info.reason})`)
    }
    const now = Date.now()
    if (now - this.restartWindowStart > 60_000) {
      this.restartCount = 0
      this.restartWindowStart = now
    }
    if (this.restartCount >= (this.opts.maxRestartsPerMinute ?? 6)) {
      this.suspended = true
      this.opts.onActiveMic?.(null)
      this.opts.onMessage?.(
        `マイク取込の再起動が1分間に${this.opts.maxRestartsPerMinute ?? 6}回を超えたため停止しました`
      )
      return
    }
    this.restartCount += 1
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null
      if (this.desired() && !this.running && !this.resolving) void this.startFeed()
    }, this.opts.restartDelayMs ?? 1_000)
  }

  // ---- デバイス監視(S7-7/S7-16/S7-18のdevicechange相当) ----

  private ensureWatch(): void {
    if (this.watchTimer) return
    this.watchTimer = setInterval(() => {
      void this.watchTick()
    }, this.opts.watchIntervalMs ?? 2_000)
  }

  private stopWatch(): void {
    if (this.watchTimer) clearInterval(this.watchTimer)
    this.watchTimer = null
  }

  private async watchTick(): Promise<void> {
    if (!this.desired() || this.resolving || this.watchInFlight) return
    this.watchInFlight = true
    try {
      const snapshot = await this.opts.deviceStatus()
      if (!this.desired() || this.resolving) return
      this.observeDevices(snapshot)
      const name = this.resolve(snapshot)
      if (!this.running) {
        // S7-16: 未解決・異常終了後の自動再試行(再起動待ち・上限超過中は触らない)
        if (this.restartTimer || this.suspended) return
        if (name) this.launch(name)
        else this.warnNoDevice()
        return
      }
      if (name && this.currentDevice && name !== this.currentDevice) {
        // S7-7(v3): 既定入力の変更・S7-18の除外変化に追従して張り替える
        this.restartWith(name)
      }
    } catch {
      // 一時的な取得失敗は次周期に任せる(取込は続いている)
    } finally {
      this.watchInFlight = false
    }
  }

  private observeDevices(snapshot: MicDeviceSnapshot): void {
    const names = snapshot.devices
      .map((device) => device.name)
      .sort()
      .join('|')
    if (this.lastDeviceNames !== null && names !== this.lastDeviceNames) {
      // S7-18: デバイス構成が変わったら死亡判定をリセット(BT再接続後の復活に道を残す)
      this.deadNames.clear()
    }
    this.lastDeviceNames = names
    this.opts.onDeviceStatus?.(snapshot)
  }

  private resolve(snapshot: MicDeviceSnapshot): string | null {
    return resolveCaptureDeviceName(
      snapshot.devices,
      snapshot.defaultInput,
      this.opts.virtualMicCandidates,
      {
        e2eMicLabel: this.opts.e2eMicLabel ?? null,
        realMicLabel: this.realMicLabel,
        deadNames: [...this.deadNames]
      }
    )
  }

  private warnNoDevice(message?: string): void {
    if (this.noDeviceWarned) return
    this.noDeviceWarned = true
    this.opts.onMessage?.(
      message ?? '⚠ 取込に使える実マイクが見つかりません(マイクの接続をご確認ください)'
    )
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.restartTimer = null
  }
}
