/**
 * S35 Phase2: Speak由来me行(発言ログ)のstartMs/endMs実尺の決定(純ロジック)。
 *
 * 旧実装は endMs=startMs 固定(全行が0秒尺)で、会議相対msから録音チャンクへの
 * オフセット参照(S35-4)が成立しなかった。時刻はすべて会議相対ms(t0WallMs起点=S35-3)。
 *
 * 規則:
 * - startMs: 既知値(同一idの初回に記録済み)>録音区間のstart>現在時刻
 * - endMs: 録音区間つきfinal(逐次発話の確定)は区間endで**凍結**。
 *   S4-6送達補正は再生決着後に同一idで届くため、凍結が無いと決着時刻までendMsが伸びる。
 * - 区間なしのfinal(live S-Tのpartial/final/マージ再emit)は現在時刻=実時間どおり延長
 */

export interface SpeakTimesInput {
  isFinal: boolean
  /** 現在時刻(会議相対ms) */
  nowRelMs: number
  /** 同一idの初回呼び出しで記録したstartMs */
  knownStartMs?: number
  /** 凍結済みendMs(録音区間つきfinalで確定済みのもの) */
  frozenEndMs?: number
  /** 録音区間(会議相対ms)。逐次発話のみSpeakコーディネータが渡す */
  window?: { startRelMs: number; endRelMs: number }
}

export interface SpeakTimes {
  startMs: number
  endMs: number
  /** trueなら呼び出し側はendMsを凍結値として記録する */
  freezeEndMs: boolean
}

export function resolveSpeakTimes(input: SpeakTimesInput): SpeakTimes {
  const startMs = input.knownStartMs ?? input.window?.startRelMs ?? input.nowRelMs
  if (input.isFinal && input.window) {
    return { startMs, endMs: Math.max(startMs, input.window.endRelMs), freezeEndMs: true }
  }
  if (input.frozenEndMs !== undefined) {
    return { startMs, endMs: Math.max(startMs, input.frozenEndMs), freezeEndMs: false }
  }
  return { startMs, endMs: Math.max(startMs, input.nowRelMs), freezeEndMs: false }
}
