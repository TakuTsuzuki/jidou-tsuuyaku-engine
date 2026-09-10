import { describe, expect, it, vi } from 'vitest'
import type { Llm } from '../src/main/pipeline/llm'
import type { TranslateRequest } from '../src/main/pipeline/translate/Translator'
import { LlmTranslator } from '../src/main/pipeline/translate/openai'

const request: TranslateRequest = {
  text: 'Do not ship the 12 units on Friday.', targetLang: 'zh', mode: 'subtitle',
  context: 'units means 台 in this meeting'
}

// Only the external SDK boundary is synthetic. The adapter and its prompts run unchanged.
function fixture(chunks: unknown[] = [{ choices: [{ delta: { content: '周五不要发货。' } }] }]) {
  const create = vi.fn(async (_request: unknown, _options: unknown) => (async function* () { yield* chunks })())
  const translator = new LlmTranslator({
    label: 'test-provider', fastModel: 'fast-fixture', qualityModel: 'quality-fixture', local: false,
    client: { chat: { completions: { create } } } as unknown as Llm['client']
  })
  return { translator, create }
}

async function collect(stream: AsyncIterable<string>): Promise<string[]> {
  const chunks: string[] = []
  for await (const chunk of stream) chunks.push(chunk)
  return chunks
}

describe('S2/S11 LlmTranslator: real adapter / synthetic SDK', () => {
  it.each([
    ['ja', '日本語'], ['en', 'English'], ['zh', '中文(简体)'], ['ko', '한국어'],
    ['es', 'Español'], ['fr', 'Français'], ['de', 'Deutsch'], ['pt', 'Português do Brasil'],
    ['hi', 'हिन्दी'], ['id', 'Bahasa Indonesia'], ['vi', 'Tiếng Việt'], ['ar', 'العربية']
  ] as const)('sends the requested %s target, original utterance and context', async (targetLang, language) => {
    const { translator, create } = fixture()
    const signal = new AbortController().signal
    await collect(translator.translateStream({ ...request, targetLang, signal }))
    expect(create).toHaveBeenCalledExactlyOnceWith({
      model: 'fast-fixture', stream: true,
      messages: [
        { role: 'system', content: expect.stringContaining(language) },
        { role: 'user', content: '<context>\nunits means 台 in this meeting\n</context>\n\n<utterance>\nDo not ship the 12 units on Friday.\n</utterance>' }
      ]
    }, { signal })
  })

  it('speak uses the requested language and style examples; subtitle keeps its own instruction', async () => {
    const { translator, create } = fixture()
    await collect(translator.translateStream({
      ...request, mode: 'speak', targetLang: 'fr',
      styleExamples: [{ source: 'Understood.', target: 'Bien compris.' }]
    }))
    const speak = create.mock.calls[0]![0] as { messages: { content: string }[] }
    expect(speak.messages[0]!.content).toContain('spoken Français')
    expect(speak.messages[1]!.content).toContain('<style_examples>\nSOURCE: Understood.\nTARGET: Bien compris.\n</style_examples>')
    await collect(translator.translateStream({ ...request, context: '' }))
    const subtitle = create.mock.calls[1]![0] as { messages: { content: string }[] }
    expect(subtitle.messages[0]!.content).toContain('同時通訳者')
    expect(subtitle.messages[0]!.content).not.toContain('Français')
    expect(subtitle.messages[1]!.content).toBe('<utterance>\nDo not ship the 12 units on Friday.\n</utterance>')
  })

  it('yields content incrementally, skips metadata/empty choices and never emits finish metadata', async () => {
    const { translator } = fixture([
      { choices: [] }, { choices: [{ delta: { role: 'assistant' } }] },
      { choices: [{ delta: { content: '周五' } }] },
      { choices: [{ delta: { content: '' } }] },
      { choices: [{ delta: { content: '不要发货。' } }] },
      { choices: [{ delta: { content: null }, finish_reason: 'stop' }] }
    ])
    const stream = translator.translateStream(request)[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ value: '周五', done: false })
    expect(await stream.next()).toEqual({ value: '不要发货。', done: false })
    expect(await stream.next()).toEqual({ value: undefined, done: true })
  })

  it('does not turn an empty provider stream into a fabricated translation', async () => {
    const { translator } = fixture([])
    expect(await collect(translator.translateStream(request))).toEqual([])
  })

  it('rejects cancellation before sending anything to the provider', async () => {
    const { translator, create } = fixture()
    const controller = new AbortController()
    const reason = new Error('meeting stopped')
    controller.abort(reason)
    await expect(collect(translator.translateStream({ ...request, signal: controller.signal }))).rejects.toBe(reason)
    expect(create).not.toHaveBeenCalled()
  })

  it('rejects cancellation between deltas and closes the provider iterator', async () => {
    const { translator, create } = fixture()
    const closed = vi.fn()
    create.mockImplementation(async () => (async function* () {
      try {
        yield { choices: [{ delta: { content: '周五' } }] }
        yield { choices: [{ delta: { content: 'late stale text' } }] }
      } finally { closed() }
    })())
    const controller = new AbortController()
    const stream = translator.translateStream({ ...request, signal: controller.signal })[Symbol.asyncIterator]()
    expect((await stream.next()).value).toBe('周五')
    const reason = new Error('language changed')
    controller.abort(reason)
    await expect(stream.next()).rejects.toBe(reason)
    expect(closed).toHaveBeenCalledOnce()
  })

  it('propagates provider rejection instead of returning success or retrying invisibly', async () => {
    const { translator, create } = fixture()
    const error = Object.assign(new Error('provider unavailable'), { status: 503 })
    create.mockRejectedValue(error)
    await expect(collect(translator.translateStream(request))).rejects.toBe(error)
    expect(create).toHaveBeenCalledOnce()
  })

  it('propagates a stream failure after delivering its preceding delta', async () => {
    const { translator, create } = fixture()
    const error = new Error('stream disconnected')
    create.mockImplementation(async () => (async function* () {
      yield { choices: [{ delta: { content: '周五' } }] }
      throw error
    })())
    const stream = translator.translateStream(request)[Symbol.asyncIterator]()
    expect(await stream.next()).toEqual({ value: '周五', done: false })
    await expect(stream.next()).rejects.toBe(error)
  })
})
