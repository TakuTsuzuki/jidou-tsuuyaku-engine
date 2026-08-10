export type KokoroVocab = Record<string, number>
export type KokoroDebugLogger = (message: string) => void

/** tokenizer.json model.vocabの1音素1id規約で、ONNX入力用id列を作る。 */
export function tokenizePhonemes(
  phonemes: string,
  vocab: KokoroVocab,
  maxTokens = 510,
  debug: KokoroDebugLogger = (message) => console.debug(message)
): number[] {
  if (maxTokens < 2) throw new Error(`Kokoro maxTokens must be at least 2: ${maxTokens}`)
  const ids: number[] = []
  const unknown = new Set<string>()
  for (const phoneme of phonemes) {
    const id = vocab[phoneme]
    if (id === undefined) unknown.add(phoneme)
    else ids.push(id)
  }
  if (unknown.size > 0) {
    debug(`[kokoro] vocab外音素を除去: ${JSON.stringify([...unknown].join(''))}`)
  }
  return [0, ...ids.slice(0, maxTokens - 2), 0]
}
