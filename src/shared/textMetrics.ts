/**
 * S27-6: STT精度計測用のテキスト距離(純関数)。
 * CER(文字誤り率)= 編集距離 / 参照文字数。言語非依存(R23)で、
 * 空白・句読点の揺れを吸収する正規化を挟んでから比較する。
 */

/** 比較用正規化: 小文字化・空白除去・句読点除去(和欧中共通の主要記号) */
export function normalizeForCer(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s、。,.!?！?・「」『』"'()（)]/g, '')
    .normalize('NFKC')
}

/** Levenshtein編集距離(挿入・削除・置換=1) */
export function editDistance(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (m === 0) return n
  if (n === 0) return m
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const current = [i, ...new Array<number>(n).fill(0)]
    for (let j = 1; j <= n; j++) {
      current[j] = Math.min(
        prev[j] + 1,
        current[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      )
    }
    prev = current
  }
  return prev[n]
}

/** 文字誤り率。参照が空なら仮説が空のとき0、それ以外は1。 */
export function cer(reference: string, hypothesis: string): number {
  const ref = normalizeForCer(reference)
  const hyp = normalizeForCer(hypothesis)
  if (ref.length === 0) return hyp.length === 0 ? 0 : 1
  return editDistance(ref, hyp) / ref.length
}
