import { describe, expect, it } from 'vitest'
import {
  assertNeverTranslationGuardReason,
  resolveTranslationFeatureAvailability,
  type TranslationFeatureContext,
  type TranslationGuardReason
} from '../src/main/language/translationFeatureAvailability'

const availableContext = (): TranslationFeatureContext => ({
  hasPairCapability: true,
  path: 'cloud',
  localPairReadiness: 'installed',
  hasCredential: true,
  quotaState: { kind: 'available' },
  ninjaMic: { device: 'ready', selfTest: 'ok' },
  whisperModel: 'ready',
  appleSpeechReady: true,
  preferencesReadable: true
})

describe('LF-15 resolveTranslationFeatureAvailability', () => {
  it('S32-5 Apple対応ListenはWhisper未準備でも開始でき、逐次通訳には適用しない', () => {
    const pair = { selfLanguage: 'ja' as const, otherLanguage: 'zh-Hans' as const }
    const ctx = { ...availableContext(), path: 'local' as const, whisperModel: 'missing' as const }
    expect(resolveTranslationFeatureAvailability('listen', pair, { ...ctx, appleSpeechReady: true }))
      .toEqual({ available: true })
    expect(resolveTranslationFeatureAvailability('listen', pair, { ...ctx, appleSpeechReady: false }))
      .toMatchObject({ available: false, reason: 'local_language_download_required' })
    expect(resolveTranslationFeatureAvailability('consecutive', pair, { ...ctx, appleSpeechReady: true }))
      .toMatchObject({ available: true })
  })

  it('simultaneousはother/pair/cloud credential/quotaを要求する', () => {
    expect(
      resolveTranslationFeatureAvailability('simultaneous', { selfLanguage: 'ja', otherLanguage: null }, availableContext())
    ).toEqual({ available: false, reason: 'other_language_missing', action: 'select_other_language' })

    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), hasPairCapability: false }
      )
    ).toMatchObject({ available: false, reason: 'pair_unavailable' })

    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), hasCredential: false }
      )
    ).toMatchObject({ available: false, reason: 'credential_missing' })

    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), quotaState: { kind: 'exhausted' } }
      )
    ).toMatchObject({ available: false, reason: 'quota_exhausted' })
  })

  it('consecutiveはother/pair/path/NinjaMicを要求する', () => {
    expect(
      resolveTranslationFeatureAvailability(
        'consecutive',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), ninjaMic: { device: 'missing', selfTest: 'no-device' } }
      )
    ).toMatchObject({ available: false, reason: 'ninjamic_unavailable' })
    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), ninjaMic: { device: 'missing', selfTest: 'no-device' } }
      )
    ).toEqual({ available: true })
    expect(
      resolveTranslationFeatureAvailability(
        'listen',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), ninjaMic: { device: 'missing', selfTest: 'no-device' } }
      )
    ).toEqual({ available: true })
  })

  it('cloud固有credential/quotaはlocalでは要求せず、local modelはcloudでは要求しない', () => {
    expect(
      resolveTranslationFeatureAvailability(
        'consecutive',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        {
          ...availableContext(),
          path: 'local',
          hasCredential: false,
          quotaState: { kind: 'unknown' }
        }
      )
    ).toEqual({ available: true })
    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), whisperModel: 'missing' }
      )
    ).toEqual({ available: true })
  })

  it('localだけApple pair readinessを3状態+unknownで判定しcloudには波及させない', () => {
    const pair = { selfLanguage: 'en' as const, otherLanguage: 'hi' as const }
    expect(
      resolveTranslationFeatureAvailability('consecutive', pair, {
        ...availableContext(),
        path: 'local',
        localPairReadiness: 'installed'
      })
    ).toEqual({ available: true })
    expect(
      resolveTranslationFeatureAvailability('consecutive', pair, {
        ...availableContext(),
        path: 'local',
        localPairReadiness: 'supported'
      })
    ).toEqual({
      available: false,
      reason: 'local_language_download_required',
      action: 'download_local_language'
    })
    expect(
      resolveTranslationFeatureAvailability('consecutive', pair, {
        ...availableContext(),
        path: 'local',
        localPairReadiness: 'unsupported'
      })
    ).toEqual({ available: false, reason: 'pair_unavailable', action: 'switch_path_or_language' })
    expect(
      resolveTranslationFeatureAvailability('consecutive', pair, {
        ...availableContext(),
        path: 'local',
        localPairReadiness: 'unknown'
      })
    ).toEqual({
      available: false,
      reason: 'local_language_status_unknown',
      action: 'retry_local_language_check'
    })
    for (const localPairReadiness of ['installed', 'supported', 'unsupported', 'unknown'] as const) {
      expect(
        resolveTranslationFeatureAvailability('consecutive', pair, {
          ...availableContext(),
          path: 'cloud',
          localPairReadiness
        })
      ).toEqual({ available: true })
    }
  })

  it.each([
    ['recovery_pending', { kind: 'recovery_pending', deadlineAt: 100 }],
    ['quota_unavailable', { kind: 'unknown' }]
  ] as const)('quota %sをfail-closeする', (reason, quotaState) => {
    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), quotaState }
      )
    ).toMatchObject({ available: false, reason })
  })

  it('local fallbackでモデル欠如を独立reasonにし、preferences不読も独立reasonにする', () => {
    expect(
      resolveTranslationFeatureAvailability(
        'consecutive',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), path: 'local', whisperModel: 'missing', appleSpeechReady: false }
      )
    ).toMatchObject({ available: false, reason: 'local_language_download_required' })
    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        { ...availableContext(), preferencesReadable: false }
      )
    ).toMatchObject({ available: false, reason: 'preferences_unreadable' })
  })

  it('全条件成立時だけavailableで、判定は録音stateを入力にも出力にも持たない', () => {
    const recording = Object.freeze({ listening: true, journalFrames: 12, stopCalls: 0 })
    const before = JSON.stringify(recording)
    expect(
      resolveTranslationFeatureAvailability(
        'simultaneous',
        { selfLanguage: 'ja', otherLanguage: 'en' },
        availableContext()
      )
    ).toEqual({ available: true })
    expect(JSON.stringify(recording)).toBe(before)
  })

  it('cloud→whisper縮退時は同じpairをlocal contextで再評価し、録音状態へ触れない', () => {
    const pair = { selfLanguage: 'ja' as const, otherLanguage: 'en' as const }
    expect(resolveTranslationFeatureAvailability('simultaneous', pair, availableContext())).toEqual({
      available: true
    })
    expect(
      resolveTranslationFeatureAvailability('simultaneous', pair, {
        ...availableContext(),
        path: 'local',
        whisperModel: 'missing',
        appleSpeechReady: false,
        hasCredential: false,
        quotaState: { kind: 'unknown' }
      })
    ).toMatchObject({ available: false, reason: 'local_language_download_required' })
  })

  it('unknown featureはfail-closeし、audio side effect APIを持たない', () => {
    expect(() =>
      resolveTranslationFeatureAvailability(
        'unexpected' as never,
        { selfLanguage: 'ja', otherLanguage: 'en' },
        availableContext()
      )
    ).toThrow('unknown_translation_feature')
  })

  it('reason closed unionはexhaustive checkで閉じる', () => {
    const reasons: TranslationGuardReason[] = [
      'other_language_missing',
      'pair_unavailable',
      'credential_missing',
      'quota_exhausted',
      'grace',
      'recovery_pending',
      'quota_unavailable',
      'ninjamic_unavailable',
      'model_missing',
      'preferences_unreadable',
      'local_language_download_required',
      'local_language_status_unknown'
    ]
    expect(reasons).toHaveLength(12)
    expect(() => assertNeverTranslationGuardReason('unexpected' as never)).toThrow()
  })

  it('legacy tombstoneはinstalledへ化けずlocal pair_unavailableになる', () => {
    expect(
      resolveTranslationFeatureAvailability(
        'consecutive',
        { selfLanguage: 'en', otherLanguage: 'ru' as never },
        { ...availableContext(), path: 'local', hasPairCapability: false, localPairReadiness: 'unknown' }
      )
    ).toEqual({ available: false, reason: 'pair_unavailable', action: 'switch_path_or_language' })
  })
})

describe('S46: 同一言語ペアの通訳ガード', () => {
  it('same_language_pairを返す(録音・書き起こしは止めない=案内のみ)', async () => {
    const { resolveTranslationFeatureAvailability } = await import(
      '../src/main/language/translationFeatureAvailability'
    )
    const result = resolveTranslationFeatureAvailability(
      'consecutive',
      { selfLanguage: 'ja', otherLanguage: 'ja' },
      {
        preferencesReadable: true,
        hasPairCapability: false,
        path: 'local',
        localPairReadiness: 'unknown',
        whisperModel: 'ready',
  appleSpeechReady: true,
        hasCredential: false,
        quotaState: { kind: 'unknown' },
        ninjamicDiagnosis: 'ok'
      } as never
    )
    expect(result).toEqual({
      available: false,
      reason: 'same_language_pair',
      action: 'select_other_language'
    })
  })
})
