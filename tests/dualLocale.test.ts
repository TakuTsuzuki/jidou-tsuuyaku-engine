import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { AppleHelperEvent, AppleHelperToken } from '../src/main/pipeline/stt/appleSpeech'
import { DUAL_LOCALE, DualLocaleArbiter, DualLocaleLane, LanguageStream, splitRegions } from '../src/main/pipeline/stt/dualLocale'
import type { SttEvent } from '../src/main/pipeline/stt/SttProvider'

/**
 * 公開合成音声(macOS say: Samantha en-US / Kyoko ja-JP。英日8文を1秒間隔で交互)を、製品の
 * stt-apple(streaming-v6、並走言語+速報)で実時間認識した記録。`atMs`はhelperの出力を受け取った
 * 時刻。app1/app2は開発版アプリで0.25秒ずつ注入したとき、replayは50msずつ流したとき。
 */
function replay(name: string, primary: string, secondary: string) {
  const lines = readFileSync(`tests/fixtures/dualLocale.${name}.ndjson`, 'utf8').trim().split('\n')
  const lane = new DualLocaleLane(primary, secondary, true)
  const finals: SttEvent[] = []
  const drafts: SttEvent[] = []
  const take = (events: SttEvent[]): void => {
    for (const event of events) {
      if (!event.isFinal) drafts.push(event)
      else if (event.text) finals.push(event)
    }
  }
  let deadline: number | null = null
  for (const line of lines) {
    const { atMs, event } = JSON.parse(line) as { atMs: number; event: AppleHelperEvent }
    while (deadline !== null && deadline <= atMs) { take(lane.tick(deadline)); deadline = lane.nextDeadline() }
    take(lane.push(event, atMs))
    deadline = lane.nextDeadline()
  }
  take(lane.finish(Number.MAX_SAFE_INTEGER))
  return { finals: finals.map(({ lang, text }) => ({ lang, text })), drafts }
}

const SPOKEN = [
  { lang: 'en', text: 'The next meeting is on Monday.' },
  { lang: 'en', text: 'Please share the documents before the meeting.' },
  { lang: 'ja', text: '次回の会議は月曜日です。' },
  { lang: 'ja', text: '資料を先に共有してください。' },
  { lang: 'en', text: 'I think the budget looks reasonable, but we should confirm the delivery schedule.' },
  { lang: 'ja', text: /^はい、?そうですね。$/ },
  { lang: 'en', text: 'Yes, exactly.' },
  { lang: 'ja', text: /^納期については来週までに確認して改めてご連絡(いた)?します。?$/ },
  { lang: 'ja', text: /^ありが(と)?うございます。$/ },
  { lang: 'en', text: 'Okay, thank you.' }
]

/** 当て字の兆候: 日本語の行のラテン文字、英語の行の日本語のローマ字化 */
const transliteration = (event: SttEvent): boolean =>
  event.lang === 'ja' ? /[A-Za-z]/.test(event.text) : /kinitsu|Arivato|zaimas|Destiny|Yesaty|golend/.test(event.text)

describe('S62-5 dual-locale lane (recorded Apple output)', () => {
  it.each([
    ['en-primary.replay', 'en', 'ja'],
    ['ja-primary.replay', 'ja', 'en'],
    ['ja-primary.app1', 'ja', 'en'],
    ['ja-primary.app2', 'ja', 'en']
  ])('%s: every sentence is written in the language it was spoken, in the order it was spoken', (name, primary, secondary) => {
    const { finals, drafts } = replay(name, primary, secondary)
    expect(finals).toHaveLength(SPOKEN.length)
    finals.forEach((final, index) => {
      expect(final.lang).toBe(SPOKEN[index].lang)
      if (typeof SPOKEN[index].text === 'string') expect(final.text).toBe(SPOKEN[index].text)
      else expect(final.text).toMatch(SPOKEN[index].text)
    })
    expect(drafts.filter(transliteration)).toEqual([])
  })
})

const token = (text: string, startMs: number, endMs: number, confidence?: number): AppleHelperToken =>
  ({ text, startMs, endMs, ...(confidence === undefined ? {} : { confidence }) })
