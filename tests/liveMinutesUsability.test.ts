import OpenAI from 'openai'
import { describe, expect, it, vi } from 'vitest'
vi.mock('@edition/main', () => { throw new Error('Shared model configuration must not import an edition runtime') })
vi.mock('electron', () => { throw new Error('Pure minutes tests must not load Electron') })
import { DetailedMinutesGenerator, projectMinutesDocument } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import type { Llm } from '../src/main/pipeline/llm'
import type { TranscriptSegment } from '../src/shared/types'
const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
const seg = (id: string, text: string, startMs = 0): TranscriptSegment => ({ id, text, startMs, speaker: 'S1', lang: 'ja', isFinal: true })
const model = (reply: unknown): Llm => ({
  local: true, fastModel: 'test', qualityModel: 'test', label: 'test',
  client: new OpenAI({ apiKey: 'test', fetch: async () => Response.json({
    choices: [{ message: { content: JSON.stringify(reply) } }]
  }) })
})
const section = (title: string, ids: string[]) => ({ title, synopsis: `${title}について検討した。`, summary: `${title}の条件を確認した。`, evidenceIds: ids })
describe('S49 meeting understanding instead of a transcript list', () => {
  it('相づちだけを論点・未要約・アクションへ昇格しない', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('うんうん', ['E1'])] })).generateDocument([seg('1', 'うんうんうんうんうん。')], brief, 'ja')
    const live = projectMinutesDocument(result.document, 'standard')
    expect(live.currentIssue).toBe('')
    expect(live.points).toEqual([])
    expect(live.unavailableSourceCount).toBe(0)
  })
  it('意味のある発言を含む相づちを除外しない', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('予算', ['E1'])] })).generateDocument([seg('1', 'うん、ただ予算は見直す必要があります。')], brief, 'ja')
    expect(projectMinutesDocument(result.document, 'standard').points).toHaveLength(1)
  })
  it('A→B→Aと戻った議題を現在論点にする', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('予算', ['E1']), section('納期', ['E2']), section('予算', ['E3'])] })).generateDocument([seg('1', '予算の条件。', 0), seg('2', '納期の条件。', 1), seg('3', '予算を再確認する。', 2)], brief, 'ja')
    expect(projectMinutesDocument(result.document, 'standard').currentIssue).toBe('予算')
  })
  it('失敗を議題として見せず、最後の有効な論点と未要約件数を分ける', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('予算', ['E1'])] })).generateDocument([seg('1', '予算の条件。'), seg('2', '納期は次回相談します。', 1)], brief, 'ja')
    const live = projectMinutesDocument(result.document, 'standard')
    expect(live.currentIssue).toBe('予算')
    expect(live.points).toHaveLength(1)
    expect(live.unavailableSourceCount).toBe(1)
    expect(live.points[0].sources?.[0]).toMatchObject({ segmentId: '1', text: '予算の条件。' })
  })
  it('根拠IDの実在だけで要約の正確さを保証したと扱わない（相づち根拠の架空決定を拒否）', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [], decisions: [{ text: '契約を承認した。', evidenceIds: ['E1'] }] })).generateDocument([seg('1', 'うんうん。')], brief, 'ja')
    expect(result.document.decisions).toEqual([])
  })
  it('未決事項を決定にせず、根拠と違う話者IDを採用しない', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [{ ...section('採用案', ['E1']), details: [{ text: '採用は未決定。', speaker: 'me', evidenceIds: ['E1'] }] }], decisions: [{ text: '採用はまだ決まっていない。', evidenceIds: ['E1'] }] })).generateDocument([seg('1', '採用はまだ決まっていません。'), { ...seg('2', '費用を確認します。', 1), speaker: 'me' }], brief, 'ja')
    expect(result.document.decisions).toEqual([])
    expect(projectMinutesDocument(result.document, 'standard').points[0].speaker).toBe('S1')
  })
  it('実在IDと架空IDを混ぜた項目を受理しない', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('架空の採用', ['E1', 'E999'])] })).generateDocument([seg('1', '検討します。')], brief, 'ja')
    expect(projectMinutesDocument(result.document, 'standard').points).toEqual([])
  })

  it('相対期限から勝手に日付を作らない', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [section('評価準備', ['E1'])], actions: [{ text: '金曜日までに三件準備する。', speaker: 'S1', owner: 'S1', deadline: '2025-02-28', evidenceIds: ['E1'] }] })).generateDocument([seg('1', '金曜日までに三件準備します。')], brief, 'ja')
    expect(result.document.actions).toHaveLength(1)
    expect(result.document.actions[0].deadline).toBe('未定')
    expect(JSON.stringify(projectMinutesDocument(result.document, 'standard'))).not.toContain('2025')
  })

  it('補完要求が失敗しても先にできた議題は失わない', async () => {
    let calls = 0
    const llm = model({})
    llm.client.chat.completions.create = (async () => {
      calls++
      if (calls > 1) throw new Error('repair unavailable')
      return { choices: [{ message: { content: JSON.stringify({ sections: [section('予算', ['E1'])] }) } }] }
    }) as never
    const result = await new DetailedMinutesGenerator(llm).generateDocument([seg('1', '予算を検討する。'), seg('2', '納期は次回相談する。', 1)], brief, 'ja')
    const live = projectMinutesDocument(result.document, 'standard')
    expect(calls).toBe(2)
    expect(live.points[0].title).toBe('予算')
    expect(live.unavailableSourceCount).toBe(1)
  })
  it('中国語の相づちだけを議題にせず、実質的な発言は残す', async () => {
    const result = await new DetailedMinutesGenerator(model({ sections: [{ title: '预算', summary: '预算需要再次确认。', evidenceIds: ['E2'] }] })).generateDocument([{ ...seg('1', '嗯嗯。'), lang: 'zh' }, { ...seg('2', '嗯，预算需要再次确认。', 1), lang: 'zh' }], brief, 'zh')
    const live = projectMinutesDocument(result.document, 'standard')
    expect(live.points).toHaveLength(1)
    expect(live.unavailableSourceCount).toBe(0)
    expect(live.currentIssue).toBe('预算')
  })

})
