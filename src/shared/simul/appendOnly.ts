/**
 * S16-2: LLM出力の単調性を機械強制するappendガード(INV-2)。
 *
 * IncrementalTranslatorは「確定訳の続きだけを出力せよ」とプロンプトで指示するが、
 * LLMが契約を破る(確定訳を再出力する・書き換える)可能性に構造で防御する:
 * - echo除去: 出力先頭が確定訳(dst)の末尾を繰り返している場合、その重複を捨てる
 * - 書き換え検出: 出力が確定訳を先頭から再出力しつつ途中で乖離した場合はabort
 *   (dstは不変のまま。呼び出し側がフライトを破棄して再試行する)
 *
 * 純ロジック(副作用なし)。llmOutputSoFarはストリーミング途中の全文でよい。
 */

export interface AppendGuardResult {
  /** dstへ安全に追記できる増分。abort時は必ず'' */
  appendDelta: string
  /** 出力がdstと矛盾する書き換えを始めた(このフライトを破棄すべき) */
  abort: boolean
}

/** 書き換えabort判定の最小共有プレフィックス長(これ未満の一致は偶然とみなす) */
const REWRITE_MIN_PREFIX = 4

function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a[i] === b[i]) i++
  return i
}

/**
 * dstCommittedとLLM出力全文を突き合わせ、echo(dst末尾との最長suffix-prefix重複)を
 * 除去した追記可能deltaを返す。出力がdstと矛盾する書き換えを始めたらabort=true。
 * dstCommitted(t)は常にdstCommitted(t+1)のプレフィックスになる(INV-2)。
 */
export function guardAppend(dstCommitted: string, llmOutputSoFar: string): AppendGuardResult {
  const dst = dstCommitted
  const out = llmOutputSoFar
  if (dst === '') return { appendDelta: out, abort: false }
  if (out === '') return { appendDelta: '', abort: false }

  // 出力がdst全文の再出力(echo)+続き: dst部分を捨てて続きだけ
  if (out.startsWith(dst)) return { appendDelta: out.slice(dst.length), abort: false }

  // 出力がdstのプレフィックス: 全文echoの途中。まだ何も追記できない(待ち)
  if (dst.startsWith(out)) return { appendDelta: '', abort: false }

  // 書き換え検出: dstを先頭から再出力し始めたが途中で乖離した
  // (乖離点がdst内部にあり、共有部分が偶然と言えない長さ)
  const p = commonPrefixLen(dst, out)
  if (p >= REWRITE_MIN_PREFIX && p < dst.length && out.length > p) {
    return { appendDelta: '', abort: true }
  }

  // echo除去: dst末尾と出力先頭の最長suffix-prefix重複を捨てる
  const maxK = Math.min(dst.length, out.length)
  for (let k = maxK; k > 0; k--) {
    if (dst.endsWith(out.slice(0, k))) return { appendDelta: out.slice(k), abort: false }
  }
  return { appendDelta: out, abort: false }
}
