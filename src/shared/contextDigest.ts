import type { TranscriptSegment } from './types'
import { estimateTokens } from '../main/pipeline/profile/tokens'
import { isSentenceEnd } from './sentenceEnd'

/**
 * S36-1(R12/R14): 古い会議文脈を「上限付きダイジェスト」へ畳む純ロジック。
 *
 * 前提(CORE-0b): リアルタイムレーンのプロンプトへ会議ログを生のまま積むと、
 * 1リクエストの入力トークンが会議長に比例して増え、原価が会議長の二乗で伸びる
 * (発話数 × 1発話あたり文脈量)。文脈は品質に必要なので捨てず、情報密度の高い
 * 「誰が・何を決めたか」の先頭文だけを残して定数上限へ収める。
 *
 * CORE-5/R23: 言語ペアをハードコードしない。文境界は各言語の終止記号の集合で判定し、
 * 切り詰めは書記素クラスタ単位(サロゲートペア・結合絵文字を壊さない)で行う。
 * CORE-1/CORE-6: LLMを呼ばない同期純関数なので、どのレーンもブロックしない。
 */

/** 書記素クラスタ単位の配列化(サロゲートペア・ZWJ絵文字を分割しない) */
function graphemes(text: string): string[] {
  const Segmenter = (Intl as unknown as { Segmenter?: typeof Intl.Segmenter }).Segmenter
  if (Segmenter) {
    const segmenter = new Segmenter(undefined, { granularity: 'grapheme' })
    return Array.from(segmenter.segment(text), (s) => s.segment)
  }
  return Array.from(text) // フォールバック: コードポイント単位(サロゲートは保つ)
}

function truncateToTokens(text: string, maxTokens: number, ellipsis: string): string {
  if (maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text

  const units = graphemes(text)
  let lo = 0
  let hi = units.length
  // 「省略記号込みで上限に収まる最大の長さ」を二分探索する
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (estimateTokens(units.slice(0, mid).join('') + ellipsis) <= maxTokens) lo = mid
    else hi = mid - 1
  }
  return lo > 0 ? units.slice(0, lo).join('') + ellipsis : ''
}

/**
 * 1発言をダイジェスト1行へ落とす。文境界があれば最初の文を優先し、
 * 収まらなければ書記素単位で切って省略記号を付ける。
 */
export function digestLine(segment: TranscriptSegment, maxTokens: number): string {
  if (maxTokens <= 0) return ''
  const prefix = `${segment.speaker}: `
  const body = segment.text.trim()
  if (!body) return ''

  const budget = maxTokens - estimateTokens(prefix)
  if (budget <= 0) return ''

  let endIndex = -1
  for (let i = 0; i < body.length; i += 1) {
    if (isSentenceEnd(body[i])) {
      endIndex = i
      break
    }
  }
  const firstSentence = endIndex >= 0 ? body.slice(0, endIndex + 1) : body
  if (estimateTokens(firstSentence) <= budget) {
    return prefix + firstSentence
  }
  const truncated = truncateToTokens(firstSentence, budget, '…')
  return truncated ? prefix + truncated : ''
}

/**
 * 確定発言列を、推定トークン上限を必ず守るダイジェストへ畳む。
 * 新しい発言を優先して採用し、出力は時系列(古い→新しい)で並べる。
 */
export function buildContextDigest(
  segments: readonly TranscriptSegment[],
  maxTokens: number,
  perLineMaxTokens = 40
): string {
  if (maxTokens <= 0) return ''

  const lines: string[] = []
  let used = 0
  let lastBody = ''

  // 新しい順に見て、上限へ収まる分だけ採用する
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const segment = segments[i]
    if (!segment.isFinal) continue

    const body = segment.text.trim()
    if (!body || body === lastBody) continue // 連続重複(回り込み・反復)は畳む
    lastBody = body

    const line = digestLine(segment, Math.min(perLineMaxTokens, maxTokens))
    if (!line) continue

    const cost = estimateTokens(line) + (lines.length > 0 ? 1 : 0) // 改行分
    if (used + cost > maxTokens) break

    lines.push(line)
    used += cost
  }

  return lines.reverse().join('\n')
}
