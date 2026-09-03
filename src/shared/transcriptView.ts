import {
  DEFAULT_TRANSCRIPT_DISPLAY,
  type Lang,
  type ListenLang,
  type TranscriptDisplayFormat,
  type TranscriptDisplayPreferences,
  type TranscriptSegment,
  type TranscriptSpeakerFilter
} from './types'

/**
 * 発言ログ1セグメントの表示行(S3系仕様の純ロジック。UIはこれを描画するだけ)。
 * 表示形式と発話者filterを別の軸にし、言語選択とも分離する。
 */
export interface ViewLine {
  /** 表示スロットの言語。'unknown'=検出不能の原文 */
  lang: Lang | 'unknown'
  /** null = 訳が未着(プレースホルダを描画する。原文の複製は禁止 = S3-2) */
  text: string | null
  isOriginal: boolean
  /** S44-1: 速報(暫定)訳=確定前で書き換わりうる。UIはスタイルで区別する */
  provisional?: boolean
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
  const state = s.translationStates?.[lang]
  if (translated !== undefined) {
    // S44-1: done以前(速報・清書ストリーム中・再訳待ち)は暫定として描画する
    return state !== undefined && state !== 'done'
      ? { lang, text: translated, isOriginal: false, provisional: true }
      : { lang, text: translated, isOriginal: false }
  }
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

/** 保存値と旧設定ファイルの境界で表示設定を正規化する。 */
export function normalizeTranscriptDisplay(value: unknown): TranscriptDisplayPreferences {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ...DEFAULT_TRANSCRIPT_DISPLAY }
  }
  const record = value as Record<string, unknown>
  const format = record.format === 'translated_with_original' || record.format === 'original'
    ? record.format
    : DEFAULT_TRANSCRIPT_DISPLAY.format
  const speakers = record.speakers === 'both' || record.speakers === 'remote' || record.speakers === 'me'
    ? record.speakers
    : DEFAULT_TRANSCRIPT_DISPLAY.speakers
  return { format, speakers }
}

/** 議事録データは両laneのまま保持し、表示射影だけを純関数で絞る。 */
export function filterTranscriptSegments(
  segments: readonly TranscriptSegment[],
  speakers: TranscriptSpeakerFilter
): TranscriptSegment[] {
  if (speakers === 'both') return [...segments]
  return segments.filter((segment) =>
    speakers === 'me' ? segment.speaker === 'me' : segment.speaker !== 'me'
  )
}

/** 発話の相手laneに届ける訳語を解決する。 */
function translationDisplayLang(s: TranscriptSegment, langs: ViewLangs): Lang | undefined {
  return s.speaker === 'me' ? resolveMeetingLang(s, langs.meetingLang) : langs.myLang
}

/** セグメント×表示形式 → 表示行(docs/SPECS.md S3 v3)。 */
export function transcriptLines(
  s: TranscriptSegment,
  format: TranscriptDisplayFormat,
  langs: ViewLangs
): ViewLine[] {
  const original = originalLine(s)
  if (format === 'original') return [original]

  const target = translationDisplayLang(s, langs)
  if (!target || target === s.lang) return [original]
  const translated = slot(s, target)
  if (!translated) return [original]
  // partialは未着プレースホルダを出さず、到着済みの暫定訳だけを出す。
  if (!s.isFinal && translated.text === null) return [original]
  return [translated, original]
}
