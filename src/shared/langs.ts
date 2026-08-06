import type { Lang, ListenLang } from './types'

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
 * S2-1: 翻訳ターゲットの決定。日英併記のため原文言語以外の {ja, en} ∪ {myLang} を全生成する。
 * 原文言語が不明('auto'等)の場合は ja/en(∪myLang)すべて。
 */
export function translationTargets(segLang: ListenLang | undefined, myLang: Lang): Lang[] {
  const targets: Lang[] = []
  for (const l of ['ja', 'en', myLang] as Lang[]) {
    if (!targets.includes(l) && l !== segLang) targets.push(l)
  }
  return targets
}