const final = (stream: AppleHelperEvent['stream'], tokens: AppleHelperToken[], endMs: number): AppleHelperEvent => ({
  type: 'final', stream, text: tokens.map(t => t.text).join(''), startMs: tokens[0]?.startMs ?? 0, endMs,
  finalizedThroughMs: endMs, tokens
})
const partial = (stream: AppleHelperEvent['stream'], text: string, startMs: number, endMs: number): AppleHelperEvent =>
  ({ type: 'partial', stream, text, startMs, endMs })

describe('S62-5 LanguageStream (the same rules for both languages)', () => {
  it('drops the other language transliterated into Latin from a Japanese draft', () => {
    const ja = new LanguageStream('ja', 'en')
    ja.pushFast(partial('secondary-fast', 'The next meating is on Monday.次回の会議は', 0, 5000))
    expect(ja.draft(false, [])?.text).toBe('次回の会議は')
    ja.pushFast(partial('secondary-fast', 'Yesaty', 0, 5000))
    expect(ja.draft(false, [])).toBeNull()
  })

  it('hides a finished phrase with low confidence and a Latin draft while the other side hears its own script', () => {
    const en = new LanguageStream('en', 'ja')
    en.pushFast(final('fast', [token('Hi, so, Destiny.', 0, 1000, 0.54)], 1000))
    expect(en.draft(false, [])).toBeNull()
    en.pushFast(partial('fast', 'No, kinitsuite', 1000, 2000))
    expect(en.draft(true, [])).toBeNull()
    expect(en.draft(false, [])?.text).toBe('No, kinitsuite')
  })

  it('does not show a draft in time the other language already took', () => {
    const en = new LanguageStream('en', 'ja')
    en.pushFast(final('secondary-fast', [token('Hi, so Destiny.', 1000, 2000, 0.62)], 2000))
    expect(en.draft(false, [{ startMs: 900, endMs: 2100 }])).toBeNull()
  })

  it('trusts a finished sentence by confidence, or by script when there is no confidence', () => {
    const en = new LanguageStream('en', 'ja')
    en.pushFast(final('secondary-fast', [token('Arivato go zaimas.', 0, 1000, 0.22)], 1000))
    expect(en.trusted({ startMs: 0, endMs: 1000 })).toBeNull()
    const ja = new LanguageStream('ja', 'en')
    ja.pushFast(partial('secondary-fast', 'はい、そうですね。', 0, 1200))
    const first = ja.trusted({ startMs: 0, endMs: 1200 })
    expect(first?.text).toBe('はい、そうですね。')
    first!.commit()
    // 文末記号のない続きは、まだ話している途中なので使わない
    ja.pushFast(partial('secondary-fast', 'はい、そうですね。納期について', 0, 2000))
    expect(ja.trusted({ startMs: 1200, endMs: 2000 })).toBeNull()
  })

  it('consumes a filler before the words a final confirmed, and filler phrases left before it', () => {
    const en = new LanguageStream('en', 'ja')
    en.pushFast(final('fast', [token('er.', 0, 300, 0.4)], 300))
    en.pushFast(partial('fast', 'er. y. We have missed a lot of sales.', 400, 3000))
    en.consume({ text: 'We have missed a lot of sales.', lang: 'en', startMs: 900, endMs: 3000 })
    expect(en.draft(false, [])).toBeNull()
  })

  it('consumes a draft that says the same thing as a final even when the draft wobbles', () => {
    const ja = new LanguageStream('ja', 'en')
    ja.pushFast(partial('fast', '資料を先に共有してくささい。', 0, 2000))
    ja.consume({ text: '資料を先に共有してください。', lang: 'ja', startMs: 0, endMs: 2000 })
    expect(ja.draft(false, [])).toBeNull()
    const en = new LanguageStream('en', 'ja')
    en.pushFast(partial('secondary-fast', 'I think the budget', 3000, 4000))
    en.consume({ text: 'Please share the documents before the meeting.', lang: 'en', startMs: 1000, endMs: 3500 })
    expect(en.draft(false, [])?.text).toBe('I think the budget')
  })
})

