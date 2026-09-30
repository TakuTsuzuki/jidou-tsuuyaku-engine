import {
  initialCloudHealthState,
  isCloudActive,
  reduceCloudHealth,
  type CloudHealthState,
  type CloudHealthTimings,
  type CloudProbeFailureCause
} from '@shared/cloudHealth'
import { config } from './config'
import { getOpenAiApiKey, isOpenAiCredentialAccessBlocked } from './credentials'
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
  /** 実行中probeの完走promise。resolveEntry()が同じprobeへ相乗りするための待ち合わせ口。 */
  private inFlight: Promise<void> | null = null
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
    if (getOpenAiApiKey() === null) {
      // S66-5(AP-91): 保存済みキーをOSから読み出せていない間は「未設定」と言わない。
      // 入れ直しでは直らず、必要なのはキーチェーンの許可だけ。
      if (isOpenAiCredentialAccessBlocked()) {
        return { kind: 'unavailable', reason: 'credential_locked', retry: 'manual' }
      }
      return { kind: 'action_required', action: 'configure_provider' }
    }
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

  /**
   * S66-4: 入場判定を必ず終端させる。未判定(online=null)ならfreshなprobeの完了を待ってから
   * 返すので、呼び出し側へ`checking`(=UI上は操作不能のbusy)を返したまま放置しない。
   */
  async resolveEntry(): Promise<BoostEntry> {
    if (getOpenAiApiKey() === null) return this.boostEntry()
    // 待っていた probe が refresh()(キーの読み直し)で中断されると、未判定のまま戻る。そのときは新しい probe を
    // 待ち直す(2026-09-30: 中断で checking を返し、調停が押した Boost を捨てていた)。キーの入れ替えが続いても
    // 止まらないよう回数に上限を付け、使い切ったら従来どおり boostEntry() の値を返す
    for (let attempt = 0; attempt < 3 && this.state.online === null && getOpenAiApiKey() !== null; attempt++) {
      await this.probeNow()
    }
    return this.boostEntry()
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
    this.inFlight = null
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
    // 中断したprobeのpromiseへ後続の待ち合わせを相乗りさせない(新しいキーで必ず引き直す)
    this.inFlight = null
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

  private probeNow(): Promise<void> {
    if (this.inFlight) return this.inFlight
    const run = this.runProbe()
    this.inFlight = run
    void run.finally(() => {
      if (this.inFlight === run) this.inFlight = null
    })
    return run
  }

  private async runProbe(): Promise<void> {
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
    // 判定結果は常に反映する。`started`が制御するのは定期再検査の予約だけで、
    // 反映まで止めると「未判定のまま二度と終わらないchecking」が残る(AP-90)。
    const { state } = reduceCloudHealth(this.state, ok ? 'probe-ok' : 'probe-fail', this.timings, cause)
    this.state = state
    this.emitIfChanged()
    if (this.started) this.schedule(state.nextProbeDelayMs)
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
