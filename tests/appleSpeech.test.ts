import { describe, expect, it } from 'vitest'
import {
  AppleSttEventMapper,
  NdjsonBuffer,
  decideSttEngine,
  resolveAppleLocale
} from '../src/main/pipeline/stt/appleSpeech'

const LOCALES = { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN' }

describe('S21-2: resolveAppleLocale', () => {
  it('言語コードをconfigのロケール表で解決する', () => {
    expect(resolveAppleLocale('ja', LOCALES)).toBe('ja-JP')
    expect(resolveAppleLocale('zh', LOCALES)).toBe('zh-CN')
  })

  it('autoと未定義言語はnull(Apple経路対象外=whisper縮退)', () => {
    expect(resolveAppleLocale('auto', LOCALES)).toBeNull()
    expect(resolveAppleLocale('ko', LOCALES)).toBeNull()
  })

  it('R23: ロケール表の拡張だけで新言語が解決できる(コード側に言語分岐がない)', () => {
    expect(resolveAppleLocale('yue', { ...LOCALES, yue: 'yue-CN' })).toBe('yue-CN')
  })
})

describe('S21-3: decideSttEngine', () => {
  it('autoはApple対応ならappleSpeech、非対応はlocalWhisper', () => {
    expect(
      decideSttEngine({ engine: 'auto', language: 'ja', appleSupported: true })
    ).toBe('appleSpeech')
    expect(
      decideSttEngine({ engine: 'auto', language: 'ja', appleSupported: false })
    ).toBe('localWhisper')
  })

  it('言語autoは常にwhisper(SpeechTranscriberは単一ロケール前提)', () => {
    expect(
      decideSttEngine({ engine: 'auto', language: 'auto', appleSupported: true })
    ).toBe('localWhisper')
  })

  it('明示指定は自動判定より優先される', () => {
    expect(
      decideSttEngine({ engine: 'localWhisper', language: 'ja', appleSupported: true })
    ).toBe('localWhisper')
    expect(
      decideSttEngine({ engine: 'appleSpeech', language: 'zh', appleSupported: false })
    ).toBe('appleSpeech')
  })
})

describe('S21-4: AppleSttEventMapper(発話ID採番)', () => {
  it('partialは同一ID、finalで確定し次の発話は新IDになる', () => {
    const mapper = new AppleSttEventMapper('ja')
    const p1 = mapper.map({ type: 'partial', text: '来週の', startMs: 0, endMs: 800 })
    const p2 = mapper.map({ type: 'partial', text: '来週の金曜日', startMs: 0, endMs: 1500 })
    const f1 = mapper.map({ type: 'final', text: '来週の金曜日に行います。', startMs: 0, endMs: 3000 })
    const p3 = mapper.map({ type: 'partial', text: '次の', startMs: 3200, endMs: 3600 })

    expect(p1?.utteranceId).toBe('apple-0')
    expect(p2?.utteranceId).toBe('apple-0')
    expect(f1?.utteranceId).toBe('apple-0')
    expect(f1?.isFinal).toBe(true)
    expect(p3?.utteranceId).toBe('apple-1')
  })

  it('langはセッション言語を必ず載せる(言語ゲートS1-8が判定に使う)', () => {
    const mapper = new AppleSttEventMapper('zh')
    const event = mapper.map({ type: 'final', text: '预算审查', startMs: 0, endMs: 1000 })
    expect(event?.lang).toBe('zh')
  })

  it('空テキスト・ready・asset・errorイベントはSttEventにしない', () => {
    const mapper = new AppleSttEventMapper('en')
    expect(mapper.map({ type: 'partial', text: '  ' })).toBeNull()
    expect(mapper.map({ type: 'ready' })).toBeNull()
    expect(mapper.map({ type: 'asset', state: 'downloading' })).toBeNull()
    expect(mapper.map({ type: 'error', message: 'x' })).toBeNull()
  })
})

describe('S21-4: NdjsonBuffer(行跨ぎ復元)', () => {
  it('チャンク境界で切れた行を復元し、壊れた行は捨てる', () => {
    const buffer = new NdjsonBuffer()
    expect(buffer.push('{"type":"par')).toEqual([])
    const events = buffer.push('tial","text":"hello"}\nnot-json\n{"type":"ready"}\n')
    expect(events).toEqual([
      { type: 'partial', text: 'hello' },
      { type: 'ready' }
    ])
  })
})
