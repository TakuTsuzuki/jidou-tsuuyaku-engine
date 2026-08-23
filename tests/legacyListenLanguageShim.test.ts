import { describe, expect, it } from 'vitest'
import { legacyListenOptionsToPreferencesCommand } from '../src/main/language/legacyListenLanguageShim'

describe('DEC-V2-06 LISTEN_SET_LANGS compatibility shim', () => {
  it('旧wire payloadをV2 commandへexact変換しmodeを捨てる', () => {
    expect(
      legacyListenOptionsToPreferencesCommand(
        { myLang: 'zh', meetingLang: 'en', mode: 'simultaneous' },
        7
      )
    ).toEqual({
      kind: 'set_pair',
      selfLanguage: 'zh-Hans',
      otherLanguage: 'en',
      expectedRevision: 7
    })
    expect(
      legacyListenOptionsToPreferencesCommand(
        { myLang: 'ko', meetingLang: 'auto', mode: 'consecutive' },
        8
      )
    ).toEqual({ kind: 'set_self_language', selfLanguage: 'ko', expectedRevision: 8 })
  })

  it('same pairとuntrusted payloadはthrowせずtyped error', () => {
    expect(
      legacyListenOptionsToPreferencesCommand({ myLang: 'ja', meetingLang: 'ja' }, 9)
    ).toEqual({ ok: false, reason: 'same_language' })
    expect(legacyListenOptionsToPreferencesCommand({ myLang: 'ru', meetingLang: 'en' }, 9))
      .toEqual({ ok: false, reason: 'invalid_command' })
    expect(legacyListenOptionsToPreferencesCommand(null, 9))
      .toEqual({ ok: false, reason: 'invalid_command' })
  })
})
