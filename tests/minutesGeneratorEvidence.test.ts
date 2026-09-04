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
    expect(markdown).toContain(`- [ ] **${source}（担当: S1 / 期限: 次回まで）**`)
    expect(markdown).toContain('<!-- sources: s1 -->')
  })
})
