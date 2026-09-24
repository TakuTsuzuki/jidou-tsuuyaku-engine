import { describe, expect, it, vi } from 'vitest'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import type { Llm } from '../src/main/pipeline/llm'
import { config } from '../src/main/config'
import { minutesUnavailableText } from '@shared/minutesLanguage'

const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
const segments = ['予算を百万円に決定しました。', '来月の発売日はまだ未定です。', '安全確認は田中さんが担当します。']
  .map((text, i) => ({ id: `s${i}`, text, speaker: 'S1', startMs: i * 1000, lang: 'ja' as const, isFinal: true }))
// One public utterance per chunk isolates deadline ownership from chunk sizing.
const limits = { sourceChunkMaxChars: 120, sourceChunkMaxTokens: 200 }
type Request = { structuredOutput?: string; messages: Array<{ content: string }> }
function timedModel(sourceDelays: number[], editDelay = 2000) {
  let sourceIndex = 0
  const aborted: string[] = []
  const create = vi.fn((request: Request, options: { signal?: AbortSignal } = {}) => {
    const isSource = request.structuredOutput === 'minutes-v1'
    const delay = isSource ? sourceDelays[sourceIndex++] : editDelay
    const input = JSON.parse(request.messages.at(-1)!.content)
    const content = JSON.stringify(isSource ? { sections: input.evidence.map((entry: { text: string; evidenceId: string }) => ({
      title: entry.text, summary: `整理済み: ${entry.text}`, evidenceIds: [entry.evidenceId], details: []
    })) } : { overview: '予算、発売予定と安全確認を整理した。', checks: [] })
    return new Promise<{ choices: Array<{ message: { content: string } }> }>((resolve, reject) => {
      const signal = options.signal
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort)
        resolve({ choices: [{ message: { content } }] })
      }, delay)
      const abort = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        aborted.push(request.structuredOutput!)
        reject(new Error('public fake request aborted'))
      }
      signal?.addEventListener('abort', abort, { once: true })
      if (signal?.aborted) abort()
    })
  })
  const llm = { local: true, provider: 'apple', qualityModel: 'apple-fm', fastModel: 'apple-fm',
    client: { chat: { completions: { create } } } } as unknown as Llm
  return { llm, create, aborted }
}

