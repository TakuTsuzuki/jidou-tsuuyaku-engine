/**
 * src/main/pipeline/translate/openai(LlmTranslator)のモック。
 * `vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))`
 */
export interface TranslateCall {
  text: string
  targetLang: string
}

export const translateCalls: TranslateCall[] = []
let translateError: Error | null = null
let translateStreamFactory: ((req: TranslateCall) => AsyncIterable<string>) | null = null

export class LlmTranslator {
  readonly name = 'mock-translator'
  constructor(_llm: unknown) {}

  async *translateStream(req: { text: string; targetLang: string }): AsyncGenerator<string> {
    translateCalls.push({ text: req.text, targetLang: req.targetLang })
    if (translateError) throw translateError
    if (translateStreamFactory) {
      yield* translateStreamFactory(req)
      return
    }
    yield `${req.targetLang}訳:${req.text}`
  }
}

export function resetTranslatorMock(): void {
  translateCalls.length = 0
  translateError = null
  translateStreamFactory = null
}

export function setTranslatorError(error: Error | null): void { translateError = error }

export function setTranslatorStreamFactory(
  factory: ((req: TranslateCall) => AsyncIterable<string>) | null
): void {
  translateStreamFactory = factory
}
