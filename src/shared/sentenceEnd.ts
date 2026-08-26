/**
 * S16-3: simul系と会議文脈圧縮で共有する文末記号の単一定義。
 *
 * playbackPositionのラテン記号は「直後が空白のときだけ」という用途固有規則を持つため、
 * その判定はここへ統合しない。
 */
export const SENTENCE_END_CHARACTERS = '。．.!?！？' as const

const sentenceEndCharacters: ReadonlySet<string> = new Set(SENTENCE_END_CHARACTERS)

export function isSentenceEnd(char: string): boolean {
  return char.length === 1 && sentenceEndCharacters.has(char)
}

export function lastSentenceEndIndex(text: string): number {
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (isSentenceEnd(text[i])) return i
  }
  return -1
}
