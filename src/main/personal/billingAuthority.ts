import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'

import presentationFixture from '../../shared/billing/personal-billing-presentation.json'
import sourceCatalogFixture from '../../shared/billing/personal-billing-source-catalog.json'

export type PersonalLegalKind = 'commercial_transactions' | 'terms' | 'privacy' | 'refund_policy'

interface AuthorityLegalDocument {
  kind: PersonalLegalKind
  version: string
  sha256: string
  body: string
}

export type PersonalBillingAuthorityStaleReason =
  | 'personal_billing_artifact_hash_mismatch'
  | 'expired_personal_billing_presentation'
  | 'invalid_personal_billing_artifact'

export interface PersonalBillingAuthoritySnapshot {
  stale: boolean
  reason: PersonalBillingAuthorityStaleReason | null
  legalDocuments: readonly AuthorityLegalDocument[]
}

export interface PersonalLegalOpenResult {
  opened: boolean
  userMessage: string | null
}

const LEGAL_KINDS = new Set<PersonalLegalKind>([
  'commercial_transactions', 'terms', 'privacy', 'refund_policy'
])
const PRESENTATION_LIFETIME_MS = 90 * 86_400_000
const EXPIRED_UPDATE_MESSAGE =
  '料金・法的文書の参考情報の期限が切れています。アプリを最新版に更新して、最新情報を確認してください。'
const INVALID_UPDATE_MESSAGE =
  '料金・法的文書の参考情報を確認できません。アプリを最新版に更新して、もう一度お試しください。'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function jsonSha256(value: unknown): string | null {
  try {
    const serialized = JSON.stringify(value)
    return typeof serialized === 'string' ? sha256(serialized) : null
  } catch {
    return null
  }
}

function jsonEqual(left: unknown, right: unknown): boolean {
  try {
    return JSON.stringify(left) === JSON.stringify(right)
  } catch {
    return false
  }
}

function validatedLegalDocuments(
  presentation: unknown,
  sourceCatalog: unknown
): {
    legalDocuments: AuthorityLegalDocument[]
    invalid: boolean
    hashMismatch: boolean
  } {
  // Presentation freshness governs reference prices, while each legal document can be
  // independently retained only when its fixed kind/version/body digest still binds.
  if (!record(presentation) || !record(sourceCatalog) ||
    presentation.schema_version !== 1 || sourceCatalog.schema_version !== 1 ||
    !Array.isArray(presentation.legal_documents) ||
    !Array.isArray(sourceCatalog.legal_documents)) {
    return { legalDocuments: [], invalid: true, hashMismatch: false }
  }

  let invalid = presentation.legal_documents.length !== LEGAL_KINDS.size ||
    sourceCatalog.legal_documents.length !== LEGAL_KINDS.size
  let hashMismatch = false
  const sourceByKind = new Map<PersonalLegalKind, Record<string, unknown>>()
  const duplicateSourceKinds = new Set<PersonalLegalKind>()
  for (const value of sourceCatalog.legal_documents) {
    if (!record(value) || typeof value.kind !== 'string' ||
      !LEGAL_KINDS.has(value.kind as PersonalLegalKind) ||
      typeof value.version !== 'string' || typeof value.body !== 'string') {
      invalid = true
      continue
    }
    const kind = value.kind as PersonalLegalKind
    if (sourceByKind.has(kind)) {
      invalid = true
      duplicateSourceKinds.add(kind)
      sourceByKind.delete(kind)
      continue
    }
    if (!duplicateSourceKinds.has(kind)) sourceByKind.set(kind, value)
  }

  const legalDocuments: AuthorityLegalDocument[] = []
  const seen = new Set<PersonalLegalKind>()
  for (const value of presentation.legal_documents) {
    if (!record(value) || typeof value.kind !== 'string' ||
      !LEGAL_KINDS.has(value.kind as PersonalLegalKind) ||
      typeof value.version !== 'string' || typeof value.sha256 !== 'string') {
      invalid = true
      continue
    }
    const kind = value.kind as PersonalLegalKind
    if (seen.has(kind)) {
      invalid = true
      continue
    }
    seen.add(kind)
    const source = sourceByKind.get(kind)
    if (!source || source.version !== value.version || typeof source.body !== 'string' ||
      sha256(source.body) !== value.sha256) {
      hashMismatch = true
      continue
    }
    legalDocuments.push({
      kind,
      version: value.version,
      sha256: value.sha256,
      body: source.body
    })
  }
  if (seen.size !== LEGAL_KINDS.size || sourceByKind.size !== LEGAL_KINDS.size) invalid = true
  return { legalDocuments, invalid, hashMismatch }
}