describe('S49-5: source and final editing share one total deadline', () => {
  it('coverageのMT待機中も共有期限で取消し、先の要約を保持して次要求を開始しない', async () => {
    vi.useFakeTimers()
    try {
      const cache = new MinutesGenerationCache()
      let calls = 0, started = 0, aborts = 0
      const create = async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{ title: '計画',
        summary: ++calls === 1 ? '予算は未承認である。' : 'The launch date is undecided.', evidenceIds: [calls === 1 ? 'E1' : 'E2'], details: [] }] }) } }] })
      const minutesTranslator = { name: 'fake', async *translateStream({ signal }: { signal?: AbortSignal }) {
        started++
        await new Promise<never>((_, reject) => signal!.addEventListener('abort', () => { aborts++; reject(new Error('public fake MT cancelled')) }, { once: true }))
        yield ''
      } }
      const llm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as unknown as Llm
      const pending = new DetailedMinutesGenerator(llm, { cache, minutesTranslator }).generateDocument(segments.slice(0, 2), brief, 'ja', { deadlineMs: Date.now() + 1000 })
      await vi.advanceTimersByTimeAsync(1000)
      const result = await pending
      expect(result.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries)).toEqual(['予算は未承認である。'])
      expect(result.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
      expect({ calls, started, aborts }).toEqual({ calls: 2, started: 1, aborts: 1 })
      expect(cache.completed.size).toBe(0)
    } finally { vi.useRealTimers() }
  })
  it('60秒を超える原文要約も全体期限内なら完了し、成功結果を再利用する', async () => {
    vi.useFakeTimers()
    try {
      const { llm, create, aborted } = timedModel([25_000, 25_000, 25_000])
      const generator = new MinutesGenerator(llm, limits)
      const saved = generator.generate(segments, brief, 'ja')
      await vi.advanceTimersByTimeAsync(77_000)
      const markdown = await saved
      expect(markdown).not.toContain('未完了')
      expect(markdown).not.toContain('要約できませんでした')
      for (const segment of segments) expect(markdown).toContain(`整理済み: ${segment.text}`)
      expect(aborted).toEqual([])
      expect(create).toHaveBeenCalledTimes(4)
      expect(await generator.generate(segments, brief, 'ja')).toBe(markdown)
      expect(create).toHaveBeenCalledTimes(4)
    } finally { vi.useRealTimers() }
  })

  it('全体期限で自分の原文要求を取り消し、完了済み要約と未処理根拠を保持する', async () => {
    vi.useFakeTimers()
    try {
      const { llm, create, aborted } = timedModel([25_000, 25_000, 300_000])
      const cache = new MinutesGenerationCache()
      const saved = new MinutesGenerator(llm, { ...limits, cache }).generate(segments, brief, 'ja')
      await vi.advanceTimersByTimeAsync(299_999)
      expect(aborted).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(aborted).toEqual(['minutes-v1'])
      const markdown = await saved
      expect(markdown).toContain('最終整理は一部未完了')
      expect(markdown).toContain('要約できませんでした')
      expect(markdown).toContain(`整理済み: ${segments[0].text}`)
      expect(markdown).toContain(`整理済み: ${segments[1].text}`)
      expect(markdown).toContain('<!-- sources: s2 -->')
      expect(markdown).not.toContain(`整理済み: ${segments[2].text}`)
      expect(create).toHaveBeenCalledTimes(3)
      const cached = await new DetailedMinutesGenerator(llm, { ...limits, cache })
        .generateDocument(segments, brief, 'ja', { deadlineMs: Date.now() })
      expect(cached.document.sections.filter(section => !section.unavailable)).toHaveLength(2)
      expect(cached.evidence.map(entry => entry.text)).toEqual(segments.map(segment => segment.text))
      expect(create).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  it('原文後の編集にも同じ期限を適用し、期限切れで原文要約を失わない', async () => {
    vi.useFakeTimers()
    try {
      const { llm, create, aborted } = timedModel([25_000, 25_000, 25_000], 250_000)
      const saved = new MinutesGenerator(llm, limits).generate(segments, brief, 'ja')
      await vi.advanceTimersByTimeAsync(300_000)
      expect(aborted).toEqual(['minutes-edit-v1'])
      const markdown = await saved
      expect(markdown).toContain('最終整理は一部未完了')
      expect(markdown).not.toContain('要約できませんでした')
      for (const segment of segments) expect(markdown).toContain(`整理済み: ${segment.text}`)
      expect(create).toHaveBeenCalledTimes(4)
    } finally { vi.useRealTimers() }
  })

  it('保存側の全体期限でも進行中のLive要求を取り消さず、完了後に再利用する', async () => {
    vi.useFakeTimers()
    try {
      const { llm, create, aborted } = timedModel([350_000])
      const cache = new MinutesGenerationCache()
      const live = new DetailedMinutesGenerator(llm, { ...limits, cache }).generateDocument(segments.slice(0, 1), brief, 'ja')
      const generator = new MinutesGenerator(llm, { ...limits, cache })
      const saved = generator.generate(segments.slice(0, 1), brief, 'ja')
      await vi.advanceTimersByTimeAsync(300_000)
      expect(await saved).toContain('要約できませんでした')
      expect(aborted).toEqual([])
      expect(create.mock.calls[0][1]!.signal!.aborted).toBe(false)
      expect(create).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(50_000)
      expect((await live).document.sections[0].unavailable).not.toBe(true)
      const retry = generator.generate(segments.slice(0, 1), brief, 'ja')
      await vi.advanceTimersByTimeAsync(2000)
      expect(await retry).not.toContain('未完了')
      expect(create).toHaveBeenCalledTimes(2)
      expect(aborted).toEqual([])
    } finally { vi.useRealTimers() }
  })

  it('補完要求の取消完了が期限より遅くても、そのownerの既知の部分要約を保持する', async () => {
    vi.useFakeTimers()
    try {
      const cache = new MinutesGenerationCache()
      let calls = 0, aborts = 0
      const create = vi.fn((_request: Request, { signal }: { signal: AbortSignal }) => {
        if (++calls === 1) return Promise.resolve({ choices: [{ message: { content: JSON.stringify({
          sections: [{ title: '予算', summary: '予算を百万円に決定した。', evidenceIds: ['E1'], details: [] }]
        }) } }] })
        return new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => {
          aborts++
          setTimeout(() => reject(new Error('public fake delayed cancellation')), 10)
        }, { once: true }))
      })
      const llm = { local: true, provider: 'apple', qualityModel: 'fake', client: { chat: { completions: { create } } } } as unknown as Llm
      const generated = new DetailedMinutesGenerator(llm, { cache }).generateDocument(segments.slice(0, 2), brief, 'ja', { deadlineMs: Date.now() + 1000 })
      await vi.advanceTimersByTimeAsync(1000)
      const result = await generated
      expect(result.document.sections.filter(section => !section.unavailable).flatMap(section => section.summaries))
        .toEqual(['予算を百万円に決定した。'])
      expect(result.document.sections.filter(section => section.unavailable).flatMap(section => section.evidenceIds)).toEqual(['E2'])
      expect(result.evidence.map(entry => entry.text)).toEqual(segments.slice(0, 2).map(segment => segment.text))
      expect(aborts).toBe(1)
      expect(create).toHaveBeenCalledTimes(2)
      expect(cache.completed.size).toBe(0)
      await vi.advanceTimersByTimeAsync(10)
      expect(cache.pending.size).toBe(0)
      expect(cache.completed.size).toBe(0)
    } finally { vi.useRealTimers() }
  })
})

