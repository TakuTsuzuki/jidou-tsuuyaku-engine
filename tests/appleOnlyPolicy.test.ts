import { describe, expect, it, vi } from 'vitest'
const appleStart = vi.hoisted(() => vi.fn())
vi.mock('../src/main/helperProcesses', () => ({ createAppleSpeechProvider: () => ({name:'apple-speech',start:appleStart}) }))
vi.mock('../src/main/config', () => ({ config: {appleStt:{},listen:{stt:{engine:'localWhisper'}},diarize:{enabled:false}} }))
import { createListenStt } from '../src/main/pipeline/stt'
import { CORE_LANGUAGE_IDS, SELECTABLE_LANGUAGE_IDS } from '../src/shared/coreLanguages'
import { appleSpeechSupports } from '../src/shared/languageCoverage'
import { boostSttLanes, usesLocalBoostStt } from '../src/shared/boostSttPolicy'
describe('Apple-only current release', () => {
 it('selects eight languages while retaining legacy language identities', () => {
  expect(SELECTABLE_LANGUAGE_IDS).toEqual(['en','ja','zh-Hans','ko','es','fr','de','pt-BR'])
  expect(CORE_LANGUAGE_IDS).toContain('vi')
 })
 // Deliberately test rejection of runtime input outside the selectable language contract.
 it.each(['vi','id','hi','ar','auto'])('rejects %s before starting a recognizer', async language => {
  appleStart.mockClear()
  await expect(createListenStt().start({language: language as import('../src/shared/types').ListenLang,sampleRate:16000,onEvent:vi.fn(),onError:vi.fn()})).rejects.toThrow()
  expect(appleStart).not.toHaveBeenCalled()
 })
 /**
  * S69-2 の要: **選択できる 8 言語はすべて Apple SpeechAnalyzer 対応**なので、Boost でも STT は
  * 両レーンとも端末内で固定される。`boostSttLanes` に cloud 分岐が**在る**ことを「Boost では cloud STT
  * へ出ることがある」と読み違えると、状態空間の見積り(探索計画)まで誤る(2026-09-17 に実際に誤った)。
  * 到達可能な入力領域から分岐空間を決めるための機械検査。将来ここを破る言語を選択可能にするなら、
  * この検査を落としてから、cloud 分岐の扱いを明示的に決め直す。
  */
 it('選択可能な全 8 言語 × 全ペアで STT は端末内固定(cloud 分岐は歴史的 ID 専用)', () => {
  for (const id of SELECTABLE_LANGUAGE_IDS) {
   expect(appleSpeechSupports(id), `${id} は Apple SpeechAnalyzer 非対応`).toBe(true)
   expect(usesLocalBoostStt(id), id).toBe(true)
  }
  for (const meetingLanguage of SELECTABLE_LANGUAGE_IDS) {
   for (const myLanguage of SELECTABLE_LANGUAGE_IDS) {
    expect(boostSttLanes({ meetingLanguage, myLanguage }), `${meetingLanguage}/${myLanguage}`)
     .toEqual({ remoteStt: 'local', myStt: 'local' })
   }
  }
  // cloud 側は選択できない歴史的 ID でだけ到達する(= 製品の経路ではない)
  expect(boostSttLanes({ meetingLanguage: 'hi', myLanguage: 'ja' })).toEqual({ remoteStt: 'cloud', myStt: 'local' })
 })
 it('does not fall back when Apple fails, even with a legacy Whisper override', async () => {
  appleStart.mockRejectedValueOnce(new Error('asset unavailable'))
  await expect(createListenStt().start({language:'ja',sampleRate:16000,onEvent:vi.fn(),onError:vi.fn()})).rejects.toThrow('asset unavailable')
 })
})
