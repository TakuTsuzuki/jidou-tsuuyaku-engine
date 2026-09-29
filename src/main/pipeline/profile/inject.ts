import { capProfile, estimateTokens, formatProfilePrompt } from './tokens'
import type { SpeakerProfile } from './types'
import type { Lang } from '@shared/types'
import { containsForeignScript } from '@shared/languageScripts'

/**
 * S2-11: 簡体字専用字(日本語の新字体と字形が異なるもののみ)。
 * 1字でも含む訳語はzhとみなす。かな無し漢字語(ja/zh共通字形)はja向けに保持される
 * (誤除外より誤保持を許す保守的判定)。
 */
const SIMPLIFIED_ONLY_CHARS =
  '传译设备频转语议队线记说话们个际东长门马书图继续处发变简确认进术电报块联纳级织组团应择项单实现时间题问请谢输错误试验户环拟战为务动优页释汉风乐习买卖'

const KANA_RE = /[ぁ-ゖァ-ヺー]/u
const HAN_RE = /\p{Script=Han}/u
const simplifiedRe = new RegExp(`[${SIMPLIFIED_ONLY_CHARS}]`, 'u')

/**
 * S2-11(R23): 訳語の文字体系がターゲット言語と両立するか。
 * 実地2026-08-08: 言語切替テストで用語集がzh訳語に汚染され、会話冒頭(文脈が空)の
 * ja訳が「必ず用語集の訳語を使う」指示に引きずられて中国語で出力された。
 * 用語集エントリは言語メタデータを持たないため、文字体系で保守的に判定する
 */
export function glossaryEntryMatchesTarget(translation: string, target: Lang): boolean {
  // D-8/CORE-5(監査 2026-09-29): 訳先の本文に無い文字体系を含む訳語は除外する(全言語。旧実装は ja/zh/en だけで、
  // ko・es 等へは日本語・中国語の訳語を「必ず使う用語」として混ぜていた)
  if (containsForeignScript(translation, target)) return false
  // ja: 漢字は共有なので、明確にzhと分かるもの(かな無し+簡体字専用字あり)を追加で除外する
  if (target === 'ja') return !(HAN_RE.test(translation) && !KANA_RE.test(translation) && simplifiedRe.test(translation))
  return true
}

/**
 * R14/V7: 蒸留済みプロファイルから、上限付きのプロンプト断片を作る。
 * targetLang指定時は用語集をターゲット言語と両立する訳語に絞る(S2-11)。
 */
export function profilePromptSection(
  p: SpeakerProfile,
  maxTokens: number,
  targetLang?: Lang
): string {
  const filtered = targetLang
    ? { ...p, glossary: p.glossary.filter((e) => glossaryEntryMatchesTarget(e.translation, targetLang)) }
    : p
  const section = formatProfilePrompt(capProfile(filtered, maxTokens))
  return estimateTokens(section) <= maxTokens ? section : ''
}
