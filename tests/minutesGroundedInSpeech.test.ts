import { describe, expect, it, vi } from 'vitest'
import type { MeetingBrief, TranscriptSegment } from '@shared/types'
import { buildRoster } from '@shared/minutesV2/roster'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import { LiveMinutesGenerator } from '../src/main/pipeline/minutes/LiveMinutesGenerator'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { composeDraft, glossaryFor } from '../src/main/minutesV2/compose'
import type { Llm } from '../src/main/pipeline/llm'

// owner 2026-09-28 実地: 同僚の不在予定「代休（9/23）」が開始時の予定として拾われ、議題として議事録の LLM へ
// 全区切りで渡った。発言に「代休」は 0 回だったが、議事録には 86 回「代休」「9月23日の休日」が書かれた。
const seg = (id: string, speaker: string, startMs: number, text: string): TranscriptSegment =>
  ({ id, speaker, lang: 'ja', text, isFinal: true, startMs, endMs: startMs + 4_000 })

const meeting = [
  seg('remote:g1:apple-0', 'S?', 0, '本日は顔合わせの意味もあるので、簡単に自己紹介をさせてください。セールスエンジニアの黒岩です。'),
  seg('me:g1:apple-0', 'me', 30_000, 'CTOの鈴木です。細胞培養の自動化と機械学習の開発を統括しています。'),
  seg('remote:g1:apple-1', 'S?', 60_000, '来月6日にIPS財団の塚原さんと面談があり、画像を見て培養条件を変える提案をしたいです。')
]

const calendarBrief: MeetingBrief = { agenda: '代休（9/23）', participants: '黒岩', myRole: '', glossary: [] }

function fakeLlm(local: boolean): Llm & { prompts: () => string } {
  const calls: { messages: { role: string; content: string }[] }[] = []
  const create = vi.fn(async (request: { messages: { role: string; content: string }[] }) => {
    calls.push(request)
    return { choices: [{ message: { content: JSON.stringify({
      sections: [{ title: '面談の準備', summary: '塚原さんとの面談で画像から培養条件を変える提案をする。', evidenceIds: ['E1', 'E2', 'E3'], details: [] }],
      decisions: [], actions: [], questions: [], participants: [],
      overview: '面談の準備を確認した。', topics: [{ title: '面談の準備', startTurn: 'T1', summary: '面談で提案する内容を確認した。', points: [] }],
      openQuestions: [], offTopicTurns: [], notes: [], checks: []
    }) } }] }
  })
  return {
    prompts: () => calls.map((call) => call.messages.map((message) => message.content).join('\n')).join('\n'),
    client: { chat: { completions: { create } } } as never,
    fastModel: 'm', qualityModel: 'm', label: 'fake', local, provider: local ? 'apple' : 'openai'
  }
}

describe('S5-4 議事録は発言だけから書く(予定・議題を本文の材料にしない)', () => {
  it.each([true, false])('停止時の議事録の LLM へ議題(予定の題名)を渡さない(端末内=%s)', async (local) => {
    const llm = fakeLlm(local)
    const markdown = await new MinutesGenerator(llm).generate(meeting, calendarBrief, 'ja', 'detailed')
    expect(llm.prompts()).not.toContain('代休')
    expect(llm.prompts()).not.toContain('9/23')
    // 名前の綴りの手掛かり(参加者)は渡してよい
    expect(llm.prompts()).toContain('黒岩')
    expect(markdown).not.toContain('代休')
  })

  it('Live 議事録の LLM へ議題(予定の題名)を渡さない', async () => {
    const llm = fakeLlm(true)
    const store = new ContextStore()
    store.brief = calendarBrief
    for (const segment of meeting) store.addSegment(segment)
    await new LiveMinutesGenerator(llm as never, store).update('ja')
    expect(llm.prompts()).not.toContain('代休')
    expect(llm.prompts()).not.toContain('9/23')
  })

  it('参加者の欄に、発言から拾えなかったブリーフ・予定の出席者を並べない', async () => {
    const markdown = await new MinutesGenerator(fakeLlm(true)).generate(meeting, { ...calendarBrief, participants: 'tozuka@epistra.jp' }, 'ja', 'detailed')
    expect(markdown).not.toContain('tozuka@epistra.jp')
  })

  it('詳細議事録の LLM へ予定の題名とメモを渡さない', async () => {
    const llm = fakeLlm(false)
    await composeDraft({
      segments: meeting, backend: 'cloud', llm, lang: 'ja', glossary: [],
      calendar: { title: '代休（9/23）', notes: '議題: 予算の見直し', startMs: 0, endMs: 1, calendar: 'Tozuka (Epistra)', allDay: false, attendees: [] }
    })
    expect(llm.prompts()).not.toContain('代休')
    expect(llm.prompts()).not.toContain('予算の見直し')
  })

  it('用語表へ題名の語を入れるのは、題名が人を名指ししているときだけ', () => {
    const none = buildRoster(['me', 'S?'], null)
    expect(glossaryFor({ title: '代休（9/23）', startMs: 0, endMs: 1, calendar: 'x' }, none, [])).toEqual([])
    expect(glossaryFor({ title: '不在', startMs: 0, endMs: 1, calendar: 'x' }, none, [])).toEqual([])
    const named = { title: 'MTG w 都築/川上さん', startMs: 0, endMs: 1, calendar: 'x' }
    expect(glossaryFor(named, buildRoster(['me', 'S?'], named), [])).toEqual(expect.arrayContaining(['都築', '川上']))
  })
})
