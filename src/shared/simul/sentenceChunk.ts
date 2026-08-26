/**
 * S16-3: TTSへ渡す単位の切り出し(純ロジック)。
 *
 * 保存則: emit + rest の連結 === 入力pendingText(文字を落とさない・増やさない)。
 * - 文末があれば即emit(最後の文末まで)
 * - 読点・カンマ境界はminChars以上たまっていればemit
 * - 境界がないままmaxWaitMs経過なら全量emit(それ以外は保留)
 */

import { lastSentenceEndIndex } from '../sentenceEnd'

const CLAUSE_END = /[、,,;;]/

function lastIndexMatching(text: string, re: RegExp): number {
  for (let i = text.length - 1; i >= 0; i--) {
    if (re.test(text[i])) return i
  }
  return -1
}

export function chunkForTts(
  pendingText: string,
  opts: { minChars: number; sincePendingMs: number; maxWaitMs: number }
): { emit: string; rest: string } {
  if (pendingText === '') return { emit: '', rest: '' }

  // 文末: 最後の文末記号まで即emit
  const sentence = lastSentenceEndIndex(pendingText)
  if (sentence >= 0) {
    return { emit: pendingText.slice(0, sentence + 1), rest: pendingText.slice(sentence + 1) }
  }

  // 読点・カンマ: minChars以上たまっていればemit
  const clause = lastIndexMatching(pendingText, CLAUSE_END)
  if (clause >= 0 && clause + 1 >= opts.minChars) {
    return { emit: pendingText.slice(0, clause + 1), rest: pendingText.slice(clause + 1) }
  }

  // 境界がないまま待ちすぎたら全量emit
  if (opts.sincePendingMs >= opts.maxWaitMs) {
    return { emit: pendingText, rest: '' }
  }

  return { emit: '', rest: pendingText }
}
