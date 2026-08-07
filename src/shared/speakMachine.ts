import type { SpeakState } from './types'

/** 通訳状態機械のフェーズ(shared/micRouting.tsと同一の導出型) */
export type SpeakPhase = SpeakState['phase']

/**
 * R10: 非idleフェーズの最大滞留時間表。値はmain側のconfig(config.speak.phaseTimeoutMs)が
 * 持ち、この純ロジック層は表を引数で受ける(config非依存)。
 */
export interface PhaseTimeoutTable {
  recording: number
  translating: number
  speaking: number
}

/**
 * R10: フェーズごとの最大滞留時間。既知のTTS尺には再生余裕(speakingGraceMs)を加える。
 * idle/liveはウォッチドッグ対象外(null)。main側(src/main/speak.ts)が
 * configの表を部分適用した同名関数をre-exportする。
 */
export function phaseTimeoutMs(
  phase: SpeakPhase,
  table: PhaseTimeoutTable,
  speakingGraceMs: number,
  ttsDurationMs?: number
): number | null {
  if (phase === 'idle' || phase === 'live') return null
  if (phase !== 'speaking' || ttsDurationMs === undefined || !Number.isFinite(ttsDurationMs)) {
    return table[phase]
  }
  // v2: 既知尺がある場合は「尺+余裕」をそのまま使う(capしない)。
  // 旧Math.min(30s, …)は30秒超のrealtime訳を再生途中でウォッチドッグが切断していた(実地 2026-08-07)
  return Math.max(0, ttsDurationMs) + speakingGraceMs
}

/**
 * 通訳状態機械の遷移妥当性表(現実装 src/main/speak.ts から抽出した仕様のドキュメント)。
 *
 * - idle→recording(PTT開始)/translating・speaking(commitText系)/live(同時通訳ON)
 * - recording→translating(確定)/speaking(realtimeレーンの確定)/idle(cancel・無音確定)
 * - translating→speaking(訳文確定)/idle(barge-in)
 * - speaking→idle(再生完了・barge-in)
 * - live→idle(OFF・連続失敗・cancel)
 *
 * 逐次系フェーズ(recording/translating/speaking)とliveは相互に直接遷移できない
 * (必ずidleを経由する)ため、両者の同時成立は構造上ない。
 * 例外: debugForcePhase(V5検証用)は任意遷移を許す(この表の対象外)。
 * 同一フェーズへの遷移(from===to)はpartial/text更新のため常に妥当。
 */
const VALID_TRANSITIONS: Record<SpeakPhase, readonly SpeakPhase[]> = {
  idle: ['recording', 'translating', 'speaking', 'live'],
  recording: ['translating', 'speaking', 'idle'],
  translating: ['speaking', 'idle'],
  speaking: ['idle'],
  live: ['idle']
}

export function canTransition(from: SpeakPhase, to: SpeakPhase): boolean {
  if (from === to) return true
  return VALID_TRANSITIONS[from].includes(to)
}