describe('S62-5 DualLocaleArbiter', () => {
  it('confirms a confident primary sentence without waiting for the other language', () => {
    const arbiter = new DualLocaleArbiter('en', 'ja')
    const out = arbiter.push(final('accurate', [token('Hello there.', 0, 900, 0.95)], 1000), 0)
    expect(out.finals).toEqual([{ text: 'Hello there.', lang: 'en', startMs: 500, endMs: 900 }])
  })

  it('fills time the primary did not understand with a trusted sentence of the other language', () => {
    const arbiter = new DualLocaleArbiter('en', 'ja')
    arbiter.push(partial('secondary-fast', '納期について確認します。', 0, 1500), 0)
    const out = arbiter.push(final('accurate', [token('No, kinitsuite.', 0, 1500, 0.1)], 1600), 100)
    expect(out.finals).toEqual([expect.objectContaining({ text: '納期について確認します。', lang: 'ja' })])
  })

  it('keeps a weak primary sentence at once when the other language is not saying anything there', () => {
    const arbiter = new DualLocaleArbiter('en', 'ja')
    const out = arbiter.push(final('accurate', [token('Hello', 0, 400, 0.6), token(' there.', 400, 800, 0.6)], 900), 0)
    expect(out.finals).toEqual([expect.objectContaining({ text: 'Hello there.', lang: 'en' })])
  })

  it('keeps a weak primary sentence when the other language, compared later, is not clearly better', () => {
    const arbiter = new DualLocaleArbiter('ja', 'en')
    arbiter.push(partial('secondary-fast', 'Hello', 0, 800), 0)
    expect(arbiter.push(final('accurate', [token('こんにちは', 0, 800, 0.6)], 900), 0).finals).toEqual([])
    const out = arbiter.push(final('secondary', [token('Hello', 0, 800, 0.62)], 900), 100)
    expect(out.finals).toEqual([expect.objectContaining({ text: 'こんにちは', lang: 'ja' })])
  })

  it('holds a later confirmation until earlier time is decided; after HOLD_MS both are decided, in order', () => {
    const arbiter = new DualLocaleArbiter('en', 'ja')
    arbiter.push(partial('secondary-fast', 'はい', 0, 800), 0)
    arbiter.push(final('accurate', [token('Hi,', 0, 800, 0.4)], 900), 0)
    const later = arbiter.push(final('accurate', [token(' Thanks.', 1000, 1500, 0.95)], 1600), 100)
    expect(later.finals).toEqual([])
    const timeout = arbiter.tick(100 + DUAL_LOCALE.HOLD_MS)
    expect(timeout.finals).toEqual([
      expect.objectContaining({ text: 'Hi,', lang: 'en' }),
      expect.objectContaining({ text: 'Thanks.', lang: 'en' })
    ])
  })

  it('waits for the primary accurate text when only the primary fast phrase marked the time as weak', () => {
    const arbiter = new DualLocaleArbiter('ja', 'en')
    expect(arbiter.push(final('fast', [token('あり', 0, 800, 0.5)], 900), 0).finals).toEqual([])
    const out = arbiter.push(final('accurate', [token('ありがとうございます。', 0, 1200, 0.9)], 1300), 100)
    expect(out.finals).toEqual([expect.objectContaining({ text: 'ありがとうございます。', lang: 'ja' })])
  })

  it('never keeps primary text that is not in the primary script (a Japanese lane writing "Yesaty")', () => {
    const arbiter = new DualLocaleArbiter('ja', 'en')
    arbiter.push(final('accurate', [token('Yesaty', 0, 900, 0.6)], 1000), 0)
    expect(arbiter.finish(10_000).finals).toEqual([])
  })

  it('asks for the other language to be finalized only when it falls far behind', () => {
    const arbiter = new DualLocaleArbiter('en', 'ja')
    arbiter.push(partial('secondary-fast', '納期に', 0, 900), 0)
    arbiter.push(final('accurate', [token('Kinitsu.', 0, 900, 0.1)], 1000), 0)
    expect(arbiter.wants()).toBeNull()
    const far = DUAL_LOCALE.MAX_SECONDARY_LAG_MS + 2_000
    arbiter.push(final('accurate', [token('Hello.', far - 500, far, 0.95)], far), 0)
    expect(arbiter.wants()).toBe(far)
  })

  it('splits primary finals at sentence ends and script changes', () => {
    const regions = splitRegions([token('Theeting', 0, 500), token('次', 500, 600), token('回。', 600, 700), token('はい', 700, 800)])
    expect(regions.map(region => region.map(t => t.text).join(''))).toEqual(['Theeting', '次回。', 'はい'])
  })
})

