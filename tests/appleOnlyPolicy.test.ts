import { describe, expect, it, vi } from 'vitest'
const appleStart = vi.hoisted(() => vi.fn())
vi.mock('../src/main/helperProcesses', () => ({ createAppleSpeechProvider: () => ({name:'apple-speech',start:appleStart}) }))
vi.mock('../src/main/config', () => ({ config: {appleStt:{},listen:{stt:{engine:'localWhisper'}},diarize:{enabled:false}} }))
import { createListenStt } from '../src/main/pipeline/stt'
import { CORE_LANGUAGE_IDS, SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'
describe('Apple-only current release', () => {
 it('selects eight languages while retaining legacy language identities', () => {
  expect(SELECTABLE_LANGUAGE_IDS).toEqual(['en','ja','zh-Hans','ko','es','fr','de','pt-BR'])
  expect(CORE_LANGUAGE_IDS).toContain('vi')
 })
 it.each(['vi','id','hi','ar','auto'])('rejects %s before starting a recognizer', async language => {
  appleStart.mockClear()
  await expect(createListenStt().start({language,sampleRate:16000,onEvent:vi.fn(),onError:vi.fn()})).rejects.toThrow()
  expect(appleStart).not.toHaveBeenCalled()
 })
 it('does not fall back when Apple fails, even with a legacy Whisper override', async () => {
  appleStart.mockRejectedValueOnce(new Error('asset unavailable'))
  await expect(createListenStt().start({language:'ja',sampleRate:16000,onEvent:vi.fn(),onError:vi.fn()})).rejects.toThrow('asset unavailable')
 })
})
