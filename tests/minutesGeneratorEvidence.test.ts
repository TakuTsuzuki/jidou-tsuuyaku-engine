import { describe, expect, it } from 'vitest'
import { MinutesGenerator } from '../src/main/pipeline/minutes/MinutesGenerator'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, startMs: number): TranscriptSegment {
  return { id, speaker: 'S1', lang: 'ja', text, isFinal: true, startMs }
}

describe('S49 保存用議事録の根拠境界', () => {
  it('自由生成Markdownを保存せず、実在segment由来の重複しない本文だけを描画する', async () => {
    const source = '検証条件を次回までに確認します。'
    const create = async () => ({
      choices: [{
        message: {
          content: JSON.stringify({
            sections: [{
              title: '検証計画',
              summary: '解析条件の確認を次回までに行う。',
              evidenceIds: ['E1'],
              details: [{ text: source, speaker: 'S1', evidenceIds: ['E1'] }]
            }],
            actions: [
              { text: source, speaker: 'S1', owner: 'S1', deadline: '次回まで', evidenceIds: ['E1'] },
              { text: '架空の担当者が完了する。', speaker: '架空の人', owner: '架空の人', deadline: '明日', evidenceIds: ['E999'] }
            ],
            decisions: [{ text: '本番採用を決定した。', speaker: 'S1', evidenceIds: ['E999'] }]
          })
        }
      }]
    })
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }
    const generator = new MinutesGenerator(llm as never)

    const markdown = await generator.generate(
      [segment('s1', source, 0)],
      { agenda: '', participants: '', myRole: '', glossary: [] },
      'ja',
      'detailed'
    )

    expect(markdown).not.toContain('架空の担当者')
    expect(markdown).not.toContain('本番採用')
    expect(markdown).toContain('### 検証計画')
    // 顧客向けの文に内部 ID(S1 / S? / me)を出さない(owner 2026-09-17)
    expect(markdown).toContain(`- [ ] **${source}（担当: 相手 1 / 期限: 次回まで）**`)
    expect(markdown).not.toMatch(/(?<![A-Za-z0-9])S\?(?![0-9])/u)
    expect(markdown).toContain('<!-- sources: s1 -->')
  })
})


describe('S49 export mode parity', () => {
  it.each(['concise', 'standard', 'detailed'] as const)('全モードで指定言語の要約を使う: %s', async (detail) => {
    const source = 'The project requires reviewing the budget and the delivery schedule.'
    const create = async () => ({ choices: [{ message: { content: JSON.stringify({
      sections: [{ title: '計画の確認', synopsis: '予算と納期を確認する。', summary: '予算と納期の見直しについて説明した。', evidenceIds: ['E1'], details: [{ text: '双方の条件を整理する必要がある。', evidenceIds: ['E1'] }] }],
      questions: [{ text: '納期はいつまでか。', evidenceIds: ['E2'] }]
    }) } }] })
    const llm = { local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } }
    const result = await new MinutesGenerator(llm as never).generate([segment('s1',source,0),segment('s2','When is the deadline?',1000)], { agenda:'',participants:'',myRole:'',glossary:[] }, 'ja', detail)
    expect(result).not.toContain(source)
    expect(result).toContain(detail === 'concise' ? '予算と納期を確認する。' : '予算と納期の見直しについて説明した。')
    expect(result).toContain('納期はいつまでか。')
    expect(result.includes('双方の条件を整理する必要がある。')).toBe(detail === 'detailed')
  })
})
