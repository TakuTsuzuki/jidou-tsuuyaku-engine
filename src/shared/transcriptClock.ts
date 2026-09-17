/**
 * S1-13(v2): STT の音声クロックを壁時計へ写すアンカーの維持(owner 2026-09-17 の実地報告への対処)。
 *
 * provider の `startMs` はセッションへ投入された PCM の累積 ms で、発話の前後関係を正しく持つ。
 * ただし自分レーンは通訳中のフレーム抑止(S7-4)で壁時計から**遅れ続ける**。セッション先頭で
 * 一度だけアンカーする旧実装はこの遅れが会議中に蓄積し、自分の行が過去の相手の行より上に出る
 * (= 前後が逆に見える)原因だった。
 *
 * 規則: アンカーは**遅れた方向にだけ**取り直す。取り直しは単調増加なので、既存行の位置は動かず、
 * 新しい行が過去へ潜り込まない。同じ壁時計で束になって届いたイベント(再接続後の flush 等)は
 * 候補が小さくなるだけなので、provider の順序がそのまま残る。
 */
export const CLOCK_REANCHOR_LIMIT_MS = 1_000

export function nextClockAnchorMs(
  current: number | null,
  eventWallMs: number,
  providerStartMs: number,
  limitMs: number = CLOCK_REANCHOR_LIMIT_MS
): number {
  const candidate = eventWallMs - providerStartMs
  if (current === null) return candidate
  return candidate - current > limitMs ? candidate : current
}
