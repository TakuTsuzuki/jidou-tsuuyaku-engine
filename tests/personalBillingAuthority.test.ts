import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import presentation from '../src/shared/billing/personal-billing-presentation.json'
import sourceCatalog from '../src/shared/billing/personal-billing-source-catalog.json'
import {
  PersonalBillingAuthority,
  validatePersonalBillingAuthority
} from '../src/main/personal/billingAuthority'

describe('T103 Personal main billing presentation authority', () => {
  it('actual source artifact hash/90日/4 kind+version+body hashをmainで検証する', () => {
    const valid = validatePersonalBillingAuthority(presentation, sourceCatalog, new Date('2026-08-21T00:00:00Z'))
    expect(valid.legalDocuments).toHaveLength(4)
    expect(new Set(valid.legalDocuments.map((document) => document.kind))).toEqual(new Set([
      'commercial_transactions', 'terms', 'privacy', 'refund_policy'
    ]))
    expect(() => validatePersonalBillingAuthority(
      { ...presentation, source_catalog_sha256: '0'.repeat(64) }, sourceCatalog, new Date('2026-08-21T00:00:00Z')
    )).toThrow('personal_billing_artifact_hash_mismatch')
    expect(() => validatePersonalBillingAuthority(
      presentation, sourceCatalog, new Date('2026-11-18T00:00:00.001Z')
    )).toThrow('expired_personal_billing_presentation')
  })

  it('typed kind/versionの4文書だけをlocal artifactとして開きarbitrary href/network/Commercial IPCを受け取らない', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-personal-legal-'))
    const openPath = vi.fn().mockResolvedValue('')
    try {
      const authority = new PersonalBillingAuthority({
        artifactDirectory: dir,
        openPath,
        now: () => new Date('2026-08-21T00:00:00Z')
      })
      for (const document of presentation.legal_documents) {
        await expect(authority.openLegalDocument(document.kind, document.version)).resolves.toBe(true)
      }
      expect(openPath).toHaveBeenCalledTimes(4)
      await expect(authority.openLegalDocument('https://attacker.invalid' as never, '2026-08-20')).resolves.toBe(false)
      await expect(authority.openLegalDocument('terms', 'wrong')).resolves.toBe(false)
      expect(openPath).toHaveBeenCalledTimes(4)
      expect(JSON.stringify(openPath.mock.calls)).not.toMatch(/https?:|commercial:/u)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
