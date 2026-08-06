import type { Lang, ListenLang } from './types'

/** S1-6: Listenが受け入れる認識言語(日英中)かを判定する型ガード。 */
export function isSupportedLang(lang: string | undefined): lang is Lang {
  return lang === 'ja' || lang === 'en' || lang === 'zh'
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
    default:
      return undefined
  }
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

/**
 * S1-8: meチャンネルの言語ゲート。検出言語がサポート外なら破棄し、
 * 相手言語が明示指定なら {自分の言語, 相手の言語} 以外の検出も破棄する
 * (ユーザーが絶対話さない言語での幻覚転写=アイスランド語等の実地バグ対策)。
 * 言語判定値がないfinal(短い発話等)は取りこぼし防止のため受理する。
 */
export function acceptMyLanguage(
  detected: string | undefined,
  myLang: Lang,
  meetingLang: ListenLang
): boolean {
  if (detected === undefined) return true
  const norm = isSupportedLang(detected) ? detected : normalizeLang(detected)
  if (!norm) return false
  if (meetingLang === 'auto') return true
  return norm === myLang || norm === meetingLang
}

/** S11-2: 既に生成済みの訳を除いた、追加生成が必要なターゲット */
export function missingTranslationTargets(
  targets: Lang[],
  existing?: Partial<Record<Lang, string>>
): Lang[] {
  return targets.filter((t) => existing?.[t] === undefined)
}
