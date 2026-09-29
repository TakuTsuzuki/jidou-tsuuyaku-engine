// S16-3: simul系で使う文末記号の単一定義
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  SENTENCE_END_CHARACTERS,
  SENTENCE_END_PATTERN,
  TRAILING_SENTENCE_END_PATTERN,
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
      'src/main/pipeline/context/contextDigest.ts',
      // D-7(監査 2026-09-29): 全角の「．」を含まない独自の文字集合を持っていた
      'src/main/pipeline/translate/provisional.ts',
      'src/main/speak/transcriptAgent.ts',
      'src/main/pipeline/stt/dualLocale.ts'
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

describe('D-7(監査 2026-09-29): 文末の正規表現も単一定義から作る', () => {
  it('含む・末尾の2形とも全文末記号(全角の「．」を含む)を拾う', () => {
    for (const char of SENTENCE_END_CHARACTERS) {
      expect(SENTENCE_END_PATTERN.test(`文${char}続き`), char).toBe(true)
      expect(TRAILING_SENTENCE_END_PATTERN.test(`文${char}  `), char).toBe(true)
    }
    expect(SENTENCE_END_PATTERN.test('文末なし、読点だけ')).toBe(false)
    expect(TRAILING_SENTENCE_END_PATTERN.test('第一文．続き')).toBe(false)
  })
})

