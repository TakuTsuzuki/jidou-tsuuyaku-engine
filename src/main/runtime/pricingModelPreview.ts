/** S71: short-circuit before reading override env in production, including packaged test runs. */
export function readPricingModelPreview(enabled: boolean, env: NodeJS.ProcessEnv): import('@shared/billing/pricingModel').PricingModelOverride | null {
  if (!enabled) return null
  const model = env.JIDO_E2E_PRICING_MODEL
  const tier = env.JIDO_E2E_PRICING_TIER
  const rawUsed = env.JIDO_E2E_LOCAL_USED_SECONDS
  const used = rawUsed === undefined || rawUsed.trim() === '' ? NaN : Number(rawUsed)
  return {
    ...(model === 'doors' || model === 'tiers' ? { model } : {}),
    ...(tier === 'free' || tier === 'basic' || tier === 'pro' ? { tier } : {}),
    ...(Number.isFinite(used) && used >= 0 ? { localUsedSecondsThisMonth: used } : {})
  }
}
