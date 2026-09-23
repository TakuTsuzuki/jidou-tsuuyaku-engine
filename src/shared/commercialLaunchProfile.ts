import type { DedicatedCommercialRunwaySnapshot } from './billing/tokenBilling'

export const COMMERCIAL_LAUNCH_MODES = ['listen', 'consecutive', 'simul'] as const
export type CommercialLaunchMode = (typeof COMMERCIAL_LAUNCH_MODES)[number]

export const COMMERCIAL_PRIMARY_PACK = Object.freeze({
  amountJpy: 1_000,
  creditSen: 100_000,
  creditExpiresInDays: 180 as const
})

export type CommercialRunwaySnapshot = LegacyCommercialRunwaySnapshot | DedicatedCommercialRunwaySnapshot

export interface LegacyCommercialRunwaySnapshot {
  readonly billingProfile?: undefined
  readonly rateCardVersion: string
  readonly inputWindowSeconds: number
  readonly refillIntervalSeconds: number
  readonly responseHolds: number
  readonly maxTransferRealtimeMultiplier: 4
  readonly warningThresholds: {
    readonly preSessionMinutes: 90
    readonly inSessionMinutes: readonly [20, 10, 5]
    readonly purchasePrompt: {
      readonly remainingMinutes: readonly [10]
      readonly onExhaustion: true
    }
  }
}

export const COMMERCIAL_LAUNCH_PROFILE = Object.freeze({
  launchStage: 'paid-invite-closed-beta',
  market: 'japan-domestic',
  customerSegment: 'individual-b2c',
  currency: 'jpy',
  billingModel: 'one-time-prepaid-credit-usage-debit',
  subscription: false,
  autoTopUp: false,
  betaAdmission: {
    configurable: true,
    defaultAccountCap: 10,
    permanentProductMaximum: false,
    missingOrInvalidConfigResult: 'blocked'
  },
  support: {
    intake: 'bot-first-24x7-ticket-creation',
    humanServiceWindow: 'japan-business-weekdays-10:00-18:00',
    criticalInitialResponseObjectiveHours: 24,
    botMutationAuthorities: { refund: false, credit: false, account: false }
  },
  modes: COMMERCIAL_LAUNCH_MODES
} as const)

export function hasExactCommercialLaunchModes(value: unknown): value is Record<CommercialLaunchMode, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const keys = Object.keys(value).sort()
  return keys.length === COMMERCIAL_LAUNCH_MODES.length &&
    [...COMMERCIAL_LAUNCH_MODES].sort().every((mode, index) => keys[index] === mode)
}
