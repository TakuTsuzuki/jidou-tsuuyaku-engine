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
import type { AudioFrameTiming } from './frameTimeline'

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
  onFrame(frame: ArrayBuffer, timing: AudioFrameTiming): void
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
  /** End the read-only status helper with this capture interval. */
  stopDeviceStatus?(): void
  virtualMicCandidates: readonly string[]
  /** 取込フレーム(48kHz PCM16 mono/50ms)。分配(16k/24k)は呼び出し元が行う */
  onFrame(frame48: ArrayBuffer, timing: AudioFrameTiming): void
  /** いま実際に取込中のデバイス名(S25設定画面の表示用)。null=取込停止 */
  onActiveMic?(deviceName: string | null): void
  /** デバイス一覧の観測ごとに通知(systemMicLabel等の表示更新用) */
  onDeviceStatus?(status: MicDeviceSnapshot): void
  onMessage?(message: string): void
  /** V9: E2E上書き(JIDO_E2E_MIC)。S7-18の除外を適用しない */
  e2eMicLabel?: string | null
  /** JIDO_CAPTURE_EC=1: 旧Apple VPIOの診断用opt-in。通常Listen AECはS64が所有する。 */
  voiceProcessing?: boolean
  watchIntervalMs?: number
  restartDelayMs?: number
  maxRestartsPerMinute?: number
  /**
   * S40-1: OSのマイク許可状態(Electron systemPreferences.getMediaAccessStatus)。
   * 「全マイクがデジタル無音」のとき、デバイス固有の故障と権限拒否を切り分けて案内する。
   * 注意: この値は**信用しすぎない**。署名を張り替えた直後は`granted`のまま実際には
   * 拒否される(TCCの要件不一致→hardened runtimeのentitlement不足で無音)。実地事故2026-08-20
   */
  micAuthStatus?(): string
  /** S40-1: デバイス切替でも直らない=アプリ側の権限/機構の問題。案内導線を開く */
  onCaptureBlocked?(info: { status: string; device: string }): void
  /** 同じ案内を出し直す最小間隔(既定60s) */
  blockedNoticeIntervalMs?: number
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
  private watchInFlight: number | null = null
  private restartTimer: ReturnType<typeof setTimeout> | null = null
  private restartCount = 0
  private restartWindowStart = 0
  private vp: boolean
  private readonly silent = new SilentInputDetector(DEAD_INPUT_RMS, DEAD_INPUT_WINDOW_MS)
  /** S40-1: 復帰なしで連続した無音窓の数。1=デバイス固有の疑い / 2以上=アプリ側の疑い */
  private silentStreak = 0
  private lastBlockedNoticeAt = 0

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
  /** D-9: 同時通訳の直接取り込みが同じ入力でマイクを解決するための写し */
  captureHints(): { deadNames: readonly string[]; realMicLabel: string | null } {
    return { deadNames: [...this.deadNames], realMicLabel: this.realMicLabel }
  }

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
      this.silentStreak = 0
      this.lastBlockedNoticeAt = 0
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
      if (generation !== this.generation || !this.desired()) return
      this.warnNoDevice(`マイクデバイスの取得に失敗: ${(err as Error).message}`)
    } finally {
      if (generation === this.generation) this.resolving = false
    }
  }

  private launch(deviceName: string): void {
    if (!this.feed) {
      this.feed = this.opts.createFeed({
        onFrame: (frame, timing) => this.handleFrame(frame, timing),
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

  private handleFrame(frame: ArrayBuffer, timing: AudioFrameTiming): void {
    if (!this.running) return // 停止直後の遅延フレームは流さない
    this.opts.onFrame(frame, timing)
    if (this.opts.e2eMicLabel) return // V9: ループバックの無音は正当
    const pcm = new Int16Array(frame)
    const frameMs = (pcm.length / MIC_FEED_OUTPUT_RATE) * 1000
    const rms = rmsInt16(pcm)
    const event = this.silent.observe(rms, frameMs)
    if (event === 'silent') this.onSilentWindow()
    // 回復判定は検知器のeventだけに頼れない: 張り替え(launch)が検知器をresetするため、
    // 切替後に音が戻った場合はeventが出ない。無音窓の連続数(=セッション側の記憶)で見る
    else if (this.silentStreak > 0 && rms >= DEAD_INPUT_RMS) this.onCaptureRecovered()
  }

  /**
   * S7-18/S40-1: デジタル無音窓ごとの自己修復。**窓が来る限り必ず何かする**。
   *
   * v1は「まだ死亡登録していないデバイスのとき**だけ**切替」だったため、
   * 全候補が死亡登録された後(resolveCaptureDeviceNameが除外を無視して既定へ戻る)は
   * 条件が偽になり、無音のまま**通知も再試行もしない固着状態**になった(実地2026-08-20:
   * 15分間ゼロサンプル・自動切替なし・警告なし)。
   */
  private onSilentWindow(): void {
    const dead = this.currentDevice
    if (!dead) return
    this.silentStreak += 1
    this.deadNames.add(dead)
    if (this.silentStreak === 1) {
      this.opts.onMessage?.(
        `マイク「${dead}」がデジタル無音のため除外し、別のマイクへ自動切替します(S7-18)`
      )
    } else {
      // 切替しても無音=デバイス固有ではない(権限・音声機構)。案内は間隔を空けて繰り返す
      this.noticeCaptureBlocked(dead)
    }
    // 張り替えは常に行う: launch()がSilentInputDetectorをresetするので次窓も必ず判定できる
    this.running = false
    this.feed?.stop()
    void this.startFeed()
  }

  private noticeCaptureBlocked(device: string): void {
    const now = Date.now()
    if (now - this.lastBlockedNoticeAt < (this.opts.blockedNoticeIntervalMs ?? 60_000)) return
    this.lastBlockedNoticeAt = now
    const status = this.opts.micAuthStatus?.() ?? 'unknown'
    this.opts.onMessage?.(
      status === 'granted'
        ? '⚠ どのマイクからも音が取れません(全デバイスがデジタル無音)。macOSのマイク許可が' +
            '実際には効いていない可能性があります。システム設定 > プライバシーとセキュリティ > ' +
            'マイク で「自動通訳くん」を確認してください(許可されれば自動で復帰します)'
        : `⚠ マイクへのアクセスが許可されていません(${status})。システム設定 > プライバシーと` +
            'セキュリティ > マイク で「自動通訳くん」を許可してください(許可されれば自動で復帰します)'
    )
    this.opts.onCaptureBlocked?.({ status, device })
  }

  /** S40-1: 音が戻ったら死亡登録を解いて回復を通知する(警告を画面に残さない) */
  private onCaptureRecovered(): void {
    const device = this.currentDevice
    const wasSilent = this.silentStreak > 0
    this.silentStreak = 0
    this.lastBlockedNoticeAt = 0
    if (device) this.deadNames.delete(device)
    if (wasSilent) this.opts.onMessage?.(`✓ マイク音声が回復しました(${device ?? '取込中'})`)
  }

  // ---- 異常終了の再起動(S7-16/S28-1) ----

  private handleExit(info: { reason: string; uptimeMs: number }): void {
    if (!this.running) return
    this.running = false
    if (!this.desired()) return
    // S28-1: VPIOが環境起因で初期化できない場合(起動直後死)はrawへ縮退して継続する
    if (this.vp && info.uptimeMs < 2_000) {
      this.vp = false
      this.opts.onMessage?.(
        '旧VoiceProcessingIOを開始できないためrawマイクで継続します。通常Listenではsystem-audio参照AECを継続します'
      )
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
    if (!this.watchTimer) return
    clearInterval(this.watchTimer)
    this.watchTimer = null
    this.watchInFlight = null
    this.opts.stopDeviceStatus?.()
  }

  private async watchTick(): Promise<void> {
    if (!this.desired() || this.resolving || this.watchInFlight !== null) return
    this.unsuspendIfWindowRolled()
    const generation = this.generation
    this.watchInFlight = generation
    try {
      const snapshot = await this.opts.deviceStatus()
      if (generation !== this.generation || !this.desired() || this.resolving) return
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
      if (this.watchInFlight === generation) this.watchInFlight = null
    }
  }

  /**
   * S40-1: 再起動上限で止めた取込を、次の1分窓で自動的に再開する。
   *
   * 旧実装はListen停止(=区間終了)まで再開しなかったため、会議の途中で
   * 一時的に暴走したデバイスがそのまま**会議の残り全部を無音にする**片道切符だった
   * (自己修復が自分で永久停止する=AP-26と同じ型)。上限は暴走の抑制が目的なので、
   * 窓が過ぎたら試行を再開してよい。
   */
  private unsuspendIfWindowRolled(): void {
    if (!this.suspended) return
    if (Date.now() - this.restartWindowStart <= 60_000) return
    this.suspended = false
    this.restartCount = 0
    this.restartWindowStart = Date.now()
    this.opts.onMessage?.('マイク取込の再試行を再開します(再起動上限の待機が明けました)')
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
    if (this.opts.e2eMicLabel === 'off') return // S9-7 v3: 意図した取込停止は警告しない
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
