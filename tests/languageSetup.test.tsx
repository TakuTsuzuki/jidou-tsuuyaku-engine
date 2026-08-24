import { describe, expect, it, vi } from 'vitest'
import { LanguageController } from '../src/main/language/LanguageController'
import { createRunnableSelection, type LanguageProfileV1 } from '../src/shared/languageProfile'
import { productionLanguageCatalog } from '../src/shared/languageCatalog'

const profile: LanguageProfileV1 = {
  schemaVersion: 1,
  catalogRevision: productionLanguageCatalog.identity.catalogRevision,
  catalogManifestSha256: productionLanguageCatalog.identity.catalogManifestSha256,
  status: 'complete',
  primaryLanguage: 'ja',
  enabledLanguages: ['en', 'ja', 'zh-Hans'],
  defaultMeetingLanguage: 'en',
  preferredMode: 'simultaneous'
}

describe('S11-6 language setup and runtime separation', () => {
  it('updates the saved profile revision without rewriting an active non-default pair', async () => {
    const controller = new LanguageController(
      { write: vi.fn(async () => undefined) },
      productionLanguageCatalog
    )
    controller.finishHydration({ kind: 'ready', profile })
    controller.setCommittedForPhaseBoundary(
      createRunnableSelection(
        { myLanguage: 'en', meetingLanguage: 'zh-Hans' },
        'listen',
        'local',
        productionLanguageCatalog
      ),
      4
    )

    await controller.saveProfile(
      { ...profile, enabledLanguages: ['en', 'ja'], defaultMeetingLanguage: 'en' },
      0
    )

    expect(controller.snapshot.snapshotRevision).toBe(1)
    expect(controller.snapshot.committed).toMatchObject({
      activeEpoch: 4,
      pair: { myLanguage: 'en', meetingLanguage: 'zh-Hans' }
    })
  })
})
