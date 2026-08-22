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

export interface PersonalBillingAuthoritySnapshot {
  legalDocuments: readonly AuthorityLegalDocument[]
}

const LEGAL_KINDS = new Set<PersonalLegalKind>([
  'commercial_transactions', 'terms', 'privacy', 'refund_policy'
])
const PRESENTATION_LIFETIME_MS = 90 * 86_400_000

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export function validatePersonalBillingAuthority(
  presentation: unknown,
  sourceCatalog: unknown,
  now = new Date()
): PersonalBillingAuthoritySnapshot {
  if (!record(presentation) || !record(sourceCatalog) ||
    presentation.schema_version !== 1 || sourceCatalog.schema_version !== 1 ||
    typeof presentation.source_catalog_version !== 'string' ||
    presentation.source_catalog_version !== sourceCatalog.catalog_version ||
    typeof presentation.source_catalog_sha256 !== 'string' ||
    presentation.source_catalog_sha256 !== sha256(JSON.stringify(sourceCatalog))) {
    throw new Error('personal_billing_artifact_hash_mismatch')
  }
  const generatedAt = Date.parse(String(presentation.generated_at))
  const expiresAt = Date.parse(String(presentation.expires_at))
  if (!Number.isFinite(generatedAt) || !Number.isFinite(expiresAt) ||
    expiresAt - generatedAt !== PRESENTATION_LIFETIME_MS ||
    !Number.isFinite(now.getTime()) || now.getTime() > expiresAt) {
    throw new Error('expired_personal_billing_presentation')
  }
  if (presentation.reference_only !== true ||
    JSON.stringify(presentation.display_metadata) !== JSON.stringify(sourceCatalog.display_metadata) ||
    !Array.isArray(presentation.legal_documents) || presentation.legal_documents.length !== 4 ||
    !Array.isArray(sourceCatalog.legal_documents) || sourceCatalog.legal_documents.length !== 4) {
    throw new Error('invalid_personal_billing_artifact')
  }
  const sourceByKind = new Map<string, Record<string, unknown>>()
  for (const value of sourceCatalog.legal_documents) {
    if (!record(value) || typeof value.kind !== 'string' || sourceByKind.has(value.kind)) {
      throw new Error('invalid_personal_billing_artifact')
    }
    sourceByKind.set(value.kind, value)
  }
  const legalDocuments: AuthorityLegalDocument[] = []
  const seen = new Set<string>()
  for (const value of presentation.legal_documents) {
    if (!record(value) || typeof value.kind !== 'string' ||
      !LEGAL_KINDS.has(value.kind as PersonalLegalKind) || seen.has(value.kind) ||
      typeof value.version !== 'string' || typeof value.sha256 !== 'string') {
      throw new Error('invalid_personal_billing_artifact')
    }
    const source = sourceByKind.get(value.kind)
    if (!source || source.version !== value.version || typeof source.body !== 'string' ||
      sha256(source.body) !== value.sha256) {
      throw new Error('personal_billing_artifact_hash_mismatch')
    }
    seen.add(value.kind)
    legalDocuments.push({
      kind: value.kind as PersonalLegalKind,
      version: value.version,
      sha256: value.sha256,
      body: source.body
    })
  }
  if (seen.size !== LEGAL_KINDS.size) throw new Error('invalid_personal_billing_artifact')
  return { legalDocuments }
}

export class PersonalBillingAuthority {
  private readonly artifactDirectory: string
  private readonly openPath: (path: string) => Promise<string>
  private readonly now: () => Date

  constructor(dependencies: {
    artifactDirectory: string
    openPath(path: string): Promise<string>
    now?: () => Date
  }) {
    this.artifactDirectory = dependencies.artifactDirectory
    this.openPath = dependencies.openPath
    this.now = dependencies.now ?? (() => new Date())
    validatePersonalBillingAuthority(presentationFixture, sourceCatalogFixture, this.now())
  }

  async openLegalDocument(kind: PersonalLegalKind, version: string): Promise<boolean> {
    if (!LEGAL_KINDS.has(kind)) return false
    const snapshot = validatePersonalBillingAuthority(presentationFixture, sourceCatalogFixture, this.now())
    const document = snapshot.legalDocuments.find((candidate) =>
      candidate.kind === kind && candidate.version === version)
    if (!document || sha256(document.body) !== document.sha256) return false
    const path = join(this.artifactDirectory, `${document.kind}-${document.sha256}.html`)
    if (!this.writeArtifact(path, document.body)) return false
    return await this.openPath(path) === ''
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
