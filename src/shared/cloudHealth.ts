/**
 * S32-2: クラウド活性の状態遷移(純関数)。
 * Personal/BYOKの「クラウド活性」= インターネット到達(軽量プローブ) かつ
 * credentials境界が返すprovider credentialあり。
 * 実行系(タイマー・fetch)は src/main/cloudHealth.ts が持ち、判定はここだけでテストする。
 *
 * 前提(CORE-0b): 起動時は常にクラウド前提(ユーザー決定 2026-08-14)。
 * したがって未判定(online=null)は「活性」として扱い、最初のプローブ失敗で初めて縮退する。
 * 逆(未判定=非活性)にすると、起動直後のListen開始が毎回whisperで始まり
 * 「クラウド主経路」の決定に反する。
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
}

export function initialCloudHealthState(): CloudHealthState {
  return { online: null, failures: 0, nextProbeDelayMs: 0 }
}

export type CloudProbeResult = 'probe-ok' | 'probe-fail'

/** プローブ結果を畳み込む。changed=オンライン判定が変わった(通知の重複抑制に使う) */
export function reduceCloudHealth(
  state: CloudHealthState,
  result: CloudProbeResult,
  timings: CloudHealthTimings
): { state: CloudHealthState; changed: boolean } {
  if (result === 'probe-ok') {
    return {
      state: { online: true, failures: 0, nextProbeDelayMs: timings.okIntervalMs },
      changed: state.online !== true
    }
  }
  const failures = state.failures + 1
  const delay = Math.min(timings.failBaseMs * 2 ** (failures - 1), timings.failMaxMs)
  return {
    state: { online: false, failures, nextProbeDelayMs: delay },
    changed: state.online !== false
  }
}

/** Personal/BYOKクラウド活性 = (オンライン or 未判定) かつprovider credentialあり */
export function isCloudActive(state: CloudHealthState, hasProviderCredential: boolean): boolean {
  return hasProviderCredential && state.online !== false
}
