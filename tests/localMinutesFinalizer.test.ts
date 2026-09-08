import { describe, expect, it, vi } from 'vitest'
import { LocalMinutesFinalizer } from '../src/main/pipeline/minutes/LocalMinutesFinalizer'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import type { Llm } from '../src/main/pipeline/llm'
const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
function fixture(count = 2) {
  return { document: { evidenceCount: count, sections: Array.from({ length: count }, (_, i) => ({ title: `議題${i}`, synopses: [`条件${i}を検討した。`], summaries: [`条件${i}を詳しく検討した。`], evidenceIds: [`E${i}`], details: [] })), decisions: [], actions: [], questions: [], participants: [] }, evidence: Array.from({ length: count }, (_, i) => ({ evidenceId: `E${i}`, segmentId: `s${i}`, speaker: 'S1', startMs: i*1000, text: i ? '先ほどの発売案は撤回し、発売は延期します。' : '発売日は十月に決めます。' })) }
}
function model() {
  const create = vi.fn(async (r: any) => ({ choices: [{ message: { content: JSON.stringify(r.structuredOutput === 'minutes-check-v1'
    ? { supported: true, explanation: '発売案は後で撤回され、延期に変更された。' }
    : { overview: '条件を検討し、後半で方針を見直した。', checks: [{ statement: '発売案が撤回された。', sourceIds: JSON.parse(r.messages.at(-1).content).notes.map((x: any) => x.id) }] }) } }] }))
  return { create, llm: { local: true, provider: 'apple', qualityModel: 'apple-fm', fastModel: 'apple-fm', client: { chat: { completions: { create } } } } as unknown as Llm }
}
describe('S49: Apple local final edit', () => {
  it('全体整理を追加し、根拠を原文照合して元の詳細を保持する', async () => {
    const { llm, create } = model(), input = fixture(), original = structuredClone(input)
    const finalizer = new LocalMinutesFinalizer(llm, new MinutesGenerationCache())
    const result = await finalizer.edit(input.document, input.evidence, brief, 'ja')
    expect(result.overview).toContain('方針を見直した')
    expect(result.checks[0]).toMatchObject({ state: 'supported', evidenceIds: ['E0','E1'] })
    expect(create.mock.calls[1][0].messages.at(-1).content).toContain('発売案は撤回')
    expect(input).toEqual(original)
    await finalizer.edit(input.document, input.evidence, brief, 'ja')
    expect(create).toHaveBeenCalledTimes(2)
  })
  it('大きな議事録を上限内で段階編集し、後半の話題も入力する', async () => {
    const { llm, create } = model(), input = fixture(30)
    await new LocalMinutesFinalizer(llm, new MinutesGenerationCache(), { promptMaxChars: 420 }).edit(input.document,input.evidence,brief,'ja')
    const prompts = create.mock.calls.filter(([r]) => r.structuredOutput === 'minutes-edit-v1').map(([r]) => r.messages.at(-1).content)
    expect(prompts.length).toBeGreaterThan(1)
    expect(prompts.every(p => p.length <= 420)).toBe(true)
    expect(prompts.join('\n')).toContain('条件29')
  })
  it('架空参照・異言語・原文が否定するcheckを採用しない', async () => {
    const { llm, create } = model(), input = fixture()
    create.mockResolvedValueOnce({ choices: [{ message: { content: JSON.stringify({ overview: '条件を検討した。', checks: [{ statement:'不明な採用を決定した。', sourceIds:['FAKE'] }] }) } }] })
    const result = await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'ja')
    expect(result.checks).toHaveLength(0)
    expect(create).toHaveBeenCalledTimes(1)
    create.mockImplementation(async (r: any) => ({ choices:[{message:{content: JSON.stringify(r.structuredOutput === 'minutes-check-v1' ? { supported:false, explanation:'原文に採用の決定はない。' } : { overview:'条件を検討した。', checks:[{statement:'採用を決定した。',sourceIds:['N0','N1']}] })}}] }))
    const rejected = await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'ja')
    expect(rejected.checks).toHaveLength(0)
    create.mockResolvedValue({choices:[{message:{content:JSON.stringify({overview:'The project was approved by the team.',checks:[]})}}]})
    const foreign = await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'zh')
    expect(foreign.overview).toBe('')
    expect(foreign.complete).toBe(false)
  })
  it('原文照合の内部説明が異言語でも、表示する候補文は指定言語を保持する', async () => {
    const {llm,create}=model(), input=fixture()
    create.mockImplementation(async (r:any)=>({choices:[{message:{content:JSON.stringify(r.structuredOutput === 'minutes-check-v1'
      ? {supported:true,explanation:'The source supports this statement.'}
      : {overview:'発売計画を見直した。',checks:[{statement:'発売案は撤回された。',sourceIds:['N0','N1']}]})}}]}))
    const result=await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'ja')
    expect(result.checks[0].statement).toBe('発売案は撤回された。')
    expect(JSON.stringify(result)).not.toContain('The source')
  })
  it('zhの正常出力を保持し、Cloud保存には最終編集を追加しない', async () => {
    const { llm, create } = model(), input = fixture()
    create.mockResolvedValue({ choices:[{message:{content:JSON.stringify({overview:'讨论了项目条件并调整了后续计划。',checks:[]})}}] })
    expect((await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'zh')).complete).toBe(true)
    create.mockImplementation(async () => ({choices:[{message:{content:JSON.stringify({sections:[{title:'计划',summary:'讨论了项目预算。',evidenceIds:['E1'],details:[]} ]})}}]}))
    const markdown = await new MinutesGenerator({...llm,local:false}).generate([{id:'s1',speaker:'S1',text:'讨论了项目预算。',startMs:0,lang:'zh',isFinal:true}],brief,'zh')
    expect(markdown).toContain('讨论了项目预算')
    expect(create.mock.calls.at(-1)![0].structuredOutput).toBeUndefined()
  })
  it('期限切れは共有Live要求を取り消さず未要約として保存し、後で再利用できる', async () => {
    const {llm,create}=model(), cache=new MinutesGenerationCache()
    let resolve!: (value:any)=>void
    create.mockImplementationOnce(()=>new Promise(done=>{resolve=done}))
    const generator=new DetailedMinutesGenerator(llm,{cache})
    const segments=[{id:'s1',speaker:'S1',text:'予算を検討しました。',startMs:0,lang:'ja' as const,isFinal:true}]
    const live=generator.generateDocument(segments,brief,'ja')
    const saved=await generator.generateDocument(segments,brief,'ja',{deadlineMs:Date.now()+10})
    expect(saved.document.sections[0].unavailable).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    resolve({choices:[{message:{content:JSON.stringify({sections:[{title:'予算',summary:'予算を検討した。',evidenceIds:['E1'],details:[]}]})}}]})
    await live
    const retry=await generator.generateDocument(segments,brief,'ja',{deadlineMs:Date.now()-1})
    expect(retry.document.sections[0].summaries).toContain('予算を検討した。')
    expect(create).toHaveBeenCalledTimes(1)
  })
  it('失敗後の再試行では完了した中間編集を再利用する', async () => {
    const { llm, create } = model(), input = fixture(12), cache = new MinutesGenerationCache()
    const good = create.getMockImplementation()!
    let calls = 0
    create.mockImplementation(async (...args: any[]) => { if ([2,3].includes(++calls)) throw new Error('temporary'); return good(...args as [any]) })
    const finalizer = new LocalMinutesFinalizer(llm, cache, { promptMaxChars: 420 })
    const partial = await finalizer.edit(input.document,input.evidence,brief,'ja')
    expect(partial.complete).toBe(false)
    expect(partial.overview).not.toBe('')
    const firstPrompt = create.mock.calls[0][0].messages.at(-1).content
    await finalizer.edit(input.document,input.evidence,brief,'ja')
    expect(create.mock.calls.filter(([r]) => r.messages.at(-1).content === firstPrompt)).toHaveLength(1)
  })
  it('同時呼出を共有し、期限後は新しい要求を始めない', async () => {
    const { llm, create } = model(), input = fixture(), cache = new MinutesGenerationCache()
    const finalizer = new LocalMinutesFinalizer(llm,cache)
    await Promise.all([finalizer.edit(input.document,input.evidence,brief,'ja'),finalizer.edit(input.document,input.evidence,brief,'ja')])
    expect(create).toHaveBeenCalledTimes(2)
    const expired = await new LocalMinutesFinalizer(llm,new MinutesGenerationCache()).edit(input.document,input.evidence,brief,'ja',{deadlineMs:Date.now()-1})
    expect(expired.complete).toBe(false)
    expect(create).toHaveBeenCalledTimes(2)
  })
})
