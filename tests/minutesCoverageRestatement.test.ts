import { describe, expect, it } from 'vitest'
import { minutesTextRestates } from '../src/shared/liveMinutes'
import { DetailedMinutesGenerator, MinutesGenerationCache } from '../src/main/pipeline/minutes/DetailedMinutesGenerator'
import { minutesUnavailableText } from '../src/shared/minutesLanguage'
import type { Llm } from '../src/main/pipeline/llm'
import type { MeetingBrief, TranscriptSegment } from '../src/shared/types'

describe('S49-7 要約済み発言の言い直しは「未要約」ではない', () => {
  it('同じ語句がそのまま含まれる短い言い直しだけを言い直しと判定する', () => {
    const covered = 'I want you to clearly understand that life is tough.'
    expect(minutesTextRestates('Life is tough.', covered)).toBe(true)
    expect(minutesTextRestates('life  is,  tough', covered)).toBe(true)
    // 同一・長い側・新しい内容・極端に短い断片は言い直しにしない
    expect(minutesTextRestates(covered, covered)).toBe(false)
    expect(minutesTextRestates(covered, 'Life is tough.')).toBe(false)
    expect(minutesTextRestates('The budget is approved.', covered)).toBe(false)
    expect(minutesTextRestates('no', 'There is nothing to decide.')).toBe(false)
    // R23/CORE-5: 非既定言語でも同じ規則
    expect(minutesTextRestates('人生は厳しい', 'つまり、人生は厳しいということです。')).toBe(true)
    expect(minutesTextRestates('予算は未定', 'つまり、人生は厳しいということです。')).toBe(false)
  })

  const brief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }
  function segment(id: string, speaker: string, text: string, startMs: number): TranscriptSegment {
    return { id, speaker, lang: 'ja', text, isFinal: true, startMs }
  }
  /** 生成器はE1/E2だけを引用し、E3(E2の言い直し)とE4(新しい内容)を残す。 */
  function llmCiting(): Llm {
    const create = async () => ({ choices: [{ message: { content: JSON.stringify({
      sections: [{ title: '納期の方針', summary: '納期は来週金曜に確定し、遅れの許容幅も確認した。',
        evidenceIds: ['E1', 'E2'],
        details: [{ text: '納期は来週金曜に確定した。', speaker: 'S1', evidenceIds: ['E2'] }] }],
      decisions: [], actions: [], questions: [], participants: []
    }) } }] })
    return { local: true, provider: 'apple', fastModel: 'apple-fm', qualityModel: 'apple-fm',
      client: { chat: { completions: { create } } } } as unknown as Llm
  }

  it('言い直しを元の議題の根拠へ戻し、新しい内容だけを未要約として残す', async () => {
    const source = [
      segment('s1', 'S1', '今回の論点は納期です。', 0),
      segment('s2', 'S1', 'もう一度言いますが、納期は来週の金曜に確定します。', 1_000),
      segment('s3', 'S1', '納期は来週の金曜に確定します', 2_000),
      segment('s4', 'S2', '価格表の改訂はまだ着手していません。', 3_000)
    ]
    const { document } = await new DetailedMinutesGenerator(llmCiting(), { cache: new MinutesGenerationCache() })
      .generateDocument(source, brief, 'ja')
    const topic = document.sections.find((section) => !section.unavailable)!
    expect(topic.evidenceIds).toEqual(['E1', 'E2', 'E3'])
    expect(topic.lastSourceStartMs).toBe(2_000)
    const unavailable = document.sections.filter((section) => section.unavailable)
    expect(unavailable).toHaveLength(1)
    expect(unavailable[0].evidenceIds).toEqual(['E4'])
    expect(unavailable[0].title).toBe(minutesUnavailableText('ja')[0])
  })

  it('別の話者の同文は言い直し扱いにせず、未要約のまま残す', async () => {
    const source = [
      segment('s1', 'S1', '今回の論点は納期です。', 0),
      segment('s2', 'S1', 'もう一度言いますが、納期は来週の金曜に確定します。', 1_000),
      segment('s3', 'S2', '納期は来週の金曜に確定します', 2_000)
    ]
    const { document } = await new DetailedMinutesGenerator(llmCiting(), { cache: new MinutesGenerationCache() })
      .generateDocument(source, brief, 'ja')
    expect(document.sections.find((section) => !section.unavailable)!.evidenceIds).toEqual(['E1', 'E2'])
    expect(document.sections.filter((section) => section.unavailable).flatMap((section) => section.evidenceIds)).toEqual(['E3'])
  })
})
