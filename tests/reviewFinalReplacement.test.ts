import { expect, it, vi } from 'vitest'
vi.mock('../src/main/pipeline/stt', () => import('./helpers/listenSttMock'))
vi.mock('../src/main/pipeline/llm', () => import('./helpers/llmMock'))
vi.mock('../src/main/settings', () => import('./helpers/settingsMock'))
vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))
vi.mock('../src/main/pipeline/translate/appleMt', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/translate/appleMt')>(),
  AppleTranslator: (await import('./helpers/translatorMock')).LlmTranslator
}))
vi.mock('../src/main/pipeline/minutes/LiveMinutesGenerator', () => ({ LiveMinutesGenerator: class { replaceLlm() {} async update() { return {} } } }))
import { listenSessions, resetListenSttMock } from './helpers/listenSttMock'
import { resetLlmMock } from './helpers/llmMock'
import { resetSettingsMock } from './helpers/settingsMock'
import { resetTranslatorMock } from './helpers/translatorMock'
import { ListenPipeline } from '../src/main/listen'
const flush = async () => { for(let i=0;i<12;i++) await Promise.resolve() }
it('replaces a final revision under the same utterance identity', async () => {
  resetListenSttMock(); resetLlmMock({local:false,label:'test-llm'});resetSettingsMock();resetTranslatorMock()
  const pipeline=new ListenPipeline(()=>null)
  await flush(); await pipeline.start({meetingLang:'ja',myLang:'ja'})
  const event={utteranceId:'same-final',isFinal:true,lang:'ja',startMs:0,endMs:900}
  listenSessions[0].emit({...event,text:'予算は十万円です。'})
  await flush()
  listenSessions[0].emit({...event,text:'予算は百万円です。'})
  await flush()
  expect(pipeline.getStore().finalSegments().map(segment=>segment.text)).toEqual(['予算は百万円です。'])
})
// 監査 2026-09-24(B5): final の結合は撤去済み(S1-13 v2)。旧名「merged into its predecessor」と連結でも通る
// join('') の検査をやめ、前の確定行を変えずに後の確定行だけを置き換えることを確かめる
it('replaces a later final revision without touching the preceding final', async () => {
  resetListenSttMock(); resetLlmMock({local:false,label:'test-llm'});resetSettingsMock();resetTranslatorMock()
  const pipeline=new ListenPipeline(()=>null)
  await flush(); await pipeline.start({meetingLang:'ja',myLang:'ja'})
  listenSessions[0].emit({utteranceId:'first',isFinal:true,lang:'ja',startMs:0,endMs:900,text:'今回の予算について。'})
  await flush()
  const second={utteranceId:'second',isFinal:true,lang:'ja',startMs:1000,endMs:1900}
  listenSessions[0].emit({...second,text:'予算は十万円です。'})
  await flush()
  listenSessions[0].emit({...second,text:'予算は百万円です。'})
  await flush()
  expect(pipeline.getStore().finalSegments().map(segment=>segment.text)).toEqual(['今回の予算について。', '予算は百万円です。'])
})