describe('S62-5 DualLocaleLane rows', () => {
  it('replaces the draft row with the final it becomes, and retracts a row that has nothing left', () => {
    const lane = new DualLocaleLane('en', 'ja', true)
    const draft = lane.push(partial('secondary-fast', '納期について確認します。', 0, 1500), 0)
    expect(draft).toEqual([expect.objectContaining({ utteranceId: 'apple-2nd-0', isFinal: false })])
    const decided = lane.push(final('accurate', [token('No, kinitsuite.', 0, 1500, 0.1)], 1600), 100)
    expect(decided).toEqual([
      expect.objectContaining({ utteranceId: 'apple-2nd-0', text: '納期について確認します。', isFinal: true, lang: 'ja' })
    ])
  })

  it('does not show the other language drafts when the lane is not allowed to (own-mic lane)', () => {
    const lane = new DualLocaleLane('ja', 'en', false)
    expect(lane.push(partial('secondary-fast', 'Hello there', 0, 800), 0)).toEqual([])
  })
})

describe('S62-5/L-A4: カタカナだけの真正な発話を、文字種だけで両言語から落とさない', () => {
  const finals = (events: SttEvent[]): Array<{ text: string; lang: string | undefined }> =>
    events.filter(event => event.isFinal && event.text).map(({ text, lang }) => ({ text, lang }))

  it.each(['テスト。', 'サーバー。', 'オッケー。'])('日本語(主)×英語(並走)で高確信度の「%s」を、英語側に対抗が無ければ日本語として残す', (text) => {
    const lane = new DualLocaleLane('ja', 'en', true)
    const out: SttEvent[] = []
    out.push(...lane.push(final('fast', [token(text, 0, 900, 0.99)], 900), 900))
    out.push(...lane.push(final('accurate', [token(text, 0, 900, 0.99)], 900), 1000))
    out.push(...lane.finish(Number.MAX_SAFE_INTEGER))
    expect(finals(out)).toEqual([{ text, lang: 'ja' }])
  })

  it('英語の発話を日本語側がカタカナに当てた区間は、英語側の本文を採る(当て字抑制を保つ)', () => {
    const lane = new DualLocaleLane('ja', 'en', true)
    const out: SttEvent[] = []
    // 実物では英語側の速報が先に届き、英語がこの時間に何か言いかけていることを示す
    out.push(...lane.push(partial('secondary-fast', 'Okay', 0, 800), 800))
    out.push(...lane.push(final('accurate', [token('オケ。', 0, 900, 0.4)], 900), 900))
    out.push(...lane.push(final('secondary', [token('Okay.', 0, 900, 0.9)], 900), 1000))
    out.push(...lane.finish(Number.MAX_SAFE_INTEGER))
    expect(finals(out)).toEqual([{ text: 'Okay.', lang: 'en' }])
  })

  it('日本語側が高確信度のカタカナでも、英語側に本来の文字で確かな対抗があれば英語を採る(発話は消さない)', () => {
    const lane = new DualLocaleLane('ja', 'en', true)
    const out: SttEvent[] = []
    out.push(...lane.push(partial('secondary-fast', 'Okay', 0, 800), 800))
    out.push(...lane.push(final('accurate', [token('オッケー。', 0, 900, 0.95)], 900), 900))
    out.push(...lane.push(final('secondary', [token('Okay.', 0, 900, 0.8)], 900), 1000))
    out.push(...lane.finish(Number.MAX_SAFE_INTEGER))
    expect(finals(out)).toEqual([{ text: 'Okay.', lang: 'en' }])
  })

  it('確信度の低いカタカナだけの区間(雑音の当て字)は、対抗が無くても残さない', () => {
    const lane = new DualLocaleLane('ja', 'en', true)
    const out: SttEvent[] = []
    out.push(...lane.push(final('accurate', [token('ア。', 0, 400, 0.3)], 400), 400))
    out.push(...lane.finish(Number.MAX_SAFE_INTEGER))
    expect(finals(out)).toEqual([])
  })
})
