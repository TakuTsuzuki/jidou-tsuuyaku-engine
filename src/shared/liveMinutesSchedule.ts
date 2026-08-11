/**
 * S30-13: リアルタイム議事録を「いま生成してよいか」の判定(純関数)。
 *
 * 生成ペースの判定が `ListenPipeline` のprivateメソッドに埋まっていて
 * **機構としてテストされていなかった**(T76 観点Eの指摘)。ここが壊れると
 * 「会議中ずっとオンデバイスLLMが走って端末が重い」という実地報告(2026-08-11)へ逆戻りする。
 * 症状は重さとしてしか出ないため、E2Eでも自動では気づけない。
 */

export interface LiveMinutesPacing {
  /** Listen開始からこの時間は生成しない(序盤は材料が乏しく幻覚も出やすい) */
  startDelayMs: number
  /** 以後の最短更新間隔 */
  intervalMs: number
}

export interface LiveMinutesTiming {
  /** Listen開始からの経過ms。未開始は0 */
  sinceStartMs: number
  /** 直近の生成からの経過ms。未生成はnowそのもの(=十分大きい値) */
  sinceLastMs: number
  /** UIの「今すぐ更新」・議事録書き出し前の強制生成 */
  force: boolean
}

/**
 * 生成してよいか。`force`は猶予・間隔の両方を無視する
 * (書き出し直前の最終更新でユーザーの操作を待たせないため)。
 */
export function shouldGenerateLiveMinutes(
  timing: LiveMinutesTiming,
  pacing: LiveMinutesPacing
): boolean {
  if (timing.force) return true
  if (timing.sinceStartMs < pacing.startDelayMs) return false
  return timing.sinceLastMs >= pacing.intervalMs
}
