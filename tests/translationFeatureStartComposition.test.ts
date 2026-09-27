import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { LanguagePreferencesSnapshot } from '@shared/languagePreferences'
import { createApplicationSelection } from '@shared/languageProfile'
import { LanguageController } from '../src/main/language/LanguageController'
import { LanguageRuntimeCoordinator } from '../src/main/language/LanguageRuntimeCoordinator'
import { prepareTranslationFeatureStart } from '../src/main/language/translationFeatureStart'
import { SpeakLanguageSwitchBoundary } from '../src/main/speak/languageSwitch'
import { catalogFixture } from './fixtures/languageCatalog'
import { readCompositionRoot } from './helpers/compositionRoot'

const preferences = (
  otherLanguage: 'en' | null = 'en',
  hydration: LanguagePreferencesSnapshot['hydration'] = 'ready'
): LanguagePreferencesSnapshot => ({
  hydration,
  preferences: {
    schemaVersion: 2,
    revision: 1,
    selfLanguage: 'ja',
    otherLanguage,
    selfLanguageSource: 'user',
    v1MtimeAtMigration: null
  },
  selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
  pending: false,
  issue: hydration === 'read_error' ? 'save_failed' : 'none'
})

const availableContext = () => ({
  hasPairCapability: true,
  path: 'cloud' as const,
  localPairReadiness: 'installed' as const,
  hasCredential: true,
  quotaState: { kind: 'available' as const },
  ninjaMic: { device: 'ready' as const, selfTest: 'ok' as const },
  whisperModel: 'ready' as const,
  appleSpeechReady: true,
  preferencesReadable: true
})

describe('LF-15 production feature-start composition', () => {
  it.each(['consecutive', 'simultaneous'] as const)(
    'authorizes %s only after the closed guard succeeds',
    async (feature) => {
      const authorize = vi.fn(async () => undefined)
      const selection = createApplicationSelection(
        { myLanguage: 'ja', meetingLanguage: 'en' },
        feature,
        'relay',
        { local: false, cloud: 'relay' },
        catalogFixture
      )
      const result = await prepareTranslationFeatureStart(feature, {
        preferences: () => preferences(),
        path: () => 'cloud',
        select: () => selection,
        context: async () => availableContext(),
        authorize,
        announce: vi.fn()
      })
      expect(result).toEqual({ available: true })
      expect(authorize).toHaveBeenCalledExactlyOnceWith(selection)
    }
  )

  it.each([
    ['other_language_missing', preferences(null), availableContext()],
    ['pair_unavailable', preferences(), { ...availableContext(), hasPairCapability: false }],
    ['credential_missing', preferences(), { ...availableContext(), hasCredential: false }],
    ['ninjamic_unavailable', preferences(), {
      ...availableContext(), ninjaMic: { device: 'ready' as const, selfTest: 'no-signal' as const }
    }]
  ] as const)('%s blocks only the requested feature and never authorizes runtime', async (reason, snapshot, context) => {
    const authorize = vi.fn()
    const announce = vi.fn()
    const selection = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'consecutive',
      'relay',
      { local: false, cloud: 'relay' },
      catalogFixture
    )
    const result = await prepareTranslationFeatureStart('consecutive', {
      preferences: () => snapshot,
      path: () => 'cloud',
      select: () => reason === 'pair_unavailable' ? null : selection,
      context: async () => context,
      authorize,
      announce
    })
    expect(result).toMatchObject({ available: false, reason })
    expect(authorize).not.toHaveBeenCalled()
    expect(announce).toHaveBeenCalledTimes(1)
  })

  it('guards a cloud-requested local fallback with the authorized local path', async () => {
    const authorize = vi.fn()
    const localFallback = createApplicationSelection(
      { myLanguage: 'ja', meetingLanguage: 'en' },
      'consecutive',
      'local',
      { local: true, cloud: false },
      catalogFixture
    )
    const result = await prepareTranslationFeatureStart('consecutive', {
      preferences: () => preferences(),
      path: () => 'cloud',
      select: () => localFallback,
      context: async ({ path }) => ({
        ...availableContext(),
        path,
        localPairReadiness: 'supported'
      }),
      authorize,
      announce: vi.fn()
    })
    expect(result).toMatchObject({
      available: false,
      reason: 'local_language_download_required'
    })
    expect(authorize).not.toHaveBeenCalled()
  })
})

