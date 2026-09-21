import { describe, expect, it } from 'vitest'
import { composeMeetingContext } from '../src/shared/meetingContext'
import type { MeetingBrief } from '../src/shared/types'

const emptyBrief = (): MeetingBrief => ({ agenda: '', participants: '', myRole: '', glossary: [] })

describe('S74-0 composeMeetingContext', () => {
  it.each([
    {
      name: '候補と関係先で空の brief だけを補う',
      brief: emptyBrief(),
      expected: {
        agenda: '週次同期', participants: '田中, Alice', myRole: '進行',
        glossary: [{ term: 'SLA', translation: 'サービス品質保証' }]
      }
    },
    {
      name: '利用者の agenda/myRole/用語を上書きしない',
      brief: {
        agenda: '利用者の議題', participants: '田中', myRole: '意思決定者',
        glossary: [{ term: 'SLA', translation: '利用者訳' }]
      },
      expected: {
        agenda: '利用者の議題', participants: '田中, Alice', myRole: '意思決定者',
        glossary: [{ term: 'SLA', translation: '利用者訳' }]
      }
    }
  ])('$name', ({ brief, expected }) => {
    const result = composeMeetingContext(
      brief,
      { title: '週次同期', attendees: [{ name: '田中' }, { name: 'Alice' }, { name: '田中' }] },
      {
        id: 'acme', name: 'Acme', domains: ['acme.example'], people: [],
        glossary: [{ term: 'SLA', translation: 'サービス品質保証' }],
        briefDefaults: { agenda: '関係先の議題', myRole: '進行' }
      }
    )
    expect(result).toEqual(expected)
    expect(result).not.toBe(brief)
  })

  it('CORE-5: zh-Hans の用語集を統合し、利用者の term 重複が勝つ', () => {
    const result = composeMeetingContext(
      { ...emptyBrief(), glossary: [{ term: '交付', translation: 'リリース' }] },
      null,
      {
        id: 'zh', name: '关系方', domains: [], people: [],
        glossary: [
          { term: '交付', translation: '納品' },
          { term: '验收', translation: '検収' }
        ],
        briefDefaults: {}
      }
    )
    expect(result.glossary).toEqual([
      { term: '交付', translation: 'リリース' },
      { term: '验收', translation: '検収' }
    ])
  })
})
