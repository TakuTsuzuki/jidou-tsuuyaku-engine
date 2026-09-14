import { isSelectableLanguageId } from './coreLanguages'
/**
 * S69-1: which processing route a language pair takes, and the one sentence the UI says about it.
 * Owner rulings 2026-09-12: per pair, pick the rational route by the benchmark (fast / cheap / good);
 * on-device when it is good enough, Boost when on-device is poor; and say clearly in the UI which
 * pairs need Boost. Personal and Commercial use exactly this function (no edition branch).
 *
 * Inputs are facts, not policy: the language catalog says whether the local path is qualified for
 * the pair (`pair_capabilities[path=local].status`, fed by the T141 benchmark), the device probe
 * says whether Apple speech supports the partner language (LANGUAGE-COVERAGE tiers), and the
 * catalog says whether a cloud path exists at all.
 */
import type { UiLanguage } from './types'
import { uiText } from './uiLanguage'
import { LANGUAGE_CAPABILITIES } from './generated/languageCapabilities'
import { appleSpeechSupports, appleTranslationSupports } from './languageCoverage'

export interface PairRouteFacts {
  /** Catalog: local captions (Apple MT) qualified for this pair (release_available or better). */
  readonly localCaptionsQualified: boolean
  /** Device/catalog: Apple SpeechAnalyzer supports the partner language (any locale). */
  readonly appleSpeechSupported: boolean
  /** Catalog: a cloud path (direct or relay) is qualified for this pair. */
  readonly cloudQualified: boolean
}

export type PairRoute =
  /** Everything on-device; Boost adds interpretation and cloud minutes only. */
  | { readonly kind: 'local' }
  /** Captions on-device, but speech recognition falls back to Whisper; Boost upgrades recognition. */
  | { readonly kind: 'boost_enhances_speech' }
  /** No on-device translation for this pair; captions and translation need Boost. */
  | { readonly kind: 'boost_required' }
  /** Neither path is qualified: the pair cannot be offered. */
  | { readonly kind: 'unavailable' }

export function pairRoute(facts: PairRouteFacts): PairRoute {
  if (facts.localCaptionsQualified) {
    return facts.appleSpeechSupported ? { kind: 'local' } : { kind: 'boost_enhances_speech' }
  }
  return facts.cloudQualified ? { kind: 'boost_required' } : { kind: 'unavailable' }
}

export interface PairRoutePresentation {
  /** Suffix for a <select> option; empty for the plain on-device case. */
  readonly optionSuffix: string
  /** One sentence under the pair. Plain words, no provider names. */
  readonly sentence: string
  /** Whether the pair is selectable without Boost. */
  readonly selectable: boolean
}

/** The single projection (CORE-7): every surface reads this, none invents its own wording. */
export function pairRoutePresentation(route: PairRoute, language: UiLanguage): PairRoutePresentation {
  const t = uiText.bind(null, language)
  switch (route.kind) {
    case 'local':
      return { optionSuffix: '', sentence: t('この組み合わせはこのMacの中だけで動きます。', 'This pair runs entirely on this Mac.'), selectable: true }
    case 'boost_enhances_speech':
      return {
        optionSuffix: t('（Boostで聞き取り強化）', ' (Boost sharpens recognition)'),
        sentence: t('字幕と翻訳はこのMacの中で動きます。Boostをオンにすると、この言語の聞き取りがより正確になります。', 'Captions and translation run on this Mac. Turn on Boost to recognize this language more accurately.'),
        selectable: true
      }
    case 'boost_required':
      return {
        optionSuffix: t('（Boostで利用）', ' (with Boost)'),
        sentence: t('この言語はBoostで使えます。オンにすると、字幕・翻訳・通訳がすべて使えるようになります。', 'This language is available with Boost. Turn it on to unlock captions, translation, and interpretation.'),
        selectable: false
      }
    case 'unavailable':
      return { optionSuffix: t('（現在利用できません）', ' (currently unavailable)'), sentence: t('この組み合わせはまだ提供していません。', 'This pair is not offered yet.'), selectable: false }
  }
}

/**
 * Facts for the pair (other participant → me, the caption direction). On-device captions need Apple
 * translation on both sides (measured coverage); cloud needs a qualified direct or relay pair in the catalog.
 * Same language = no translation: always on-device.
 */
export function pairRouteFacts(otherLanguage: string, selfLanguage: string): PairRouteFacts {
  if (!isSelectableLanguageId(otherLanguage) || !isSelectableLanguageId(selfLanguage)) {
    return { localCaptionsQualified: false, appleSpeechSupported: false, cloudQualified: false }
  }
  if (otherLanguage === selfLanguage) return { localCaptionsQualified: true, appleSpeechSupported: appleSpeechSupports(otherLanguage), cloudQualified: true }
  const pairs = LANGUAGE_CAPABILITIES.pair_capabilities as readonly { source: string; target: string; mode: string; path: string; status: string }[]
  const cloudQualified = pairs.some((p) => p.source === otherLanguage && p.target === selfLanguage && p.mode === 'listen' &&
    (p.path === 'direct' || p.path === 'relay') && (p.status === 'release_available' || p.status === 'business_verified'))
  return {
    localCaptionsQualified: appleTranslationSupports(otherLanguage) && appleTranslationSupports(selfLanguage),
    appleSpeechSupported: appleSpeechSupports(otherLanguage),
    cloudQualified
  }
}

export function routeForPair(otherLanguage: string, selfLanguage: string): PairRoute {
  return pairRoute(pairRouteFacts(otherLanguage, selfLanguage))
}
