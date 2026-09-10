import { UI_LANGUAGES } from '@shared/uiLanguage'
import { describe, expect, it } from 'vitest'
import type { TranscriptSegment } from '../src/shared/types'
import {
  classifyTranslationFailure,
  decideTranslationRetry,
  parseTranslationRetryRequest,
  translationFailureText,
  TRANSLATION_FAILURE_REASONS
} from '../src/shared/translationRetry'
import { transcriptLines } from '../src/shared/transcriptView'

const zhSegment = (overrides: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  id: 'seg-zh-1', speaker: 'S1', lang: 'zh', text: '我们明天再讨论。', isFinal: true, startMs: 0, endMs: 900,
  ...overrides
})

describe('S66-2 訳失敗の再試行は既存のsegment状態機械の遷移として表す', () => {
  it('failed→queuedだけを遷移として認め、laneは元segmentの話者から導く(zh→ja)', () => {
    const failed = zhSegment({
      translationStates: { ja: 'failed' },
      translationOutcomes: { ja: { kind: 'failed', retryable: true, reason: 'dependency-unavailable' } }
    })
    const decision = decideTranslationRetry(failed, 'ja')
    expect(decision.kind).toBe('retry')
    if (decision.kind !== 'retry') return
    expect(decision.track).toBe('remote')
    expect(decision.lang).toBe('ja')
    expect(decision.segment.translationStates?.ja).toBe('queued')
    // Retry re-submits the same source language; no pair is hard-coded (CORE-4/CORE-5).
    expect(decision.segment.lang).toBe('zh')
    expect(decision.segment.text).toBe(failed.text)
  })

  it('me laneのsegmentはme trackへ戻る', () => {
    const decision = decideTranslationRetry(
      zhSegment({ speaker: 'me', lang: 'ja', translationStates: { zh: 'failed' } }), 'zh'
    )
    expect(decision).toMatchObject({ kind: 'retry', track: 'me', lang: 'zh' })
  })

  it('成功済み・実行中・待機中・未要求・不明segmentの再試行はno-op', () => {
    expect(decideTranslationRetry(zhSegment({ translationStates: { ja: 'done' }, translations: { ja: '明日また話しましょう。' } }), 'ja'))
      .toEqual({ kind: 'noop', because: 'done' })
    expect(decideTranslationRetry(zhSegment({ translationStates: { ja: 'running' } }), 'ja'))
      .toEqual({ kind: 'noop', because: 'in_flight' })
    expect(decideTranslationRetry(zhSegment({ translationStates: { ja: 'queued' } }), 'ja'))
      .toEqual({ kind: 'noop', because: 'in_flight' })
    expect(decideTranslationRetry(zhSegment(), 'ja')).toEqual({ kind: 'noop', because: 'not_requested' })
    expect(decideTranslationRetry(undefined, 'ja')).toEqual({ kind: 'noop', because: 'unknown_segment' })
    // Retrying the original language itself is meaningless and must not be scheduled.
    expect(decideTranslationRetry(zhSegment({ translationStates: { zh: 'failed' } }), 'zh'))
      .toEqual({ kind: 'noop', because: 'not_requested' })
  })

  it('非finalのsegmentは再試行しない(capture層の途中経過を再投入しない)', () => {
    expect(decideTranslationRetry(zhSegment({ isFinal: false, translationStates: { ja: 'failed' } }), 'ja'))
      .toEqual({ kind: 'noop', because: 'not_final' })
  })

  it('IPC payloadはsegmentIdとCore 12のlangだけを受け付ける', () => {
    expect(parseTranslationRetryRequest({ segmentId: 'seg-1', lang: 'ko' })).toEqual({ segmentId: 'seg-1', lang: 'ko' })
    expect(parseTranslationRetryRequest({ segmentId: 'seg-1', lang: 'auto' })).toBeNull()
    expect(parseTranslationRetryRequest({ segmentId: '', lang: 'ja' })).toBeNull()
    expect(parseTranslationRetryRequest(null)).toBeNull()
  })

  it('全failure reasonが全表示言語で短い理由文を持つ', () => {
    const seen = new Set<string>()
    for (const reason of TRANSLATION_FAILURE_REASONS) {
      for (const language of UI_LANGUAGES) {
        const text = translationFailureText(reason, language)
        expect(text.length).toBeGreaterThan(0)
        expect(text).not.toMatch(/stack|Error:|undefined/u)
        seen.add(`${language}:${text}`)
      }
    }
    expect(seen.size).toBe(TRANSLATION_FAILURE_REASONS.length * UI_LANGUAGES.length)
  })

  it('失敗分類はlistenと逐次通訳の両laneで同じ純関数を使う', () => {
    expect(classifyTranslationFailure(Object.assign(new Error('x'), { status: 401 })))
      .toEqual({ kind: 'failed', retryable: false, reason: 'unauthorized' })
    expect(classifyTranslationFailure(Object.assign(new Error('x'), { status: 429 })))
      .toEqual({ kind: 'failed', retryable: true, reason: 'rate-limited' })
    expect(classifyTranslationFailure(Object.assign(new Error('x'), { status: 503 })))
      .toEqual({ kind: 'failed', retryable: true, reason: 'dependency-unavailable' })
    expect(classifyTranslationFailure(new Error('translation-invalid-output')))
      .toEqual({ kind: 'failed', retryable: true, reason: 'invalid-output' })
    expect(classifyTranslationFailure(new Error('boom')))
      .toEqual({ kind: 'failed', retryable: true, reason: 'adapter-failed' })
  })
})

describe('S66-2 失敗した訳は発言ログの行として見える', () => {
  it('failed状態の訳slotは理由付きの行になり、原文は残る', () => {
    const lines = transcriptLines(
      zhSegment({
        translationStates: { ja: 'failed' },
        translationOutcomes: { ja: { kind: 'failed', retryable: true, reason: 'rate-limited' } }
      }),
      'translated_with_original',
      { meetingLang: 'zh', myLang: 'ja' }
    )
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatchObject({ lang: 'ja', text: null, isOriginal: false, failure: { reason: 'rate-limited', retryable: true } })
    expect(lines[1]).toMatchObject({ lang: 'zh', isOriginal: true })
  })

  it('outcomeだけでstateが無いsegmentは失敗行を出さない(内部観測は表示しない)', () => {
    const lines = transcriptLines(
      zhSegment({ translationOutcomes: { ja: { kind: 'failed', retryable: true, reason: 'rate-limited' } } }),
      'translated_with_original',
      { meetingLang: 'zh', myLang: 'ja' }
    )
    expect(lines).toHaveLength(1)
    expect(lines[0].isOriginal).toBe(true)
  })

  it('再試行でqueuedへ戻ると失敗行は生成中の行へ置き換わる', () => {
    const decision = decideTranslationRetry(zhSegment({ translationStates: { ja: 'failed' } }), 'ja')
    if (decision.kind !== 'retry') throw new Error('expected retry')
    const lines = transcriptLines(decision.segment, 'translated_with_original', { meetingLang: 'zh', myLang: 'ja' })
    expect(lines[0]).toMatchObject({ lang: 'ja', text: null })
    expect(lines[0].failure).toBeUndefined()
  })
})
