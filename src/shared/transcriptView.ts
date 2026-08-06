import type { Lang, TranscriptSegment, TranscriptView } from './types'

/** 発言ログ1セグメントの表示行(S3系仕様の純ロジック。UIはこれを描画するだけ) */
export interface ViewLine {
  /** 表示スロットの言語。'unknown'=検出不能の原文 */
  lang: Lang | 'unknown'
  /** null = 訳が未着(プレースホルダを描画する。原文の複製は禁止 = S3-2) */
  text: string | null
  isOriginal: boolean
}

const knownLang = (l: TranscriptSegment['lang']): Lang | undefined =>
  l === 'ja' || l === 'en' || l === 'zh' ? l : undefined

const originalLine = (s: TranscriptSegment): ViewLine => ({
  lang: knownLang(s.lang) ?? 'unknown',
  text: s.text,
  isOriginal: true
})

const slot = (s: TranscriptSegment, lang: Lang): ViewLine =>
  s.lang === lang
    ? { lang, text: s.text, isOriginal: true }
    : { lang, text: s.translations?.[lang] ?? null, isOriginal: false }

/** セグメント×ビュー → 表示行(docs/SPECS.md S3-1〜S3-7) */
export function transcriptLines(s: TranscriptSegment, view: TranscriptView): ViewLine[] {
  // S3-6: partialはビューに関係なく原文1行のみ
  if (!s.isFinal) return [originalLine(s)]

  switch (view) {
    case 'original':
      return [originalLine(s)] // S3-3
    case 'en':
      return [slot(s, 'en')] // S3-4
    case 'ja':
      return [slot(s, 'ja')] // S3-5
    case 'bilingual': {
      // S3-1: EN行→JA行。原文が日英以外(zh/不明)のときのみ原文行を先頭に追加
      const head = s.lang === 'ja' || s.lang === 'en' ? [] : [originalLine(s)]
      return [...head, slot(s, 'en'), slot(s, 'ja')]
    }
  }
}