describe('LF-16 initial feature selection', () => {
  it('authorizes e1 through the existing runtime owner while Start itself creates no provider attempt', async () => {
    const order: string[] = []
    const owner = new LanguageController({ write: vi.fn(async () => undefined) }, catalogFixture)
    const boundary = new SpeakLanguageSwitchBoundary({
      phaseNow: () => 'idle',
      waitUntilIdle: async () => undefined,
      stopLiveInput: vi.fn(),
      cancelUnsentLive: vi.fn(),
      drainCommittedLive: vi.fn(async () => undefined),
      applySelection: vi.fn(async () => undefined),
      liveIntent: () => ({ stillOn: () => true }), resumeLive: vi.fn(async () => undefined)
    })
    const runtime = new LanguageRuntimeCoordinator(owner, {
      select: (pair, mode) => createApplicationSelection(
        pair, mode, 'relay', { local: false, cloud: 'relay' }, catalogFixture
      ),
      prepareLocal: vi.fn(),
      boundary,
      setCloudAttempt: async (attempt) => {
        order.push(`provider:${attempt?.activeEpoch ?? 'none'}`)
        return true
      },
      log: vi.fn(),
      publish: vi.fn()
    })

    expect(owner.currentCloudAttempt()).toBeNull()
    expect(order).toEqual([])
    await runtime.change({
      expectedSnapshotRevision: 0,
      pair: { myLanguage: 'ja', meetingLanguage: 'en' },
      mode: 'simultaneous'
    })
    expect(order).toEqual(['provider:1'])
    expect(owner.currentCloudAttempt()).toMatchObject({ activeEpoch: 1, mode: 'simultaneous' })
  })

  it('production handlers call the guard immediately before each feature and relay has a startMeeting owner', () => {
    const source = readCompositionRoot()
    // Phase 9: bodies live in AudioRuntime; markers are the neighbouring declarations there
    const start = source.slice(source.indexOf('const startListening'), source.indexOf('export async function setRecording'))
    const consecutive = source.slice(source.indexOf('speak.beforeConsecutiveStart'), source.indexOf('void audioDeviceStatus().then(publishDeviceStatus)'))
    const simultaneous = source.slice(
      source.indexOf('const meetingSimultaneousDependencies'),
      source.indexOf('export const runAudioSetup')
    )
    expect(start).not.toContain('prepareTranslationFeatureStart')
    expect(start).toContain('listen.setInitialCapabilitySelection(null)')
    // S4-7: 逐次通訳は拒否理由(guard)ごと受け取る。判定本体は prepareFeatureStart と同じ startTranslationFeature
    expect(consecutive).toMatch(/startTranslationFeature\('consecutive', consecutiveProcessingMode\(\)\)/)
    expect(source).toMatch(/const prepareFeatureStart = async \([\s\S]*?\(await startTranslationFeature\(feature, requestedProcessingMode, stillAuthorized\)\)\.ready/)
    // S3: ON/OFF と障害停止は同じ effect port(会議世代・同時通訳世代の束縛)を共有する
    expect(simultaneous).toContain('createMeetingSimultaneousHandler(meetingSimultaneousDependencies)')
    expect(simultaneous).toContain('createMeetingSimultaneousFaultStop(meetingSimultaneousDependencies')
    expect(simultaneous).toContain('ensureMicAccess,')
    expect(simultaneous).toContain('currentMeetingGeneration: () => currentGeneration()')
    expect(simultaneous).toContain('boostSelected: boostCloudActive')
    expect(simultaneous).toContain('prepareFeatureStart(feature, processingMode, stillAuthorized)')
    expect(simultaneous).toContain(': () => speak.startLive()')
    expect(simultaneous).toContain(': () => speak.stopLive()')
    expect(simultaneous).toContain('startLive: commercialUiPreviewRun')
    expect(simultaneous).toContain('stopLive: commercialUiPreviewRun')
    expect(simultaneous).toContain('languageRuntime?.deactivateCloudForLocal(stillAuthorized)')
    // 調停型: Local化は「session 失敗の事実」として報告し、導出が縮退(表示)と provider(実態)を揃える
    expect(simultaneous).toMatch(/applyEffectiveLocal: async \(\) => \{[\s\S]{0,300}reportSessionFailure\('provider_unavailable', 'none'\)/u)
    expect(simultaneous).toContain('await simultaneousIntentHandler(on)')
    expect(source).toContain('relay.startMeeting(meetingId, relayAttempt)')
  })

  it('publishes a cloud-only selection to the real audio runtimes at the safe boundary', () => {
    const source = readCompositionRoot()
    const boundary = source.slice(
      source.indexOf('const switchBoundary = new SpeakLanguageSwitchBoundary'),
      source.indexOf('const runtimeCoordinator = new LanguageRuntimeCoordinator')
    )
    expect(boundary).not.toContain('applySelection: async () => undefined')
    expect(boundary).toContain("pending.applications.local.kind === 'required'")
    expect(boundary).toContain('listen.setLangsLive(toListenOptions(pending))')
    expect(boundary).toContain('speak.onLangsChanged()')
  })
})