describe('M2(監査 2026-09-24): cloud の停止後議事録も必ず終端する', () => {
  type CloudRequest = { messages: Array<{ content: string }> }
  const cloudLlm = (create: unknown): Llm => ({ local: false, qualityModel: 'cloud-fake', fastModel: 'cloud-fake',
    client: { chat: { completions: { create } } } } as unknown as Llm)
  const budgetFor = (chunks: number): number =>
    Math.max(config.liveMinutes.finalCloudBudget.minimumMs, chunks * config.liveMinutes.finalCloudBudget.perChunkMs)

  it('応答しない cloud モデルでも期限で要求を取り消し、生成できなかった区間を明示して返す', async () => {
    vi.useFakeTimers()
    try {
      let aborts = 0
      const create = vi.fn((_request: CloudRequest, options: { signal?: AbortSignal } = {}) =>
        new Promise((_, reject) => {
          options.signal?.addEventListener('abort', () => { aborts++; reject(new Error('public fake request aborted')) }, { once: true })
        }))
      let settled = false
      const saved = new MinutesGenerator(cloudLlm(create), limits).generate(segments, brief, 'ja')
        .then((markdown) => { settled = true; return markdown })
      await vi.advanceTimersByTimeAsync(budgetFor(segments.length) - 1)
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(1)
      const markdown = await saved
      expect(markdown).toContain(minutesUnavailableText('ja')[0])
      // 期限後の区切りは要求を始めない
      expect(create).toHaveBeenCalledTimes(1)
      expect(aborts).toBe(1)
    } finally { vi.useRealTimers() }
  })

  it('区切りの多い会議は期限を区切りの数に比例して延ばし、正常な生成を最低期限で切らない', async () => {
    vi.useFakeTimers()
    try {
      const many = Array.from({ length: 10 }, (_, i) => ({
        id: `m${i}`, text: `議題${i}について合意しました。`, speaker: 'S1', startMs: i * 1000, lang: 'ja' as const, isFinal: true
      }))
      const perChunkMs = 50_000 // 10区切り×50秒=500秒 > 最低期限
      expect(many.length * perChunkMs).toBeGreaterThan(config.liveMinutes.finalCloudBudget.minimumMs)
      const create = vi.fn((request: CloudRequest) => new Promise((resolve) => setTimeout(() => {
        const input = JSON.parse(request.messages.at(-1)!.content)
        resolve({ choices: [{ message: { content: JSON.stringify({ sections: input.evidence.map((entry: { text: string; evidenceId: string }) => ({
          title: entry.text, summary: `整理済み: ${entry.text}`, evidenceIds: [entry.evidenceId], details: []
        })) }) } }] })
      }, perChunkMs)))
      const saved = new MinutesGenerator(cloudLlm(create), limits).generate(many, brief, 'ja')
      await vi.advanceTimersByTimeAsync(many.length * perChunkMs)
      const markdown = await saved
      expect(markdown).not.toContain(minutesUnavailableText('ja')[0])
      for (const segment of many) expect(markdown).toContain(`整理済み: ${segment.text}`)
    } finally { vi.useRealTimers() }
  })
})

