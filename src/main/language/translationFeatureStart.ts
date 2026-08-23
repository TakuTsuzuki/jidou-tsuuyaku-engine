import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import type {
  LanguageMode,
  LanguagePair as RuntimeLanguagePair,
  RunnableCapabilitySelection
} from '@shared/languageProfile'
import {
  resolveTranslationFeatureAvailability,
  type TranslationFeature,
  type TranslationFeatureAvailability,
  type TranslationFeatureContext,
  type TranslationPath
} from './translationFeatureAvailability'

export interface TranslationFeatureStartDependencies {
  preferences(): LanguagePreferencesSnapshot
  path(): TranslationPath
  select(
    pair: RuntimeLanguagePair,
    mode: LanguageMode
  ): RunnableCapabilitySelection | null
  context(input: {
    readonly feature: TranslationFeature
    readonly pair: RuntimeLanguagePair | null
    readonly path: TranslationPath
    readonly hasPairCapability: boolean
  }): Promise<TranslationFeatureContext>
  authorize(selection: RunnableCapabilitySelection): Promise<void>
  announce(result: Exclude<TranslationFeatureAvailability, { available: true }>): void
}

/**
 * LF-15 production composition. This owner has no recording Start dependency:
 * it is invoked only immediately before a translation feature action.
 */
export async function prepareTranslationFeatureStart(
  feature: TranslationFeature,
  dependencies: TranslationFeatureStartDependencies
): Promise<TranslationFeatureAvailability> {
  const snapshot = dependencies.preferences()
  const requestedPath = dependencies.path()
  const stored = snapshot.preferences
  // S46: 同一言語ペアはcapability選択の対象外(availability側がsame_language_pairで案内)
  const pair = stored.otherLanguage === null || stored.otherLanguage === stored.selfLanguage
    ? null
    : {
        myLanguage: stored.selfLanguage,
        meetingLanguage: stored.otherLanguage
      }
  let selection: RunnableCapabilitySelection | null = null
  if (snapshot.hydration === 'ready' && pair) {
    try {
      selection = dependencies.select(pair, feature)
    } catch {
      selection = null
    }
  }
  // The static capability selection is authoritative. A cloud preference may
  // legally resolve to local fallback, which must receive local readiness/model guards.
  const path: TranslationPath = selection
    ? selection.displayPath === 'local' ? 'local' : 'cloud'
    : requestedPath
  const context = await dependencies.context({
    feature,
    pair,
    path,
    hasPairCapability: selection !== null
  })
  const availability = resolveTranslationFeatureAvailability(
    feature,
    { selfLanguage: stored.selfLanguage, otherLanguage: stored.otherLanguage },
    {
      ...context,
      path,
      hasPairCapability: selection !== null,
      preferencesReadable: snapshot.hydration === 'ready'
    }
  )
  if (!availability.available) {
    dependencies.announce(availability)
    return availability
  }
  if (!selection) throw new Error('translation_feature_selection_missing')
  await dependencies.authorize(selection)
  return availability
}