export function validatePersonalBillingAuthority(
  presentation: unknown,
  sourceCatalog: unknown,
  now = new Date()
): PersonalBillingAuthoritySnapshot {
  const legal = validatedLegalDocuments(presentation, sourceCatalog)
  if (!record(presentation) || !record(sourceCatalog)) {
    return {
      stale: true,
      reason: 'personal_billing_artifact_hash_mismatch',
      legalDocuments: legal.legalDocuments
    }
  }
  let reason: PersonalBillingAuthorityStaleReason | null = null
  if (presentation.schema_version !== 1 || sourceCatalog.schema_version !== 1 ||
    typeof presentation.source_catalog_version !== 'string' ||
    presentation.source_catalog_version !== sourceCatalog.catalog_version ||
    typeof presentation.source_catalog_sha256 !== 'string' ||
    presentation.source_catalog_sha256 !== jsonSha256(sourceCatalog)) {
    reason = 'personal_billing_artifact_hash_mismatch'
  }
  if (reason === null) {
    const generatedAt = Date.parse(String(presentation.generated_at))
    const expiresAt = Date.parse(String(presentation.expires_at))
    if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) ||
      expiresAt - generatedAt !== PRESENTATION_LIFETIME_MS ||
      !Number.isFinite(now.getTime()) || now.getTime() > expiresAt) {
      reason = 'expired_personal_billing_presentation'
    }
  }
  if (reason === null && (presentation.reference_only !== true ||
    !jsonEqual(presentation.display_metadata, sourceCatalog.display_metadata) || legal.invalid)) {
    reason = 'invalid_personal_billing_artifact'
  }
  if (reason === null && legal.hashMismatch) {
    reason = 'personal_billing_artifact_hash_mismatch'
  }
  return { stale: reason !== null, reason, legalDocuments: legal.legalDocuments }
}

export class PersonalBillingAuthority {
  private readonly artifactDirectory: string
  private readonly openPath: (path: string) => Promise<string>
  private readonly now: () => Date
  private readonly initialSnapshot: PersonalBillingAuthoritySnapshot

  constructor(dependencies: {
    artifactDirectory: string
    openPath(path: string): Promise<string>
    now?: () => Date
  }) {
    this.artifactDirectory = dependencies.artifactDirectory
    this.openPath = dependencies.openPath
    this.now = dependencies.now ?? (() => new Date())
    this.initialSnapshot = validatePersonalBillingAuthority(
      presentationFixture,
      sourceCatalogFixture,
      this.now()
    )
  }

  snapshot(): PersonalBillingAuthoritySnapshot {
    return this.initialSnapshot
  }

  async openLegalDocument(kind: PersonalLegalKind, version: string): Promise<PersonalLegalOpenResult> {
    if (!LEGAL_KINDS.has(kind)) return { opened: false, userMessage: null }
    const snapshot = validatePersonalBillingAuthority(presentationFixture, sourceCatalogFixture, this.now())
    const userMessage = snapshot.reason === 'expired_personal_billing_presentation'
      ? EXPIRED_UPDATE_MESSAGE
      : snapshot.stale ? INVALID_UPDATE_MESSAGE : null
    const document = snapshot.legalDocuments.find((candidate) =>
      candidate.kind === kind && candidate.version === version)
    if (!document || sha256(document.body) !== document.sha256) {
      return { opened: false, userMessage }
    }
    const path = join(this.artifactDirectory, `${document.kind}-${document.sha256}.html`)
    if (!this.writeArtifact(path, document.body)) return { opened: false, userMessage }
    try {
      return { opened: await this.openPath(path) === '', userMessage }
    } catch {
      return { opened: false, userMessage }
    }
  }

  private writeArtifact(path: string, body: string): boolean {
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
    let file: number | null = null
    let directory: number | null = null
    try {
      mkdirSync(this.artifactDirectory, { recursive: true })
      file = openSync(temporary, 'wx', 0o600)
      writeFileSync(file, body, 'utf8')
      fsyncSync(file)
      closeSync(file)
      file = null
      renameSync(temporary, path)
      directory = openSync(this.artifactDirectory, 'r')
      fsyncSync(directory)
      closeSync(directory)
      directory = null
      return true
    } catch {
      return false
    } finally {
      if (file !== null) try { closeSync(file) } catch { /* already closed */ }
      if (directory !== null) try { closeSync(directory) } catch { /* already closed */ }
      try { unlinkSync(temporary) } catch { /* renamed or not created */ }
    }
  }
}
