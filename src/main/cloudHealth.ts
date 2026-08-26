import {
  initialCloudHealthState,
  isCloudActive,
  reduceCloudHealth,
  type CloudHealthState,
  type CloudHealthTimings
} from '@shared/cloudHealth'
import { config } from './config'
import { getOpenAiApiKey } from './credentials'

/**
 * S32-2: クラウド活性(オンライン+APIキー)の監視。mainプロセス所有の小さな状態機械。
 * - 判定ロジックは純関数(@shared/cloudHealth)。ここはタイマーとfetchの実行系だけ
 * - プローブは軽量HEAD(応答が401でも「到達」)。失敗はオフライン扱いでバックオフ再試行
 * - STT等のAPI失敗シグナル(noteCloudSttFailure)は即時再プローブの引き金にする
 * - 状態変化はonChangeで通知し、listen側が status IPC(AppStatus.cloudActive)へ載せる
 */
export class CloudHealthMonitor {
  private state: CloudHealthState = initialCloudHealthState()
  private timer: NodeJS.Timeout | null = null
  private started = false
  private probing = false
  private lastNotified: boolean | null = null
  private readonly listeners: Array<(active: boolean) => void> = []

  constructor(private readonly timings: CloudHealthTimings = config.cloudHealth) {}

  onChange(cb: (active: boolean) => void): void {
    this.listeners.push(cb)
  }

  /** クラウド活性か。未判定(起動直後)は「クラウド前提」で活性扱い(ユーザー決定 2026-08-14) */
  isActive(): boolean {
    return isCloudActive(this.state, getOpenAiApiKey() !== null)
  }

  start(): void {
    if (this.started) return
    this.started = true
    void this.probeNow()
  }

  stop(): void {
    this.started = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /**
   * APIキー変更時の再評価。
   * 直前のoffline判定を新しいcredentialへ持ち越さない。まず未判定へ戻して
   * キーが存在する場合はクラウド前提で即時通知し、続いて到達性を再probeする。
   */
  refresh(): void {
    this.state = initialCloudHealthState()
    this.emitIfChanged()
    if (!this.started) return
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    void this.probeNow()
  }

  /**
   * クラウドAPI呼び出しの失敗シグナル(WS断・接続失敗)。バックオフを待たずに
   * 即時プローブし、実際にオフラインなら次のセッションからwhisperへ縮退させる
   */
  noteApiFailure(): void {
    if (!this.started) return
    void this.probeNow()
  }

  private async probeNow(): Promise<void> {
    if (this.probing) return
    this.probing = true
    let ok = false
    try {
      const res = await fetch(config.cloudHealth.probeUrl, {
        method: 'HEAD',
        signal: AbortSignal.timeout(config.cloudHealth.probeTimeoutMs)
      })
      ok = res.status > 0 // 401等でも「到達している」=オンライン
    } catch {
      ok = false
    } finally {
      this.probing = false
    }
    if (!this.started) return
    const { state } = reduceCloudHealth(this.state, ok ? 'probe-ok' : 'probe-fail', this.timings)
    this.state = state
    this.emitIfChanged()
    this.schedule(state.nextProbeDelayMs)
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.probeNow(), ms)
    this.timer.unref?.()
  }

  private emitIfChanged(): void {
    const active = this.isActive()
    if (active === this.lastNotified) return
    this.lastNotified = active
    for (const cb of this.listeners) cb(active)
  }
}

let monitor: CloudHealthMonitor | null = null
let relayAvailable: (() => boolean) | null = null

export function getCloudHealth(): CloudHealthMonitor {
  monitor ??= new CloudHealthMonitor()
  return monitor
}

/** S39: edition bootstrapだけがrelay活性の供給元を配線し、呼び出し側へ構成分岐を漏らさない。 */
export function configureCloudSttAvailability(available: (() => boolean) | null): void {
  relayAvailable = available
}

/** STTエンジン選択(S32-1/S39)から見た構成対応の単一活性判定。 */
export function isCloudSttActive(): boolean {
  if (relayAvailable) return relayAvailable()
  return getCloudHealth().isActive()
}

/** クラウドSTTの失敗シグナル(start失敗・セッション途中のWS断)。即時再プローブの引き金 */
export function noteCloudSttFailure(_err: Error): void {
  if (relayAvailable) return
  getCloudHealth().noteApiFailure()
}
