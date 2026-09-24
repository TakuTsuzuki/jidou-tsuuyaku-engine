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

describe('S37-3/T136 Personal main billing presentation authority', () => {
  it('actual source artifact hash/90日/4 kind+version+body hashをmainで検証する', () => {
    const valid = validatePersonalBillingAuthority(presentation, sourceCatalog, new Date('2026-08-21T00:00:00Z'))
    expect(valid).toMatchObject({ stale: false, reason: null })
    expect(valid.legalDocuments).toHaveLength(4)
    expect(new Set(valid.legalDocuments.map((document) => document.kind))).toEqual(new Set([
      'commercial_transactions', 'terms', 'privacy', 'refund_policy'
    ]))
    expect(validatePersonalBillingAuthority(
      { ...presentation, source_catalog_sha256: '0'.repeat(64) }, sourceCatalog, new Date('2026-08-21T00:00:00Z')
    )).toMatchObject({ stale: true, reason: 'personal_billing_artifact_hash_mismatch' })
    expect(validatePersonalBillingAuthority(
      presentation, sourceCatalog, new Date('2026-11-18T00:00:00.001Z')
    )).toMatchObject({
      stale: true,
      reason: 'expired_personal_billing_presentation',
      legalDocuments: expect.arrayContaining([
        expect.objectContaining({ kind: 'terms', version: '2026-08-20' })
      ])
    })
    const documentHashMismatch = validatePersonalBillingAuthority({
      ...presentation,
      legal_documents: presentation.legal_documents.map((document) =>
        document.kind === 'terms' ? { ...document, sha256: '0'.repeat(64) } : document)
    }, sourceCatalog, new Date('2026-08-21T00:00:00Z'))
    expect(documentHashMismatch).toMatchObject({
      stale: true,
      reason: 'personal_billing_artifact_hash_mismatch'
    })
    expect(documentHashMismatch.legalDocuments.map((document) => document.kind)).not.toContain('terms')
  })

  it('T136: 期限切れでもconstructorはthrowせずstale snapshotを返し、検証済み法定文書は更新案内付きで開く', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-personal-legal-stale-'))
    const openPath = vi.fn().mockResolvedValue('')
    try {
      let authority: PersonalBillingAuthority | undefined
      expect(() => {
        authority = new PersonalBillingAuthority({
          artifactDirectory: dir,
          openPath,
          now: () => new Date('2026-11-19T00:00:00Z')
        })
      }).not.toThrow()
      expect(authority!.snapshot()).toMatchObject({
        stale: true,
        reason: 'expired_personal_billing_presentation'
      })
      await expect(authority!.openLegalDocument('terms', '2026-08-20')).resolves.toEqual({
        opened: true,
        userMessage: expect.stringMatching(/期限.*最新版/u)
      })
      expect(openPath).toHaveBeenCalledOnce()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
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
        if (document.kind !== 'commercial_transactions' && document.kind !== 'terms' && document.kind !== 'privacy' && document.kind !== 'refund_policy') throw new Error('unexpected legal document kind')
        await expect(authority.openLegalDocument(document.kind, document.version)).resolves.toEqual({
          opened: true,
          userMessage: null
        })
      }
      expect(openPath).toHaveBeenCalledTimes(4)
      await expect(authority.openLegalDocument('https://attacker.invalid' as never, '2026-08-20')).resolves.toMatchObject({ opened: false })
      await expect(authority.openLegalDocument('terms', 'wrong')).resolves.toMatchObject({ opened: false })
      expect(openPath).toHaveBeenCalledTimes(4)
      expect(JSON.stringify(openPath.mock.calls)).not.toMatch(/https?:|commercial:/u)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
