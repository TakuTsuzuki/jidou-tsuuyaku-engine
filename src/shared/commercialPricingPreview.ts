import projection from './commercial-pricing-preview.json'
import { parsePricingPresentationV2, type PricingPresentationV2 } from './billing/pricingPresentation'

/**
 * Presentation-only projection of root docs/business/pricing-policy.json (S68-5). Never a purchase
 * authority. `null` means the projection does not match the v2 contract: the surface shows
 * "price list unavailable" rather than a number that might be wrong.
 */
export const CURRENT_COMMERCIAL_PRICING_PREVIEW: PricingPresentationV2 | null = parsePricingPresentationV2(projection)
