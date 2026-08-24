import presentationFixture from '../../../shared/billing/personal-billing-presentation.json'

import type { BillingEditionResult, ConsentDocument, MoneySnapshot, PriceSnapshot } from '../billing/types'

export const PERSONAL_REFERENCE_NOTICE = '参考表示。Personal版ではこのチャージを実行しません。'

export const PERSONAL_UNSUPPORTED_NOTICE =
  'Personal版では自動通訳くん内のチャージは実行されません。クラウド利用料は設定したproviderから直接請求されます。Commercial版ではこの画面からチャージできます。'

const PRESENTATION_LIFETIME_MS = 90 * 86_400_000
const SHA256 = /^[0-9a-f]{64}$/u
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u
const LEGAL_KINDS = new Set<ConsentDocument['kind']>([
  'commercial_transactions',
  'terms',
  'privacy',
  'refund_policy'
])

export interface PersonalBillingPresentation {
  schema_version: 1
  source_catalog_version: string
  source_catalog_sha256: string
  generated_at: string
  expires_at: string
  reference_only: true
  reference_notice: typeof PERSONAL_REFERENCE_NOTICE
  provider_billing_label: string
  display_metadata: {
    amount_jpy: number
    currency: 'JPY'
    credit_sen: number
    credit_expires_in_days: 180
    recurring: false
    tax_treatment: 'tax_included' | 'tax_excluded' | 'tax_exempt'
    estimated_seconds_by_mode: Record<'listen' | 'consecutive' | 'simul', number>
    estimate_computed_at: string
  }
  legal_documents: readonly ConsentDocument[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isInstant(value: unknown): value is string {
  return typeof value === 'string' && INSTANT.test(value) && Number.isFinite(Date.parse(value))
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function invalid(): never {
  throw new Error('invalid_personal_billing_presentation')
}

export function parsePersonalBillingPresentation(
  value: unknown,
  now: Date = new Date()
): PersonalBillingPresentation {
  if (!isRecord(value) ||
    value.schema_version !== 1 ||
    !isNonEmpty(value.source_catalog_version) ||
    typeof value.source_catalog_sha256 !== 'string' ||
    !SHA256.test(value.source_catalog_sha256) ||
    !isInstant(value.generated_at) ||
    !isInstant(value.expires_at) ||
    value.reference_only !== true ||
    value.reference_notice !== PERSONAL_REFERENCE_NOTICE ||
    !isNonEmpty(value.provider_billing_label) ||
    !isRecord(value.display_metadata) ||
    !isNonNegativeInteger(value.display_metadata.amount_jpy) ||
    value.display_metadata.currency !== 'JPY' ||
    !isNonNegativeInteger(value.display_metadata.credit_sen) ||
    value.display_metadata.credit_expires_in_days !== 180 ||
    value.display_metadata.recurring !== false ||
    !['tax_included', 'tax_excluded', 'tax_exempt'].includes(String(value.display_metadata.tax_treatment)) ||
    !isRecord(value.display_metadata.estimated_seconds_by_mode) ||
    !['listen', 'consecutive', 'simul'].every((mode) =>
      isNonNegativeInteger((value.display_metadata as Record<string, unknown>).estimated_seconds_by_mode &&
        ((value.display_metadata as Record<string, unknown>).estimated_seconds_by_mode as Record<string, unknown>)[mode])) ||
    !isInstant(value.display_metadata.estimate_computed_at) ||
    !Array.isArray(value.legal_documents) ||
    value.legal_documents.length !== LEGAL_KINDS.size) {
    invalid()
  }

  const generatedAt = Date.parse(value.generated_at)
  const expiresAt = Date.parse(value.expires_at)
  if (expiresAt - generatedAt !== PRESENTATION_LIFETIME_MS) invalid()
  if (!Number.isFinite(now.getTime()) || now.getTime() > expiresAt) {
    throw new Error('expired_personal_billing_presentation')
  }

  const legalDocuments: ConsentDocument[] = []
  const seenKinds = new Set<ConsentDocument['kind']>()
  for (const document of value.legal_documents) {
    if (!isRecord(document) ||
      typeof document.kind !== 'string' ||
      !LEGAL_KINDS.has(document.kind as ConsentDocument['kind']) ||
      seenKinds.has(document.kind as ConsentDocument['kind']) ||
      !isNonEmpty(document.version) ||
      typeof document.sha256 !== 'string' ||
      !SHA256.test(document.sha256)) {
      invalid()
    }
    const kind = document.kind as ConsentDocument['kind']
    seenKinds.add(kind)
    legalDocuments.push({ kind, version: document.version, sha256: document.sha256 })
  }
  if (seenKinds.size !== LEGAL_KINDS.size) invalid()

  return {
    schema_version: 1,
    source_catalog_version: value.source_catalog_version,
    source_catalog_sha256: value.source_catalog_sha256,
    generated_at: value.generated_at,
    expires_at: value.expires_at,
    reference_only: true,
    reference_notice: PERSONAL_REFERENCE_NOTICE,
    provider_billing_label: value.provider_billing_label,
    display_metadata: {
      amount_jpy: value.display_metadata.amount_jpy,
      currency: 'JPY',
      credit_sen: value.display_metadata.credit_sen,
      credit_expires_in_days: 180,
      recurring: false,
      tax_treatment: value.display_metadata.tax_treatment as PersonalBillingPresentation['display_metadata']['tax_treatment'],
      estimated_seconds_by_mode: value.display_metadata.estimated_seconds_by_mode as Record<'listen' | 'consecutive' | 'simul', number>,
      estimate_computed_at: value.display_metadata.estimate_computed_at
    },
    legal_documents: legalDocuments
  }
}

export interface PersonalBillingGateway {
  loadSnapshot(): Promise<MoneySnapshot>
  beginPurchase(): Promise<BillingEditionResult>
}

export function personalPriceSnapshot(presentation: PersonalBillingPresentation): PriceSnapshot {
  return {
    kind: 'personal_reference_pack',
    referenceOnly: true,
    amountJpy: presentation.display_metadata.amount_jpy,
    creditSen: presentation.display_metadata.credit_sen,
    creditExpiresInDays: presentation.display_metadata.credit_expires_in_days,
    recurring: presentation.display_metadata.recurring,
    taxTreatment: presentation.display_metadata.tax_treatment,
    estimatedSecondsByMode: presentation.display_metadata.estimated_seconds_by_mode,
    estimateComputedAt: presentation.display_metadata.estimate_computed_at
  }
}

/** Personal has no network, shell, Commercial IPC, or purchase capability. */
export function createPersonalBillingGateway(): PersonalBillingGateway {
  return {
    async loadSnapshot(): Promise<MoneySnapshot> {
      const presentation = parsePersonalBillingPresentation(presentationFixture)
      return {
        kind: 'personal_direct_billing',
        balance: 'not_applicable',
        providerBillingLabel: presentation.provider_billing_label
      }
    },
    async beginPurchase(): Promise<BillingEditionResult> {
      return { kind: 'unsupported_in_personal' }
    }
  }
}
