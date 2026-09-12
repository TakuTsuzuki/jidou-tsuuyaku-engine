import { describe, expect, it } from 'vitest'
import { pairRoute, pairRoutePresentation } from '../src/shared/pairRoute'
import { legalCopyViolations } from '../src/shared/billing/flexiblePricing'

describe('S69-1 言語ペアのルートは事実から一意に決まり、UIは単一のselectorで一文を出す', () => {
  it('端末内で足りる / Boostで聞き取り強化 / Boostで解禁 / 提供なし の4状態(zh-Hans・arを含む)', () => {
    // ja↔zh-Hans: Apple MT qualified, Apple speech supports zh → fully on-device
    expect(pairRoute({ localCaptionsQualified: true, appleSpeechSupported: true, cloudQualified: true })).toEqual({ kind: 'local' })
    // ja↔ar: Apple MT qualified, Apple speech does not support ar → Boost sharpens recognition
    expect(pairRoute({ localCaptionsQualified: true, appleSpeechSupported: false, cloudQualified: true })).toEqual({ kind: 'boost_enhances_speech' })
    // ja↔sv: no on-device translation, cloud qualified → Boost required
    expect(pairRoute({ localCaptionsQualified: false, appleSpeechSupported: false, cloudQualified: true })).toEqual({ kind: 'boost_required' })
    // nothing qualified → unavailable (never silently local)
    expect(pairRoute({ localCaptionsQualified: false, appleSpeechSupported: true, cloudQualified: false })).toEqual({ kind: 'unavailable' })
  })

  it('一文は平易でprovider名を出さず、選択可否とoption接尾辞が状態と一致し、禁止語を含まない', () => {
    for (const language of ['ja', 'en'] as const) {
      const local = pairRoutePresentation({ kind: 'local' }, language)
      expect(local.optionSuffix).toBe('')
      expect(local.selectable).toBe(true)
      const enhance = pairRoutePresentation({ kind: 'boost_enhances_speech' }, language)
      expect(enhance.selectable).toBe(true)
      expect(enhance.optionSuffix).toMatch(/Boost/u)
      const required = pairRoutePresentation({ kind: 'boost_required' }, language)
      expect(required.selectable).toBe(false)
      expect(required.optionSuffix).toMatch(/Boost/u)
      const none = pairRoutePresentation({ kind: 'unavailable' }, language)
      expect(none.selectable).toBe(false)
      for (const p of [local, enhance, required, none]) {
        expect(p.sentence).not.toMatch(/Apple|Whisper|OpenAI|GPT|relay/iu)
        expect(legalCopyViolations(p.sentence + p.optionSuffix)).toEqual([])
      }
    }
  })
})
