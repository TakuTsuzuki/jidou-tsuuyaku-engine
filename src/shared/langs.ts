import type { Lang, ListenLang } from './types'
import { isNoiseText } from './segmentMerge'

export interface SttGateInput {
  speaker: 'me' | 'remote'
  isFinal: boolean
  text: string
  /** whisperの生の言語判定値 */
  lang: string | undefined
}

/** S1-6: Listenが受け入れるwave-4認識言語かを判定する型ガード。 */
export function isSupportedLang(lang: string | undefined): lang is Lang {
  return lang === 'ja' || lang === 'en' || lang === 'zh' || lang === 'ko'
}

/** S1-4: whisper-serverのlanguage応答(コード or 英語名)を対応言語コードへ正規化 */
export function normalizeLang(raw?: string): Lang | undefined {
  switch ((raw ?? '').toLowerCase()) {
    case 'ja':
    case 'japanese':
      return 'ja'
    case 'en':
    case 'english':
      return 'en'
    case 'zh':
    case 'chinese':
    case 'mandarin':
      return 'zh'
    case 'ko':
    case 'korean':
      return 'ko'
    default:
      return undefined
  }
}

/**
 * Realtime auto transcription may omit language metadata.  Use a conservative
 * script fallback so Japanese is not sent to a Japanese translator and shown
 * as a fake paraphrase.  Ambiguous punctuation/numbers remain unknown.
 */
export function inferSupportedLang(text: string): Lang | undefined {
  if (/[\u3040-\u30ff]/u.test(text)) return 'ja'
  if (/\p{Script=Han}/u.test(text)) return 'zh'
  if (/\p{Script=Hangul}/u.test(text)) return 'ko'
  if (
    /[A-Za-z]/u.test(text) &&
    !/[\u3040-\u30ff\p{Script=Han}\p{Script=Hangul}]/u.test(text)
  ) return 'en'
  return undefined
}

/**
 * S2-1(v2): 翻訳ターゲットの決定(一般化)。併記ビュー(S3 v2)に合わせ、
 * {自分の言語} ∪ {相手の言語(auto時はなし)} から原文言語を除いたものを生成する。
 * 旧仕様の {ja,en} 固定は廃止(相手=中文のとき中文訳が生成されない実地バグの原因)。
 */
export function translationTargets(
  segLang: ListenLang | undefined,
  myLang: Lang,
  meetingLang?: Lang
): Lang[] {
  const targets: Lang[] = []
  for (const l of [myLang, meetingLang]) {
    if (l && !targets.includes(l) && l !== segLang) targets.push(l)
  }
  return targets
}

/** S1-8(v2): partial/final共通のSTTゲート。accept以外は表示・翻訳・議事録へ出さない。 */
export function gateSttEvent(
  e: SttGateInput,
  myLang: Lang,
  meetingLang: ListenLang
): 'accept' | 'drop' {
  if (e.isFinal && isNoiseText(e.text)) return 'drop'
  if (e.lang === undefined) return 'accept'

  const normalized = normalizeLang(e.lang)
  if (e.speaker === 'remote') {
    return meetingLang === 'auto' && !normalized ? 'drop' : 'accept'
  }

  if (!normalized) return 'drop'
  if (meetingLang === 'auto') return 'accept'
  return normalized === myLang || normalized === meetingLang ? 'accept' : 'drop'
}

/** S11-2: 既に生成済みの訳を除いた、追加生成が必要なターゲット */
export function missingTranslationTargets(
  targets: Lang[],
  existing?: Partial<Record<Lang, string>>
): Lang[] {
  return targets.filter((t) => existing?.[t] === undefined)
}
