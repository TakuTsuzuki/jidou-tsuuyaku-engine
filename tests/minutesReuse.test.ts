import { describe, expect, it, vi } from 'vitest'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import type { Llm } from '../src/main/pipeline/llm'
import type { TranscriptSegment } from '../src/shared/types'

type Request = { structuredOutput?: string; messages: Array<{ content: string }>; model: string }
const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
const segment = (id: string, text = '予算と納期を検討した。'): TranscriptSegment =>
  ({ id, text, speaker: 'S1', startMs: Number(id) * 1000, lang: 'ja', isFinal: true })
function answer(request: Request, summary = '予算と納期について協議した。') {
  const evidence = JSON.parse(request.messages.at(-1)!.content).evidence
  return { choices: [{ message: { content: JSON.stringify({ sections: evidence.map((e: { evidenceId: string }) => ({
    title: '計画の確認', summary, evidenceIds: [e.evidenceId], details: []
  })) }) } }] }
}
function fake() {
  const create = vi.fn(async (request: Request) => answer(request))
  const llm = { local: true, provider: 'apple', label: 'local', fastModel: 'apple-fm', qualityModel: 'apple-fm',
    client: { chat: { completions: { create: (request: Request) => request.structuredOutput === 'minutes-edit-v1'
      ? Promise.resolve({ choices: [{ message: { content: JSON.stringify({ overview: '予算と納期を整理した。', checks: [] }) } }] })
      : create(request) } } } } as unknown as Llm
  return { create, llm }
}
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

describe('S49: meeting-scoped source reuse across live and saved minutes', () => {
  it('Liveの成功結果を終了保存・全粒度・再exportで再利用する', async () => {
    const { create, llm } = fake(), cache = new MinutesGenerationCache(), store = new ContextStore()
    store.addSegment(segment('1'))
    await new LiveMinutesGenerator(llm, store, { cache }).update('ja')
    for (const detail of ['concise', 'standard', 'detailed'] as const) {
      const markdown = await new MinutesGenerator(llm, { cache }).generate(store.finalSegments(), brief, 'ja', detail)
      expect(markdown).toContain('計画の確認')
    }
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('同じ保存用生成器の再利用でも結果を保持する', async () => {
    const { create, llm } = fake(), generator = new MinutesGenerator(llm)
    await generator.generate([segment('1')], brief, 'ja')
    await generator.generate([segment('1')], brief, 'ja')
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('Live生成中の保存は同じ要求を待ち、追加発言だけ新しく生成する', async () => {
    const { create, llm } = fake(), cache = new MinutesGenerationCache()
    let resolve!: () => void
    create.mockImplementationOnce(request => new Promise(done => { resolve = () => done(answer(request)) }))
    const options = { cache, sourceChunkMaxChars: 120, sourceChunkMaxTokens: 200 }
    const live = new DetailedMinutesGenerator(llm, options), save = new MinutesGenerator(llm, options)
    const a = live.generate([segment('1')], brief, 'ja')
    await tick()
    const b = save.generate([segment('1'), segment('2', '新しい要件を確認した。')], brief, 'ja')
    await tick()
    expect(create).toHaveBeenCalledTimes(1)
    resolve()
    await Promise.all([a,b])
    expect(create).toHaveBeenCalledTimes(2)
    expect(JSON.parse(create.mock.calls[1][0].messages.at(-1)!.content).evidence[0].evidenceId).toBe('E2')
  })

  it('失敗要求も同時実行をまとめ、次の保存では成功するまで再試行する', async () => {
    const { create, llm } = fake(), cache = new MinutesGenerationCache()
    let reject!: (error: Error) => void
    create.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail }))
    const a = new MinutesGenerator(llm, { cache }).generate([segment('1')], brief, 'ja')
    await tick()
    const b = new MinutesGenerator(llm, { cache }).generate([segment('1')], brief, 'ja')
    await tick()
    reject(new Error('temporary model failure'))
    expect((await Promise.all([a,b])).every(value => value.includes('要約できませんでした'))).toBe(true)
    expect(create).toHaveBeenCalledTimes(1)
    await new MinutesGenerator(llm, { cache }).generate([segment('1')], brief, 'ja')
    expect(create).toHaveBeenCalledTimes(2)
  })

  it('model/provider・言語・brief・原文・次会議を区別する', async () => {
    const { create, llm } = fake(), cache = new MinutesGenerationCache()
    const run = (model: Llm, source = [segment('1')], meetingBrief = brief, lang: 'ja' | 'zh' = 'ja', shared = cache) =>
      new MinutesGenerator(model, { cache: shared }).generate(source, meetingBrief, lang)
    await run(llm)
    await run({ ...llm, qualityModel: 'changed-model' })
    await run({ ...llm, provider: 'commercial-metered' })
    await run(llm, [segment('1', '変更後の条件を確認した。')])
    await run(llm, undefined, { ...brief, agenda: '新議題' })
    await run(llm, undefined, undefined, 'zh')
    await run(llm, undefined, undefined, 'ja', new MinutesGenerationCache())
    expect(create.mock.calls.length).toBeGreaterThanOrEqual(7)
    expect(create.mock.calls.some(([request]) => request.messages[0].content.includes('中文'))).toBe(true)
  })

  it('明示再生成を旧in-flightの遅着結果で巻き戻さない', async () => {
    const { create, llm } = fake(), cache = new MinutesGenerationCache()
    let resolve!: () => void
    create.mockImplementationOnce(request => new Promise(done => { resolve = () => done(answer(request, '古い生成の内容を確認した。')) }))
    const generator = new DetailedMinutesGenerator(llm, { cache })
    const old = generator.generateDocument([segment('1')], brief, 'ja')
    await tick()
    await generator.generateDocument([segment('1')], brief, 'ja', { rebuild: true })
    resolve()
    await old
    const saved = await new MinutesGenerator(llm, { cache }).generate([segment('1')], brief, 'ja')
    expect(saved).toContain('予算と納期について協議した。')
    expect(saved).not.toContain('古い生成の内容')
    expect(create).toHaveBeenCalledTimes(2)
  })
})
