import { describe, expect, it } from 'vitest'
import { DetailedMinutesGenerator } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import type { MeetingBrief, TranscriptSegment } from '../src/shared/types'

const brief: MeetingBrief = {
  agenda: '協業計画',
  participants: '当社: 小澤 / タカラバイオ: 楓',
  myRole: '当社',
  glossary: []
}

function segment(
  id: string,
  speaker: string,
  text: string,
  startMs: number
): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs }
}

describe('S49-3 エクスポート用詳細議事録', () => {
  it('根拠ID付きの議題・要約・決定・action・推定話者を長文Markdownへ編集する', async () => {
    const source = [
      segment('s1', 'S1', '楓さん、パッケージ型で進める形で大丈夫ですか？', 0),
      segment('s2', 'S2', 'それでいいです。パッケージ型で進めましょう。', 1_000),
      segment('s3', 'me', '小澤が金曜日までに提案書を作成して送付します。', 2_000),
      // 自動文字起こしの重複。詳細生成には一度しか入れない。
      segment('s4', 'me', '小澤が金曜日までに提案書を作成して送付します', 3_000)
    ]
    const calls: Array<{ messages: Array<{ role: string; content: string }> }> = []
    const create = async (request: { messages: Array<{ role: string; content: string }> }) => {
      calls.push(request)
      return {
        choices: [{
          message: {
            content: JSON.stringify({
              sections: [{
                title: 'サービス形態の合意',
                summary: '一気通貫のパッケージ型で協業を進める方針を確認し、後続の提案書作成まで具体化した。',
                evidenceIds: ['E1', 'E2', 'E3'],
                details: [
                  { text: '楓がパッケージ型で進めることに同意した。', speaker: '楓', evidenceIds: ['E1', 'E2'] },
                  { text: '小澤は提案書の作成と送付を担当する。', speaker: '小澤', evidenceIds: ['E3'] }
                ]
              }],
              decisions: [{ text: 'パッケージ型で進める。', speaker: '楓', evidenceIds: ['E1', 'E2'] }],
              actions: [{ text: '提案書を作成して送付する。', speaker: '小澤', owner: '小澤', deadline: '金曜日', evidenceIds: ['E3'] }],
              participants: [
                { name: '楓', organization: 'タカラバイオ', role: '担当者', evidenceIds: ['E1', 'E2'] },
                { name: '実在しない人', organization: '架空社', role: '社長', evidenceIds: ['E3'] }
              ]
            })
          }
        }]
      }
    }
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }

    const markdown = await new DetailedMinutesGenerator(llm as never).generate(source, brief, 'ja')

    expect(calls).toHaveLength(1)
    expect(calls[0].messages.at(-1)?.content.match(/提案書を作成/g)).toHaveLength(1)
    expect(markdown).toContain('## 🎯 Next Action（最重要）')
    expect(markdown).toContain('## ✅ 決定事項')
    expect(markdown).toContain('## 📋 概要')
    expect(markdown).toContain('### サービス形態の合意')
    expect(markdown).toContain('楓（推定）')
    expect(markdown).toContain('担当: 小澤（推定） / 期限: 金曜日')
    expect(markdown).toContain('<!-- sources: s1, s2 -->')
    expect(markdown).not.toContain('実在しない人')
  })

  it('不正な根拠IDとチャンク失敗を明示し、原文を議事録へ混ぜない', async () => {
    const source = [
      segment('real-1', 'S1', '実在する最初の発言。', 0),
      segment('real-2', 'S2', `長い発言の先頭。${'根拠の本文。'.repeat(800)}長い発言の末尾。`, 1_000)
    ]
    let calls = 0
    const create = async () => {
      calls += 1
      if (calls > 1) throw new Error('injected failure')
      return {
        choices: [{ message: { content: JSON.stringify({
          sections: [{
            title: '架空の結論',
            summary: '存在しない内容。',
            evidenceIds: ['E999'],
            details: []
          }],
          decisions: [{ text: '架空の決定。', speaker: '架空の人', evidenceIds: ['E999'] }]
        }) } }]
      }
    }
    const llm = {
      local: true,
      fastModel: 'fake-fast',
      qualityModel: 'fake-quality',
      client: { chat: { completions: { create } } }
    }

    const markdown = await new DetailedMinutesGenerator(llm as never).generate(source, brief, 'ja')

    expect(calls).toBeGreaterThan(1)
    expect(markdown).not.toContain('架空の結論')
    expect(markdown).not.toContain('架空の決定')
    expect(markdown).not.toContain('実在する最初の発言。')
    expect(markdown).toContain('要約できませんでした')
    expect(markdown).not.toContain('長い発言の先頭。')
    expect(markdown).not.toContain('長い発言の末尾。')
    expect(markdown).toContain('<!-- sources: real-1, real-2 -->')
  })
})


describe('S49 mixed-language recovery', () => {
  it.each([false, true])('誤言語を一度再生成し、失敗を成功cacheへ入れない（再失敗=%s）', async (alwaysWrong) => {
    let calls = 0
    const foreign = 'The speaker explained the whole project in detail.'
    const create = async () => ({ choices: [{ message: { content: JSON.stringify({ sections: [{
      title: '計画の説明', summary: ++calls === 1 || alwaysWrong ? foreign : '計画全体の構成を説明した。', evidenceIds: ['E1'], details: []
    }] }) } }] })
    const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never)
    const source = [segment('source-en', 'S1', foreign, 0)]
    const result = await generator.generate(source, brief, 'ja')
    expect(calls).toBe(2)
    expect(result).not.toContain(foreign)
    expect(result).toContain(alwaysWrong ? '要約できませんでした' : '計画全体の構成を説明した。')
    await generator.generate(source, brief, 'ja')
    expect(calls).toBe(alwaysWrong ? 4 : 2)
  })
})

it('S49 再訪後に同じ決定を再採用した原発言を重複として消さない', async () => {
  const source = [segment('first', 'S1', '十月一日に公開することで合意しました。', 0),
    segment('withdrawal', 'S2', '十月一日公開は撤回します。', 300_000),
    segment('reinstated', 'S1', '十月一日に公開することで合意しました。', 600_000)]
  const create = async () => ({ choices: [{ message: { content: '{}' } }] })
  const generator = new DetailedMinutesGenerator({ local: true, qualityModel: 'fake', client: { chat: { completions: { create } } } } as never)
  const { evidence } = await generator.generateDocument(source, brief, 'ja')
  expect(evidence.map(e => e.segmentId)).toEqual(['first', 'withdrawal', 'reinstated'])
})
