/**
 * src/main/pipeline/translate/openai(LlmTranslator)のモック。
 * `vi.mock('../src/main/pipeline/translate/openai', () => import('./helpers/translatorMock'))`
 */
export interface TranslateCall {
  text: string
  targetLang: string
}

export const translateCalls: TranslateCall[] = []

export class LlmTranslator {
  constructor(_llm: unknown) {}

  async *translateStream(req: { text: string; targetLang: string }): AsyncGenerator<string> {
    translateCalls.push({ text: req.text, targetLang: req.targetLang })
    yield `${req.targetLang}訳:${req.text}`
  }
}

export function resetTranslatorMock(): void {
  translateCalls.length = 0
}
