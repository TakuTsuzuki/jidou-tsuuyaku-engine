import { describe, expect, it, vi } from 'vitest'
vi.mock('@edition/main', () => { throw new Error('Shared model configuration must not import an edition runtime') })
vi.mock('electron', () => { throw new Error('Pure minutes tests must not load Electron') })
import { DetailedMinutesGenerator, projectMinutesDocument, renderDocument, toStructuredMinutes } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import type { Lang, TranscriptSegment } from '../src/shared/types'

/**
 * S5-3c: リアルタイム議事録の本文に「S? は…」が出続けた(owner 2026-09-28 実地)。
 * 原因は LLM へ渡す発言の話者欄が内部 ID(`S?` / `S1` / `me`)のままで、LLM がそれを人名として本文に書いたこと。
 * 経路を塞ぐ: (1) LLM へ内部 ID を渡さない (2) それでも書かれた `S?` は文書の出口で表示名へ置き換える。
 */
const brief = { agenda: '', participants: '', myRole: '', glossary: [] }
const seg = (id: string, speaker: string, text: string, startMs: number): TranscriptSegment =>
  ({ id, speaker, text, startMs, lang: 'ja', isFinal: true })

const source = [
  seg('a', 'S?', '未知の物性の材料でも、自動でパラメーター調整して精度よく動くシステムが理想です。', 0),
  seg('b', 'S1', 'ロボットが自動で条件を探索するシステムを提案します。', 1_000),
  seg('c', 'me', '来週までに液体搬送の条件を整理して共有します。', 2_000)
]

/** LLM が内部 ID を本文・帰属・参加者に書いてくる最悪の応答 */
const sentinelReply = {
  sections: [{
    title: 'S? の理想',
    synopsis: 'S? は、自動的にパラメーター調整するシステムを理想とした。',
    summary: 'S? は、未知の物性の材料であっても自動でパラメーター調整するシステムが理想であると提案しました。S？も同意した。',
    evidenceIds: ['E1', 'E2'],
    details: [
      { text: 'S? は理想のシステム像を述べた。', speaker: 'S?', evidenceIds: ['E1'] },
      { text: 'ロボットが条件を探索する案が出た。', speaker: '相手 1', evidenceIds: ['E2'] }
    ]
  }, {
    title: '液体搬送',
    summary: '自分が液体搬送の条件を整理する。',
    evidenceIds: ['E3'],
    details: [{ text: '条件を整理して共有する。', speaker: '自分', evidenceIds: ['E3'] }]
  }],
  actions: [{ text: 'S? と液体搬送の条件を整理して共有します。', speaker: '自分', owner: '自分', deadline: '来週', evidenceIds: ['E3'] }],
  decisions: [],
  questions: [{ text: 'S? の材料で精度が出るかは未定。', speaker: 'S?', evidenceIds: ['E1'] }],
  participants: [
    { name: 'S?', organization: '', role: '', evidenceIds: ['E1'] },
    { name: '相手', organization: '', role: '', evidenceIds: ['E1'] }
  ]
}

function fakeLlm(reply: unknown): { llm: never; prompts: string[] } {
  const prompts: string[] = []
  const create = async (request: { messages: Array<{ role: string; content: string }> }) => {
    prompts.push(request.messages.at(-1)?.content ?? '')
    return { choices: [{ message: { content: JSON.stringify(reply) } }] }
  }
  const llm = { local: false, label: 'test', fastModel: 'fast', qualityModel: 'quality', client: { chat: { completions: { create } } } }
  return { llm: llm as never, prompts }
}

async function generate(lang: Lang = 'ja') {
  const { llm, prompts } = fakeLlm(sentinelReply)
  const result = await new DetailedMinutesGenerator(llm).generateDocument(source, brief, lang)
  return { ...result, prompts }
}

describe('S5-3c 議事録の LLM に内部話者 ID を渡さず、書かれた S? を出口で消す', () => {
  it('LLM へ渡す発言の話者欄は表示名(自分 / 相手 / 相手 1)で、内部 ID を含まない', async () => {
    const { prompts } = await generate()
    expect(prompts.length).toBeGreaterThan(0)
    const evidence = prompts.flatMap((prompt) => (JSON.parse(prompt) as { evidence: Array<{ speaker: string }> }).evidence)
    expect(evidence.map((entry) => entry.speaker)).toEqual(['相手', '相手 1', '自分'])
    for (const prompt of prompts) expect(prompt).not.toMatch(/S[?？]|"S\d+"|"me"/u)
  })

  it('英語の議事録では英語の表示名(Me / Other)を渡す', async () => {
    const { prompts } = await generate('en')
    // 日本語で返した応答には言語の書き直しを 1 回求めるので、最初の要求だけを見る
    const evidence = (JSON.parse(prompts[0]) as { evidence: Array<{ speaker: string }> }).evidence
    expect(evidence.map((entry) => entry.speaker)).toEqual(['Other', 'Other 1', 'Me'])
    for (const prompt of prompts) expect(prompt).not.toMatch(/S[?？]|"S\d+"|"me"/u)
  })

  it('LLM が本文に S? を書いても、リアルタイム議事録の全粒度・書き出し・構造化議事録に出さない', async () => {
    const { document, evidence } = await generate()
    for (const detail of ['concise', 'standard', 'detailed'] as const) {
      const live = projectMinutesDocument(document, detail)
      expect(JSON.stringify(live.points.map(({ title, text }) => ({ title, text })))).not.toMatch(/S[?？]/u)
      expect(JSON.stringify([live.currentIssue, live.actionItems, live.openQuestions, live.decisions].map((value) =>
        JSON.stringify(value, (key, item) => key === 'speaker' || key === 'sources' ? undefined : item)))).not.toMatch(/S[?？]/u)
      expect(renderDocument(document, evidence, brief, 'ja', detail)).not.toMatch(/S[?？]/u)
    }
    const structured = toStructuredMinutes(document, evidence)
    expect(JSON.stringify(structured, (key, item) => key === 'speaker' || key === 'owner' ? undefined : item)).not.toMatch(/S[?？]/u)
    expect(projectMinutesDocument(document, 'standard').points[0].text).toContain('相手は、未知の物性の材料であっても')
  })

  it('LLM が表示名で帰属を返したら内部 ID へ戻す(画面の話者表示と根拠照合を保つ)', async () => {
    const { document } = await generate()
    const [ideal, liquid] = document.sections
    expect(ideal.details.map((entry) => entry.speaker)).toEqual(['S?', 'S1'])
    expect(liquid.details[0].speaker).toBe('me')
    expect(document.actions[0]).toMatchObject({ speaker: 'me', owner: 'me' })
  })

  it('内部 ID や「相手」を参加者として載せない', async () => {
    const { document } = await generate()
    expect(document.participants).toEqual([])
  })
})
