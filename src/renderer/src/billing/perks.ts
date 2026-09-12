import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
import { featureUnlocked, type FeatureEntitlement } from '@shared/billing/flexiblePricing'
import type { PricingPerkPresentation } from '@shared/billing/pricingPresentation'
import { formatJpy } from './format'

export interface PerkView { readonly featureCode: string; readonly name: string; readonly unlocked: boolean; readonly detail: string }

/** S68-3: perks come from the pricing presentation; unlock state comes only from server entitlements. */
export function perkViews(
  perks: readonly PricingPerkPresentation[],
  entitlements: readonly FeatureEntitlement[],
  language: UiLanguage,
  locale: string
): PerkView[] {
  const t = uiText.bind(null, language)
  return perks.map((perk) => {
    const unlocked = featureUnlocked(entitlements, perk.featureCode)
    const name = perk.featureCode === 'owner_direct_contact' ? t('開発者へ直接連絡', 'Direct line to the developer') : perk.featureCode
    const detail = unlocked
      ? t('解錠済み。サポートから送ると開発者本人に届きます。', 'Unlocked. Support messages reach the developer directly.')
      : t('累計{0}以上のご支援で解錠します。', 'Unlocks after {0} in cumulative payments.', { 0: formatJpy(perk.thresholdCumulativePaidJpy, locale).visual })
    return { featureCode: perk.featureCode, name, unlocked, detail }
  })
}
