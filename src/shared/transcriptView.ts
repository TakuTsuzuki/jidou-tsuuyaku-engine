import type { Lang, ListenLang, TranscriptSegment, TranscriptView } from './types'

/**
 * 発言ログ1セグメントの表示行(S3系仕様の純ロジック。UIはこれを描画するだけ)。
 * v2: ビューは言語固定(EN/JA)ではなく「相手の言語/自分の言語」の意味論(一般化)。
 */
export interface ViewLine {
  /** 表示スロットの言語。'unknown'=検出不能の原文 */
  lang: Lang | 'unknown'
  /** null = 訳が未着(プレースホルダを描画する。原文の複製は禁止 = S3-2) */
  text: string | null
  isOriginal: boolean
}

export interface ViewLangs {
  meetingLang: ListenLang
  myLang: Lang
}

/** S18-2: 最下部付近(自動追従を継続してよい)か。 */
export function isNearBottom(
  scrollTop: number,
  scrollHeight: number,
  clientHeight: number,
  threshold = 40
): boolean {
  if (scrollHeight <= clientHeight) return true
  return scrollHeight - scrollTop - clientHeight <= threshold
}

const knownLang = (l: TranscriptSegment['lang']): Lang | undefined =>
  l === 'ja' || l === 'en' || l === 'zh' ? l : undefined

const originalLine = (s: TranscriptSegment): ViewLine => ({
  lang: knownLang(s.lang) ?? 'unknown',
  text: s.text,
  isOriginal: true
})

const slot = (s: TranscriptSegment, lang: Lang): ViewLine | null => {
  if (s.lang === lang) return { lang, text: s.text, isOriginal: true }
  const translated = s.translations?.[lang]
  if (translated !== undefined) return { lang, text: translated, isOriginal: false }
  const state = s.translationStates?.[lang]
  return state === 'queued' || state === 'running'
    ? { lang, text: null, isOriginal: false }
    : null
}

/**
 * 「相手の言語」の解決。auto時は相手セグメントの原文言語に追従し、
 * me発話は通訳ターゲットの既定(en)へ倒す(speak.ts targetLang() と同じ規則)
 */
const resolveMeetingLang = (s: TranscriptSegment, meetingLang: ListenLang): Lang | undefined => {
  if (meetingLang !== 'auto') return meetingLang
  if (s.speaker === 'me') return 'en'
  return knownLang(s.lang)
}

/** セグメント×ビュー → 表示行(docs/SPECS.md S3 v2) */
export function transcriptLines(
  s: TranscriptSegment,
  view: TranscriptView,
  langs: ViewLangs
): ViewLine[] {
  // S3-6: partialはビューに関係なく原文1行のみ
  if (!s.isFinal) return [originalLine(s)]

  switch (view) {
    case 'original':
      return [originalLine(s)] // S3-3
    case 'meeting':
      {
        const lang = resolveMeetingLang(s, langs.meetingLang)
        const line = lang ? slot(s, lang) : originalLine(s)
        return line ? [line] : []
      }
    case 'mine':
      {
        const line = slot(s, langs.myLang)
        return line ? [line] : []
      }
    case 'both': {
      // S3-1: 原文行→訳行の順。訳は {自分の言語, 相手の言語} のうち原文と異なるもの
      const targets = [langs.myLang, resolveMeetingLang(s, langs.meetingLang)].filter(
        (lang): lang is Lang => lang !== undefined
      )
      const unique = [...new Set(targets)].filter((l) => l !== s.lang)
      return [originalLine(s), ...unique.map((l) => slot(s, l)).filter((line): line is ViewLine => line !== null)]
    }
  }
}
