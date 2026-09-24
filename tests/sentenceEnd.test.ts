// S16-3: simul系で使う文末記号の単一定義
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SENTENCE_END_CHARACTERS,
  isSentenceEnd,
  lastSentenceEndIndex
} from '../src/shared/sentenceEnd'

describe('S16-3 sentenceEnd: 文末記号の単一定義', () => {
  it('日本語・中国語・韓国語・ラテン文字で使う終端記号を判定する', () => {
    expect(SENTENCE_END_CHARACTERS).toBe('。．.!?！？')
    for (const char of ['。', '．', '.', '!', '?', '！', '？']) {
      expect(isSentenceEnd(char), char).toBe(true)
    }
    for (const char of ['', '、', ',', '文', '!?']) {
      expect(isSentenceEnd(char), char).toBe(false)
    }
  })

  it('最後の文末記号のindexを返し、存在しなければ-1を返す', () => {
    expect(lastSentenceEndIndex('第一句。第二句！続き')).toBe(7)
    expect(lastSentenceEndIndex('질문입니까? 다음')).toBe(5)
    expect(lastSentenceEndIndex('文末なし')).toBe(-1)
  })

  it('sentenceChunk・IncrementalTranslator・contextDigestが共有定義をimportする', () => {
    const consumers = [
      'src/shared/simul/sentenceChunk.ts',
      'src/main/pipeline/simul/IncrementalTranslator.ts',
      'src/main/pipeline/context/contextDigest.ts'
    ]

    for (const path of consumers) {
      const source = readFileSync(join(process.cwd(), path), 'utf8')
      expect(source, path).toMatch(
        /from ['"](?:@shared\/sentenceEnd|(?:\.\/|\.\.\/)sentenceEnd)['"]/u
      )
      expect(source, path).not.toMatch(/const SENTENCE_END\s*=/u)
    }
  })
})
