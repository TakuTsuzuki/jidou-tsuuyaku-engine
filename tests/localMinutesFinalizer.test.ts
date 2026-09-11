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
  it('MT修復が失敗した概要をcacheせず、言語のためにFMを再要求しない', async () => {
    const { llm, create } = model(), input = fixture(), cache = new MinutesGenerationCache()
    create.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ overview: 'The plan is ready for review.', checks: [] }) } }] })
    let repairs = 0
    const minutesTranslator = { name: 'fake', async *translateStream() { repairs++; yield 'The plan is ready for review.' } }
    const result = await new LocalMinutesFinalizer(llm, cache, { minutesTranslator }).edit(input.document, input.evidence, brief, 'ja')
    expect(result).toEqual({ overview: '', checks: [], complete: false })
    expect(create).toHaveBeenCalledTimes(1)
    expect(repairs).toBe(1)
    expect(cache.completed.size).toBe(0)
  })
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
  it.each([true, false])('未完成exportでも英語内部説明のboolean照合を再利用し、原文訂正で失効する（%s）', async supported => {
    const { llm, create } = model(), input = fixture(), cache = new MinutesGenerationCache()
    input.evidence[1].text = supported ? '発売案は撤回した。' : '発売案は維持した。'
    const partial = { ...input.document, sections: [...input.document.sections,
      { title: '未要約', synopses: [], summaries: [], evidenceIds: ['E2'], details: [], unavailable: true }] }
    create.mockImplementation(async (request: any) => ({ choices: [{ message: { content: JSON.stringify(request.structuredOutput === 'minutes-check-v1'
      ? { supported: JSON.parse(request.messages.at(-1).content).evidence.some((entry: any) => entry.text.includes('撤回')), explanation: 'The source was checked against this statement.' }
      : { overview: '発売計画を見直した。', checks: [{ statement: '発売案は撤回された。', sourceIds: ['N1'] }] }) } }] }))
    const finalizer = new LocalMinutesFinalizer(llm, cache)
    const first = await finalizer.edit(partial, input.evidence, brief, 'ja')
    expect(first.complete).toBe(true)
    expect(first.checks).toHaveLength(supported ? 1 : 0)
    expect(await finalizer.edit(partial, input.evidence, brief, 'ja')).toEqual(first)
    expect(create.mock.calls.filter(([request]) => request.structuredOutput === 'minutes-check-v1')).toHaveLength(1)
    const corrected = await finalizer.edit(partial, input.evidence.map(entry => entry.evidenceId === 'E1'
      ? { ...entry, text: supported ? '発売案は維持した。' : '発売案は撤回した。' } : entry), brief, 'ja')
    expect(corrected.checks).toHaveLength(supported ? 0 : 1)
    expect(create.mock.calls.filter(([request]) => request.structuredOutput === 'minutes-check-v1')).toHaveLength(2)
    expect(JSON.stringify(corrected)).not.toContain('The source')
  })
  it('内部照合の不正なsupported shapeをcacheしない', async () => {
    const { llm, create } = model(), input = fixture(), cache = new MinutesGenerationCache()
    create.mockImplementation(async (request: any) => ({ choices: [{ message: { content: JSON.stringify(request.structuredOutput === 'minutes-check-v1'
      ? { supported: 'true', explanation: '原文を確認した。' }
      : { overview: '発売計画を見直した。', checks: [{ statement: '発売案は撤回された。', sourceIds: ['N1'] }] }) } }] }))
    const finalizer = new LocalMinutesFinalizer(llm, cache)
    for (let i = 0; i < 2; i++) {
      expect(await finalizer.edit(input.document, input.evidence, brief, 'ja')).toMatchObject({ complete: false, checks: [] })
    }
    expect(create.mock.calls.filter(([request]) => request.structuredOutput === 'minutes-check-v1')).toHaveLength(2)
  })
  it('根拠に実在する原語引用を整理・照合候補・中間cacheの全境界で保持する', async () => {
    const { llm, create } = model(), input = fixture(), cache = new MinutesGenerationCache()
    const term = 'State of the Art Speech Recognition'
    input.evidence[0].text = `We discussed ${term}.`
    input.evidence[1].text = `We withdrew the proposal to adopt ${term}.`
    const overview = `「${term}」の採用案を見直した。`
    const statement = `「${term}」の採用案は撤回された。`
    create.mockImplementation(async (r: any) => ({ choices: [{ message: { content: JSON.stringify(r.structuredOutput === 'minutes-check-v1'
      ? { supported: true, explanation: `「${term}」の採用案の撤回が原文にある。` }
      : { overview, checks: [{ statement, sourceIds: ['N1'] }] }) } }] }))
    const finalizer = new LocalMinutesFinalizer(llm, cache)
    const result = await finalizer.edit(input.document, input.evidence, brief, 'ja')
    expect(result).toMatchObject({ complete: true, overview, checks: [{ statement, evidenceIds: ['E1'], state: 'supported' }] })
    expect(create).toHaveBeenCalledTimes(2)
    // A newly unavailable topic invalidates the whole edit, while completed nodes remain reusable.
    const expanded = { ...input.document, evidenceCount: 3, sections: [...input.document.sections,
      { title: '未要約', synopses: [], summaries: [], evidenceIds: ['E2'], details: [], unavailable: true }] }
    const partial = await finalizer.edit(expanded, [...input.evidence,
      { evidenceId: 'E2', segmentId: 's2', speaker: 'S1', startMs: 2000, text: '追加の予算はまだ未定です。' }], brief, 'ja')
    expect(partial).toMatchObject({ complete: true, overview, checks: [{ statement }] })
    expect(create).toHaveBeenCalledTimes(2)
    const corrected = await finalizer.edit(input.document, input.evidence.map(entry => ({ ...entry, text: '日本語の予算案だけを検討した。' })), brief, 'ja')
    expect(corrected).toMatchObject({ complete: false, overview: '', checks: [] })
    expect(create).toHaveBeenCalledTimes(4)
  })
  it('言語違反の2回目だけ明示的な修正を指示し、同じ根拠を再入力する', async () => {
    const { llm, create } = model(), input = fixture()
    create.mockImplementation(async (r: any) => ({ choices: [{ message: { content: JSON.stringify({
      overview: r.messages[0].content.includes('Rewrite all prose in 日本語') ? '計画の採用案を見直した。' : 'The proposal was reviewed by the team.', checks: []
    }) } }] }))
    const result = await new LocalMinutesFinalizer(llm, new MinutesGenerationCache()).edit(input.document, input.evidence, brief, 'ja')
    expect(result).toMatchObject({ complete: true, overview: '計画の採用案を見直した。' })
    expect(create).toHaveBeenCalledTimes(2)
    expect(create.mock.calls[0][0].messages[0].content).not.toContain('Rewrite all prose in 日本語')
    expect(create.mock.calls[1][0].messages[0].content).toContain('Rewrite all prose in 日本語')
    expect(create.mock.calls[1][0].messages.at(-1).content).toBe(create.mock.calls[0][0].messages.at(-1).content)
  })
  it.each([
    ['原文と同じでも未翻訳の英文', 'The proposal was reviewed by the team.'],
    ['原文にない引用', '「State of the Art Speech Recognition」を採用した。']
  ])('%sを修復できなければ2要求で止まり、未完了とする', async (_label, overview) => {
    const { llm, create } = model(), input = fixture()
    input.evidence[0].text = 'The proposal was reviewed by the team.'
    create.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ overview, checks: [] }) } }] })
    const result = await new LocalMinutesFinalizer(llm, new MinutesGenerationCache()).edit(input.document, input.evidence, brief, 'ja')
    expect(result).toMatchObject({ complete: false, overview: '', checks: [] })
    expect(create).toHaveBeenCalledTimes(2)
  })
  it('別の議題にある引用を根拠IDが異なる照合候補へ流用しない', async () => {
    const { llm, create } = model(), input = fixture()
    const term = 'State of the Art Speech Recognition'
    input.evidence[1].text = `We withdrew the proposal to adopt ${term}.`
    create.mockResolvedValue({ choices: [{ message: { content: JSON.stringify({ overview: '採用案を見直した。',
      checks: [{ statement: `「${term}」の採用案は撤回された。`, sourceIds: ['N0'] }] }) } }] })
    const result = await new LocalMinutesFinalizer(llm, new MinutesGenerationCache()).edit(input.document, input.evidence, brief, 'ja')
    expect(result.checks).toEqual([])
    expect(create).toHaveBeenCalledTimes(1)
  })
  it('local最終整理は生成された概要と照合候補をMTで修復し、FMを言語目的で再要求しない', async () => {
    const { llm, create } = model(), input = fixture()
    const repairs: string[] = []
    const translations: Record<string, string> = { 'The plan was reviewed.': '計画を見直した。', 'The proposal was withdrawn.': '採用案は撤回された。' }
    create.mockImplementation(async (r: any) => ({ choices: [{ message: { content: JSON.stringify(r.structuredOutput === 'minutes-check-v1'
      ? { supported: true, explanation: '原文が撤回を示している。' }
      : { overview: 'The plan was reviewed.', checks: [{ statement: 'The proposal was withdrawn.', sourceIds: ['N1'] }] }) } }] }))
    const minutesTranslator = { name: 'minutes-fake', async *translateStream(request: { text: string; signal?: AbortSignal }) {
      repairs.push(request.text)
      expect(request.signal).toBeDefined()
      yield translations[request.text]
    } }
    const finalizer = new LocalMinutesFinalizer(llm, new MinutesGenerationCache(), { minutesTranslator } as never)
    const result = await finalizer.edit(input.document, input.evidence, brief, 'ja')
    expect(result).toMatchObject({ complete: true, overview: '計画を見直した。', checks: [{ statement: '採用案は撤回された。', evidenceIds: ['E1'] }] })
    expect(create.mock.calls.filter(([request]) => request.structuredOutput === 'minutes-edit-v1')).toHaveLength(1)
    expect(repairs).toEqual(Object.keys(translations))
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

it('S49: check翻訳の失敗が正常な全体概要を消さず次回の修復で回復する', async () => {
  const {llm,create}=model(), input=fixture(), cache=new MinutesGenerationCache()
  create.mockImplementation(async (r:any)=>({choices:[{message:{content:JSON.stringify(r.structuredOutput==='minutes-check-v1' ? {supported:true} : {overview:'発売計画を見直した。',checks:[{statement:'The launch plan was withdrawn.',sourceIds:['N1']}]})}}]}))
  let fail=true
  const minutesTranslator={name:'fake',async *translateStream(){if(fail)throw new Error('temporary');yield '発売案は撤回された。'}}
  const finalizer=new LocalMinutesFinalizer(llm,cache,{minutesTranslator})
  const first=await finalizer.edit(input.document,input.evidence,brief,'ja')
  expect(first.overview).toBe('発売計画を見直した。')
  expect(first.complete).toBe(false)
  fail=false
  const second=await finalizer.edit(input.document,input.evidence,brief,'ja')
  expect(second.complete).toBe(true)
  expect(second.checks).toHaveLength(1)
  expect(create).toHaveBeenCalledTimes(2)
})

it('S49: 形状不正の初回draftは再利用せず正常な概要へ回復する', async () => {
  const {llm,create}=model(), input=fixture()
  create.mockResolvedValueOnce({choices:[{message:{content:'{}'}}]}).mockResolvedValue({choices:[{message:{content:JSON.stringify({overview:'条件を検討した。',checks:[]})}}]})
  const minutesTranslator={name:'fake',async *translateStream(){throw new Error('unused');yield ''}}
  const result=await new LocalMinutesFinalizer(llm,new MinutesGenerationCache(),{minutesTranslator}).edit(input.document,input.evidence,brief,'ja')
  expect(result.complete).toBe(true)
  expect(create).toHaveBeenCalledTimes(2)
})
