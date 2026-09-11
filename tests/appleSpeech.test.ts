import { describe, expect, it } from 'vitest'
import {
  AppleSttEventMapper,
  NdjsonBuffer,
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
  it('shows fast revisions immediately but only accurate results become final', () => {
    const mapper = new AppleSttEventMapper('ja')
    const p1 = mapper.map({ type: 'partial', stream: 'fast', text: '十万円', startMs: 0, endMs: 600 })
    const f1 = mapper.map({ type: 'final', stream: 'fast', text: '千万円です', startMs: 0, endMs: 1200 })
    const a1 = mapper.map({ type: 'final', stream: 'accurate', text: '百万円です。', startMs: 0, endMs: 1250, contentEndMs:1100 })
    expect(p1).toEqual([expect.objectContaining({utteranceId:'apple-0',text:'十万円',isFinal:false})])
    expect(f1).toEqual([expect.objectContaining({utteranceId:'apple-0',text:'千万円です',isFinal:false})])
    expect(a1).toEqual([expect.objectContaining({utteranceId:'apple-0',text:'百万円です。',isFinal:true})])
    expect(mapper.map({type:'partial',stream:'fast',text:'次の話',startMs:1300,endMs:1700}))
      .toEqual([expect.objectContaining({utteranceId:'apple-1',text:'次の話',isFinal:false})])
  })

  it('keeps a future draft when accurate final replaces several fast chunks', () => {
    const mapper = new AppleSttEventMapper('zh')
    mapper.map({type:'final',stream:'fast',text:'不能',startMs:0,endMs:400})
    mapper.map({type:'final',stream:'fast',text:'批准。',startMs:400,endMs:900})
    mapper.map({type:'partial',stream:'fast',text:'下周',startMs:950,endMs:1300})
    const events=mapper.map({type:'final',stream:'accurate',text:'不能批准。',startMs:0,endMs:920,contentEndMs:850})
    expect(events).toEqual([
      expect.objectContaining({utteranceId:'apple-0',isFinal:true,text:'不能批准。'}),
      expect.objectContaining({utteranceId:'apple-1',isFinal:false,text:'下周'})
    ])
    expect(mapper.map({type:'final',stream:'fast',text:'批准。',startMs:400,endMs:900})).toEqual([])
  })

  it('waits for token ranges instead of guessing where to cut a coarse volatile result', () => {
    const mapper = new AppleSttEventMapper('en')
    mapper.map({type:'partial',stream:'fast',text:'Old amount. Next topic.',startMs:0,endMs:2500})
    expect(mapper.map({type:'final',stream:'accurate',text:'Correct amount.',startMs:0,endMs:1500})).toEqual([])
    const events=mapper.map({type:'final',stream:'fast',text:'Old amount. Next topic.',startMs:0,endMs:2600,
      tokens:[{text:'Old amount.',startMs:0,endMs:1400},{text:' Next topic.',startMs:1600,endMs:2400}]})
    expect(events).toEqual([
      expect.objectContaining({utteranceId:'apple-0',isFinal:true,text:'Correct amount.'}),
      expect.objectContaining({utteranceId:'apple-1',isFinal:false,text:'Next topic.',startMs:1600})
    ])
  })

  it('does not resurrect committed words from late coarse updates or resend unchanged drafts', () => {
    const mapper = new AppleSttEventMapper('en')
    mapper.map({type:'final',stream:'fast',text:'First sentence.',startMs:0,endMs:1000})
    mapper.map({type:'final',stream:'accurate',text:'First sentence.',startMs:0,endMs:1000})
    expect(mapper.map({type:'partial',stream:'fast',text:'First sentence. Second',startMs:0,endMs:2000})).toEqual([])
    expect(mapper.map({type:'partial',stream:'fast',text:'Second',startMs:1000,endMs:2000})).toHaveLength(1)
    expect(mapper.map({type:'partial',stream:'fast',text:'Second',startMs:1000,endMs:2100})).toEqual([])
    expect(mapper.map({type:'final',stream:'accurate',text:'First sentence.',startMs:0,endMs:1000})).toEqual([])
  })

  it('continues later fast partials until the accurate speech range is covered by fast finals', () => {
    const mapper = new AppleSttEventMapper('en')
    mapper.map({type:'partial',stream:'fast',text:'A',startMs:0,endMs:1000})
    expect(mapper.map({type:'final',stream:'accurate',text:'A.',startMs:0,endMs:1500,contentEndMs:900})).toEqual([])
    expect(mapper.map({type:'partial',stream:'fast',text:'A B',startMs:0,endMs:2000}))
      .toEqual([expect.objectContaining({text:'A B',isFinal:false})])
    expect(mapper.map({type:'partial',stream:'fast',text:'A B C',startMs:0,endMs:3000}))
      .toEqual([expect.objectContaining({text:'A B C',isFinal:false})])
  })

  it('does not wait forever for mismatched trailing silence or suppress the next fast segment', () => {
    const mapper = new AppleSttEventMapper('en')
    mapper.map({type:'final',stream:'fast',text:'A.',startMs:0,endMs:1200})
    expect(mapper.map({type:'final',stream:'accurate',text:'A.',startMs:0,endMs:1380,contentEndMs:900}))
      .toEqual([expect.objectContaining({isFinal:true,text:'A.'})])
    expect(mapper.map({type:'partial',stream:'fast',text:'B',startMs:1200,endMs:2000}))
      .toEqual([expect.objectContaining({isFinal:false,text:'B',utteranceId:'apple-1'})])
    expect(mapper.map({type:'final',stream:'accurate',text:'A.',startMs:0,endMs:1380,contentEndMs:900})).toEqual([])
  })

  it('preserves already accurate finals if the fast stream ends without supplying token ranges', () => {
    const mapper = new AppleSttEventMapper('en')
    mapper.map({type:'partial',stream:'fast',text:'Wrong. Uncertain tail.',startMs:0,endMs:2000})
    expect(mapper.map({type:'final',stream:'accurate',text:'Correct.',startMs:0,endMs:1000})).toEqual([])
    expect(mapper.finish()).toEqual([expect.objectContaining({text:'Correct.',isFinal:true})])
    expect(mapper.finish()).toEqual([])
    expect(mapper.map({type:'final',stream:'fast',text:'Wrong.',startMs:0,endMs:2000})).toEqual([])
  })

  it('empty text and lifecycle events never become transcript events', () => {
    const mapper = new AppleSttEventMapper('zh')
    expect(mapper.map({ type: 'partial', stream:'fast', text: '  ' })).toEqual([])
    expect(mapper.map({ type: 'ready' })).toEqual([])
    expect(mapper.map({ type: 'error', message: 'boom' })).toEqual([])
    expect(mapper.map({ type: 'metrics', inputFrames: 320 })).toEqual([])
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
