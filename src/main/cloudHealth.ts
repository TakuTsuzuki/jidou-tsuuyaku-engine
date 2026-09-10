import {
  initialCloudHealthState,
  isCloudActive,
  reduceCloudHealth,
  type CloudHealthState,
  type CloudHealthTimings,
  type CloudProbeFailureCause
} from '@shared/cloudHealth'
import { config } from './config'
import { getOpenAiApiKey } from './credentials'
import type { BoostEntry } from '@shared/processingState'

/**
 * S32-2: クラウド活性(オンライン+APIキー)の監視。mainプロセス所有の小さな状態機械。
 * - 判定ロジックは純関数(@shared/cloudHealth)。ここはタイマーとfetchの実行系だけ
 * - プローブは保存済みkeyを使うauthenticated GET。2xx以外はreadyにしない
 * - STT等のAPI失敗シグナル(noteCloudSttFailure)は即時再プローブの引き金にする
 * - 状態変化はonChangeで通知し、listen側がMeetingProcessingStateの入場証明/縮退入力にする
 */
export class CloudHealthMonitor {
  private state: CloudHealthState = initialCloudHealthState()
  private timer: NodeJS.Timeout | null = null
  private started = false
  private probe: AbortController | null = null
  private lastNotified: string | null = null
  private readonly listeners: Array<(active: boolean) => void> = []

  constructor(private readonly timings: CloudHealthTimings = config.cloudHealth) {}

  onChange(cb: (active: boolean) => void): void {
    this.listeners.push(cb)
  }

  /** S61: 確認済みprovider availabilityだけを活性とする。 */
  isActive(): boolean {
    return isCloudActive(this.state, getOpenAiApiKey() !== null)
  }

  /** Personal/BYOKのrenderer-independent Boost admission projection。 */
  boostEntry(): BoostEntry {
    if (getOpenAiApiKey() === null) return { kind: 'action_required', action: 'configure_provider' }
    if (this.state.online === null) return { kind: 'checking' }
    if (!this.isActive()) {
      // S66-1: the closed blocker reason must tell the user which of three different things to do.
      if (this.state.failureCause === 'credential') {
        return { kind: 'action_required', action: 'configure_provider', cause: 'credential_rejected' }
      }
      return {
        kind: 'unavailable',
        reason: this.state.failureCause === 'network' ? 'offline' : 'service_unavailable',
        retry: 'bounded'
      }
    }
    const checkedAt = new Date().toISOString()
    return { kind: 'ready', proofRevision: checkedAt, checkedAt }
  }

  start(): void {
    if (this.started) return
    this.started = true
    void this.probeNow()
  }

  stop(): void {
    this.started = false
    this.probe?.abort()
    this.probe = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  /**
   * APIキー変更時の再評価。
   * 直前のoffline判定を新しいcredentialへ持ち越さない。まず未判定へ戻して
   * キーが存在する場合はクラウド前提で即時通知し、続いて到達性を再probeする。
   */
  refresh(): void {
    this.probe?.abort()
    this.probe = null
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
    if (this.probe) return
    const probe = new AbortController()
    this.probe = probe
    let ok = false
    let cause: CloudProbeFailureCause = 'service'
    try {
      const apiKey = getOpenAiApiKey()
      if (!apiKey) throw new Error('provider_credential_missing')
      const res = await fetch(config.cloudHealth.probeUrl, {
        method: 'GET',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.any([probe.signal, AbortSignal.timeout(config.cloudHealth.probeTimeoutMs)])
      })
      ok = res.ok
      if (!ok && (res.status === 401 || res.status === 403)) cause = 'credential'
    } catch (err) {
      ok = false
      // fetch throws (no DNS / no route / timeout) = this machine cannot reach the network.
      cause = (err as Error)?.message === 'provider_credential_missing' ? 'service' : 'network'
    }
    if (this.probe !== probe) return
    this.probe = null
    if (!this.started) return
    const { state } = reduceCloudHealth(this.state, ok ? 'probe-ok' : 'probe-fail', this.timings, cause)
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
    const entry = this.boostEntry()
    // Checking, missing credentials, and network failure are all inactive but
    // require different user actions. Do not collapse them to one boolean.
    const key = entry.kind === 'ready' ? 'ready' : JSON.stringify(entry)
    if (key === this.lastNotified) return
    this.lastNotified = key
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
