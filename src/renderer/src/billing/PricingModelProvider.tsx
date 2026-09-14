import { createContext, useContext, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { CURRENT_COMMERCIAL_PRICING_PREVIEW } from '@shared/commercialPricingPreview'
import { pricingModelView, tierFromProfilePlan, type PricingModelOverride, type PricingModelView } from '@shared/billing/pricingModel'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { formatJpy } from './format'

const defaultView = pricingModelView(CURRENT_COMMERCIAL_PRICING_PREVIEW, { tier: 'free', localUsedSecondsThisMonth: null, balanceJpy: null })
const PricingContext = createContext(defaultView)
const RefreshContext = createContext<(balanceJpy?: number | null) => void>(() => {})
export const usePricingRefresh = (): ((balanceJpy?: number | null) => void) => useContext(RefreshContext)
export const usePricingModel = (): PricingModelView => useContext(PricingContext)

/** One snapshot supplies the sidebar, account and nudge. No edition-specific pricing rules. */
export function PricingModelProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [view, setView] = useState(defaultView)
  const generation = useRef(0)
  const refresh = useCallback(async (balanceJpy?: number | null) => {
    const current = ++generation.current
    const api = window.cockpit
    const [overrideResult, authResult, quotaResult] = await Promise.allSettled([
      api?.pricingModelPreview?.(), api?.commercialAuth?.(),
      balanceJpy === undefined ? api?.commercialQuota?.() : { ok: true, value: { balanceJpy } }
    ])
    if (current !== generation.current) return
    const override: PricingModelOverride | null = overrideResult.status === 'fulfilled' ? overrideResult.value ?? null : null
    const auth = authResult.status === 'fulfilled' ? authResult.value as { ok?: boolean; value?: { signedIn?: boolean; profile?: { plan?: string | null } } } | undefined : undefined
    const quota = quotaResult.status === 'fulfilled' ? quotaResult.value as { ok?: boolean; value?: { balanceJpy?: number } } | undefined : undefined
    const preview = CURRENT_COMMERCIAL_PRICING_PREVIEW
    setView(pricingModelView(preview && override?.model ? { ...preview, pricingModel: { ...preview.pricingModel, active: override.model } } : preview, {
      tier: override?.tier ?? tierFromProfilePlan(auth?.ok && auth.value?.signedIn ? auth.value.profile?.plan ?? null : null),
      localUsedSecondsThisMonth: override?.localUsedSecondsThisMonth ?? null,
      balanceJpy: auth?.ok && auth.value?.signedIn && quota?.ok ? quota.value?.balanceJpy ?? null : null
    }))
  }, [])
  useEffect(() => {
    void refresh()
    return () => { generation.current++ }
  }, [refresh])
  return <RefreshContext.Provider value={refresh}><PricingContext.Provider value={view}>{children}</PricingContext.Provider></RefreshContext.Provider>
}

export function ProfileMeters({ meters }: { meters?: PricingModelView['profileMeters'] }): React.JSX.Element | null {
  const shared = usePricingModel().profileMeters
  const value = meters === undefined ? shared : meters
  const { text: t, locale } = useUiLanguage()
  if (!value) return null
  const number = (n: number) => n.toLocaleString(locale, { maximumFractionDigits: 1 })
  const { local, cloud } = value
  return <div data-profile-meters className="profile-meters">
    <div>
      <p>{local.limitHours === null ? t('端末内 無制限', 'On-device unlimited')
        : local.usedHours === null ? t('端末内 月{0}時間まで', 'On-device up to {0} h/month', { 0: number(local.limitHours) })
        : t('端末内 今月 {0} / {1} 時間', 'On-device this month {0} / {1} h', { 0: number(local.usedHours), 1: number(local.limitHours) })}{local.resetDay !== null && t('（毎月{0}日に戻ります）', ' (Resets on day {0} each month)', { 0: local.resetDay })}</p>
      {local.usedHours !== null && local.limitHours !== null && <progress aria-label={t('端末内', 'On-device')} value={local.usedHours} max={local.limitHours} />}
    </div>
    <p>{cloud ? t('クラウド 残高 {0}（約{1}時間）', 'Cloud balance {0} (about {1} h)', { 0: formatJpy(cloud.balanceJpy, locale).visual, 1: number(cloud.hours) })
      : t('クラウド 残高を確認しています', 'Checking cloud balance')}</p>
  </div>
}
