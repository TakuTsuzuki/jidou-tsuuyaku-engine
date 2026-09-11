import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AppleSttEventMapper,
  NdjsonBuffer,
  VolatileFinalizeScheduler,
  decideLocalSttEngine,
  parseAppleSpeechProbe,
  resolveAppleLocale
} from '../src/main/pipeline/stt/appleSpeech'

const LOCALES = { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN' }

describe('S62-1 Apple SpeechAnalyzer local provider selection', () => {
  it('explicit locale + installed asset uses Apple, without reinterpreting the language', () => {
    expect(resolveAppleLocale('ja', LOCALES)).toBe('ja-JP')
    expect(decideLocalSttEngine({
      engine: 'auto', language: 'ja', appleReadiness: 'installed'
    })).toBe('appleSpeech')
  })

  it('auto, unsupported, unknown, and supported-but-not-installed all keep Whisper available', () => {
    for (const appleReadiness of ['unsupported', 'unknown', 'supported'] as const) {
      expect(decideLocalSttEngine({ engine: 'auto', language: 'ja', appleReadiness }))
        .toBe('localWhisper')
    }
    expect(decideLocalSttEngine({
      engine: 'auto', language: 'auto', appleReadiness: 'installed'
    })).toBe('localWhisper')
    expect(resolveAppleLocale('auto', LOCALES)).toBeNull()
  })

  it('the explicit benchmark escape hatches remain strict', () => {
    expect(decideLocalSttEngine({
      engine: 'appleSpeech', language: 'zh', appleReadiness: 'unsupported'
    })).toBe('appleSpeech')
    expect(decideLocalSttEngine({
      engine: 'localWhisper', language: 'ja', appleReadiness: 'installed'
    })).toBe('localWhisper')
  })

  it('probe parsing is closed and does not promote merely-supported assets', () => {
    expect(parseAppleSpeechProbe(JSON.stringify({
      available: true,
      authorization: 'authorized',
      supported: { 'ja-JP': true, 'en-US': true },
      installed: { 'ja-JP': false, 'en-US': true }
    }), 'ja-JP')).toBe('supported')
    expect(parseAppleSpeechProbe(JSON.stringify({
      available: true,
      authorization: 'authorized',
      supported: { 'ja-JP': true },
      installed: { 'ja-JP': true }
    }), 'ja-JP')).toBe('installed')
    expect(parseAppleSpeechProbe('{broken', 'ja-JP')).toBe('unknown')
    expect(parseAppleSpeechProbe(JSON.stringify({
      available: false, supported: {}, installed: {}
    }), 'ja-JP')).toBe('unsupported')

  })
  it.each(['notDetermined', 'denied', 'restricted', 'unknown', undefined])(
    'SFSpeechRecognizer authorization %s does not gate installed SpeechAnalyzer assets',
    (authorization) => {
      const appleReadiness = parseAppleSpeechProbe(JSON.stringify({
        available: true,
        authorization,
        supported: { 'zh-CN': true },
        installed: { 'zh-CN': true }
      }), 'zh-CN')
      expect(appleReadiness).toBe('installed')
      expect(decideLocalSttEngine({ engine: 'auto', language: 'zh', appleReadiness }))
        .toBe('appleSpeech')
    }
  )

})

describe('S62-2 Apple helper event mapping', () => {
  it('volatile revisions share an id and the final advances to the next utterance', () => {
    const mapper = new AppleSttEventMapper('ja')
    const p1 = mapper.map({ type: 'partial', text: '来週の', startMs: 0, endMs: 600 })
    const p2 = mapper.map({ type: 'partial', text: '来週の金曜日', startMs: 0, endMs: 1200 })
    const f1 = mapper.map({
      type: 'final', text: '来週の金曜日に行います。', startMs: 0, endMs: 2100
    })
    const p3 = mapper.map({ type: 'partial', text: '次の', startMs: 2200, endMs: 2600 })

    expect([p1?.utteranceId, p2?.utteranceId, f1?.utteranceId])
      .toEqual(['apple-0', 'apple-0', 'apple-0'])
    expect(f1).toMatchObject({ isFinal: true, lang: 'ja', startMs: 0, endMs: 2100 })
    expect(p3?.utteranceId).toBe('apple-1')
  })

  it('empty text and lifecycle events never become transcript events', () => {
    const mapper = new AppleSttEventMapper('zh')
    expect(mapper.map({ type: 'partial', text: '  ' })).toBeNull()
    expect(mapper.map({ type: 'ready' })).toBeNull()
    expect(mapper.map({ type: 'error', message: 'boom' })).toBeNull()
    expect(mapper.map({ type: 'metrics', inputFrames: 320 })).toBeNull()
  })

  it('restores NDJSON split across arbitrary stdout chunks and drops malformed lines', () => {
    const lines = new NdjsonBuffer()
    expect(lines.push('{"type":"par')).toEqual([])
    expect(lines.push('tial","text":"hello"}\nnot-json\n{"type":"ready"}\n')).toEqual([
      { type: 'partial', text: 'hello' },
      { type: 'ready' }
    ])
  })
})

describe('S62-3 stable volatile finalization', () => {
  afterEach(() => vi.useRealTimers())

  it('requests finalization only after an eligible signature stays unchanged', () => {
    vi.useFakeTimers()
    const finalize = vi.fn()
    const scheduler = new VolatileFinalizeScheduler({
      stabilityMs: 300,
      minimumTextLength: 4,
      minimumRangeMs: 400
    }, finalize)

    scheduler.observe({ text: '来週の', startMs: 0, endMs: 500 })
    vi.advanceTimersByTime(200)
    scheduler.observe({ text: '来週の金曜日', startMs: 0, endMs: 1000 })
    vi.advanceTimersByTime(299)
    expect(finalize).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(finalize).toHaveBeenCalledOnce()
    expect(finalize).toHaveBeenCalledWith(1000)
  })

  it('identical duplicate events do not postpone the stability boundary', () => {
    vi.useFakeTimers()
    const finalize = vi.fn()
    const scheduler = new VolatileFinalizeScheduler({
      stabilityMs: 300,
      minimumTextLength: 4,
      minimumRangeMs: 400
    }, finalize)
    const event = { text: 'budget review', startMs: 0, endMs: 900 }

    scheduler.observe(event)
    vi.advanceTimersByTime(250)
    scheduler.observe(event)
    vi.advanceTimersByTime(50)
    expect(finalize).toHaveBeenCalledOnce()
  })

  it('short fragments never request finalization and provider final cancels a pending request', () => {
    vi.useFakeTimers()
    const finalize = vi.fn()
    const scheduler = new VolatileFinalizeScheduler({
      stabilityMs: 300,
      minimumTextLength: 4,
      minimumRangeMs: 400
    }, finalize)

    scheduler.observe({ text: 'a', startMs: 0, endMs: 900 })
    vi.advanceTimersByTime(500)
    scheduler.observe({ text: 'long enough', startMs: 0, endMs: 900 })
    scheduler.finalized()
    vi.advanceTimersByTime(500)
    expect(finalize).not.toHaveBeenCalled()
  })
})
