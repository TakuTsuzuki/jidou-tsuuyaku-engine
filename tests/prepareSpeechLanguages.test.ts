import { describe, expect, it, vi } from 'vitest'

const speech = vi.hoisted(() => ({
  probeAppleSpeechReadiness: vi.fn(), prepareAppleSpeechAsset: vi.fn()
}))
vi.mock('../src/main/pipeline/stt/appleSpeech', () => speech)
import { prepareSpeechLanguages } from '../src/main/pipeline/stt/prepareSpeechLanguages'
import type { AppleSpeechOptions } from '../src/main/pipeline/stt/appleSpeech'

describe('S62-1 startup speech asset preparation', () => {
  it('skips installed/unsupported/unknown, installs serially and resumes failed assets next launch', async () => {
    const states: Record<string, string> = {
      ja: 'installed', vi: 'unsupported', zh: 'supported', ko: 'supported', de: 'unknown'
    }
    const calls: string[] = []
    let active = 0
    speech.probeAppleSpeechReadiness.mockImplementation(async (_options, language: string) => states[language])
    speech.prepareAppleSpeechAsset.mockImplementation(async (_options, language: string) => {
      expect(active++).toBe(0)
      calls.push(language)
      await Promise.resolve()
      active--
      if (language === 'zh') return 'unknown'
      states[language] = 'installed'
      return 'installed'
    })
    const options = { locales: Object.fromEntries(Object.keys(states).map(l => [l, l])) } as AppleSpeechOptions
    await prepareSpeechLanguages(options, ['ja', 'vi', 'zh', 'ko', 'ko', 'de'])
    expect(calls).toEqual(['zh', 'ko'])
    expect(speech.prepareAppleSpeechAsset).toHaveBeenCalledWith(options, 'zh', expect.arrayContaining(['ja', 'zh', 'ko']))
    await prepareSpeechLanguages(options, ['ja', 'vi', 'zh', 'ko', 'ko', 'de'])
    expect(calls).toEqual(['zh', 'ko', 'zh'])
  })
})
