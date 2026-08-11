import type { HistoryMeta } from './history'

/**
 * S31-4: 会議タイトルの自動命名(純ロジック)。
 *
 * LLMは指示に反して見出し記号・引用符・前置き・複数行を返すことがあり、
 * それをそのままサイドバーに出すと1行の一覧が崩れる。表示に載せる前に
 * ここで必ず正規化し、使えない出力はnullにしてフォールバック(日時タイトル)へ倒す。
 *
 * R23: 言語をハードコードしない。長さは文字数ではなく**表示幅**で測る
 * (CJKは2幅・ラテンは1幅)。「20文字」で切ると日本語と英語で情報量が
 * 極端に変わるため、幅で揃える
 */

/** 全角=2, 半角=1 の表示幅。CJK統合漢字・かな・ハングル・全角記号を2幅とする */
export function titleWidth(text: string): number {
  let width = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    const wide =
      (code >= 0x1100 && code <= 0x115f) || // ハングル字母
      (code >= 0x2e80 && code <= 0xa4cf) || // CJK部首〜漢字・かな
      (code >= 0xac00 && code <= 0xd7a3) || // ハングル音節
      (code >= 0xf900 && code <= 0xfaff) || // CJK互換漢字
      (code >= 0xfe30 && code <= 0xfe4f) || // CJK互換記号
      (code >= 0xff00 && code <= 0xff60) || // 全角英数・記号
      (code >= 0xffe0 && code <= 0xffe6)
    width += wide ? 2 : 1
  }
  return width
}

/** 表示幅で切り詰める(切ったら末尾に…を付ける) */
export function truncateByWidth(text: string, maxWidth: number): string {
  if (titleWidth(text) <= maxWidth) return text
  let width = 0
  let out = ''
  for (const ch of text) {
    const next = width + titleWidth(ch)
    if (next > maxWidth - 1) break
    out += ch
    width = next
  }
  return `${out.trimEnd()}…`
}

/** 既定の上限幅(全角20文字相当)。サイドバー1行に日時と共存できる長さ */
export const TITLE_MAX_WIDTH = 40

/**
 * LLMの生出力を会議タイトルとして安全な1行へ正規化する。使えなければnull。
 * nullを返した呼び出し側は日時タイトル(historyTitle)へフォールバックする
 */
export function normalizeMeetingTitle(raw: string, maxWidth = TITLE_MAX_WIDTH): string | null {
  if (!raw) return null
  // コードフェンスは「柵だけ」を落とす(中身がタイトル本体であることが多い)
  let text = raw.replace(/```+[a-z]*/gi, ' ')
  // 最初の非空行だけを採用する(前置き行+本題という出力への防御)
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  text = lines.find((l) => !/^(タイトル|title)\s*[:：]?$/i.test(l)) ?? ''
  // 見出し記号・箇条書きを剥がす
  text = text.replace(/^#{1,6}\s*/, '').replace(/^[-・]\s*/, '')
  // Markdownの強調(**…** / *…* / __…__)。実測でFMが `**「件名」**` を返し、
  // 1文字だけ剥がす旧実装では先頭に `*` が残った
  text = text.replace(/^[*_]+/, '').replace(/[*_]+$/, '')
  // 前後の引用符(和文・欧文)を剥がす。内側に残る引用符は意味を持つので触らない
  text = text.replace(/^["'“”「『]+/, '').replace(/["'“”」』]+$/, '')
  // 強調と引用符が入れ子(`**「件名」**`)だと1周では取り切れないのでもう一度
  text = text.replace(/^[*_]+/, '').replace(/[*_]+$/, '').trim()
  text = text.replace(/^["'“”「『]+/, '').replace(/["'“”」』]+$/, '')
  // ラベル前置き。実測でFMが「会議記録: …」を付けてくる
  text = text.replace(/^(タイトル|件名|会議記録|議事録|title)\s*[:：]\s*/i, '')
  // 話者プレフィクス。小型モデルは件名を作らず文字起こしの1行を写すことがある
  // (実測: `me: こんにちは` / `S?: Thank you`)。写された行だと分かるよう話者名は落とす
  text = text.replace(/^(me|S\?|S\d+)\s*[:：]\s*/i, '')
  text = text.replace(/\s+/g, ' ').trim()
  text = text.replace(/[。.]+$/, '').trim()
  if (!text) return null
  return truncateByWidth(text, maxWidth)
}

/**
 * 自動命名の対象stampを返す。**すでに表示名を持つものは対象外**
 * (手動リネーム済み・自動命名済みのどちらも meta.sessions[].title に入るため、
 * 「titleがあれば触らない」の一本の規則でユーザーの命名を守れる)
 */
export function pendingAutoTitleStamps(
  entries: ReadonlyArray<{ stamp: string }>,
  meta: HistoryMeta
): string[] {
  return entries
    .filter((e) => !(meta.sessions[e.stamp]?.title ?? '').trim())
    .map((e) => e.stamp)
}
