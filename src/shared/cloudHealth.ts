/**
 * S32-2: クラウド活性の状態遷移(純関数)。
 * Personal/BYOKの「クラウド活性」= インターネット到達(軽量プローブ) かつ
 * credentials境界が返すprovider credentialあり。
 * 実行系(タイマー・fetch)は src/main/cloudHealth.ts が持ち、判定はここだけでテストする。
 *
 * S61: 未判定は利用可能ではない。
 * 明示Boostの入場前にfreshなprobeを完了し、未確認のままcloud effectを開始しない。
 */

export interface CloudHealthTimings {
  /** オンライン確認後の再検査間隔 */
  okIntervalMs: number
  /** オフライン時の初回リトライ間隔(以後は指数バックオフ) */
  failBaseMs: number
  /** オフライン時リトライ間隔の上限 */
  failMaxMs: number
}

export interface CloudHealthState {
  /** null=未判定(起動直後)。活性判定では「クラウド前提」でtrue側に倒す */
  online: boolean | null
  /** 連続プローブ失敗数(バックオフの底) */
  failures: number
  /** 次回プローブまでの待ち時間ms */
  nextProbeDelayMs: number
  /** S66-1: 直近失敗の原因。online=trueでは常にnull */
  failureCause: CloudProbeFailureCause | null
}

/** S66-1: network=到達不能(fetch例外), credential=401/403, service=その他の非2xx */
export type CloudProbeFailureCause = 'network' | 'credential' | 'service'

export function initialCloudHealthState(): CloudHealthState {
  return { online: null, failures: 0, nextProbeDelayMs: 0, failureCause: null }
}

export type CloudProbeResult = 'probe-ok' | 'probe-fail'

/** プローブ結果を畳み込む。changed=オンライン判定が変わった(通知の重複抑制に使う) */
export function reduceCloudHealth(
  state: CloudHealthState,
  result: CloudProbeResult,
  timings: CloudHealthTimings,
  cause: CloudProbeFailureCause = 'service'
): { state: CloudHealthState; changed: boolean } {
  if (result === 'probe-ok') {
    return {
      state: { online: true, failures: 0, nextProbeDelayMs: timings.okIntervalMs, failureCause: null },
      changed: state.online !== true
    }
  }
  const failures = state.failures + 1
  const delay = Math.min(timings.failBaseMs * 2 ** (failures - 1), timings.failMaxMs)
  return {
    state: { online: false, failures, nextProbeDelayMs: delay, failureCause: cause },
    changed: state.online !== false
  }
}

/** Personal/BYOKクラウド活性 = 確認済みオンライン かつprovider credentialあり */
export function isCloudActive(state: CloudHealthState, hasProviderCredential: boolean): boolean {
  return hasProviderCredential && state.online === true
}
