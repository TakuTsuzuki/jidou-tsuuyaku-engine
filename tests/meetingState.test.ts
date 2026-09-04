import { describe, expect, it } from 'vitest'
import {
  normalizeMeetingState,
  renderMeetingState,
  type MeetingState
} from '../src/main/pipeline/context/meetingState'
import { MeetingStateExtractor } from '../src/main/pipeline/context/MeetingStateExtractor'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { estimateTokens } from '../src/main/pipeline/profile/tokens'
import { config } from '../src/main/config'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, speaker = 'S1'): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs: 0 }
}

const validState: MeetingState = {
  domain: '製薬の治験DX',
  people: [
    { name: '田中', affiliation: '先方営業' },
    { name: 'Chen', affiliation: '自社', role: '開発' }
  ],
  terms: ['治験実施計画書', 'EDC'],
  flow: '予算凍結は継続で合意。移行時期が未決。'
}

/**
 * S36-2(R12/R13): 会議状態(分野・人物・用語・流れ)の構造化推定。
 * LLM出力はスキーマを守らない前提で正規化し(S30-12)、注入は上限を必ず守る。
 */
describe('S36-2 normalizeMeetingState: LLM出力の正規化', () => {
  it('正常な状態オブジェクトを受理する', () => {
    const state = normalizeMeetingState(validState)

    expect(state).not.toBeNull()
    expect(state!.domain).toBe('製薬の治験DX')
    expect(state!.people).toHaveLength(2)
    expect(state!.terms).toContain('EDC')
  })

  it('スキーマ違反(配列内のオブジェクト・非文字列)は落とすか文字列化し、例外を出さない', () => {
    const state = normalizeMeetingState({
      domain: 42,
      people: [{ name: '田中' }, { task: '違うもの' }, 'ただの文字列', null],
      terms: ['EDC', { term: 'x' }, 7],
      flow: ['配列', 'で来た']
    })

    expect(state).not.toBeNull()
    // name を持たない要素・非文字列termは採用しない
    expect(state!.people.map((p) => p.name)).toEqual(['田中'])
    expect(state!.terms).toEqual(['EDC'])
  })

  it('量の上限: peopleは8件・termsは12件・flowは過長を切り詰める', () => {
    const state = normalizeMeetingState({
      domain: 'x',
      people: Array.from({ length: 20 }, (_, i) => ({ name: `p${i}` })),
      terms: Array.from({ length: 30 }, (_, i) => `t${i}`),
      flow: 'あ'.repeat(5000)
    })!

    expect(state.people.length).toBeLessThanOrEqual(8)
    expect(state.terms.length).toBeLessThanOrEqual(12)
    expect(state.flow.length).toBeLessThan(1000)
  })

  it('中身のないゴミ(null・文字列・空object)はnull', () => {
    expect(normalizeMeetingState(null)).toBeNull()
    expect(normalizeMeetingState('こんにちは')).toBeNull()
    expect(normalizeMeetingState({})).toBeNull()
  })
})

describe('S36-2 renderMeetingState: 電報体レンダリングの上限保証', () => {
  it('分野と人物(所属付き)を含み、指定トークン上限を必ず守る', () => {
    const rendered = renderMeetingState(validState, 250)

    expect(rendered).toContain('製薬の治験DX')
    expect(rendered).toContain('田中')
    expect(rendered).toContain('先方営業')
    expect(estimateTokens(rendered)).toBeLessThanOrEqual(250)
  })

  it('過大な状態でも上限を守る(zh含む・非既定ペアR23)', () => {
    const big: MeetingState = {
      domain: '跨国供应链的合规审查'.repeat(3),
      people: Array.from({ length: 8 }, (_, i) => ({ name: `王${i}`, affiliation: '供应商' })),
      terms: Array.from({ length: 12 }, (_, i) => `专有名词${i}`),
      flow: '本季度审查范围已确认。'.repeat(60)
    }

    for (const cap of [60, 120, 250]) {
      expect(estimateTokens(renderMeetingState(big, cap))).toBeLessThanOrEqual(cap)
    }
  })

  it('上限0は空文字', () => {
    expect(renderMeetingState(validState, 0)).toBe('')
  })
})

describe('S36-2 ContextStore: 会議状態セクションの注入', () => {
  it('setMeetingState後のpromptContextに「# 会議の状態」が現れ、全体上限も守る', () => {
    const store = new ContextStore()
    for (let i = 0; i < 300; i += 1) {
      store.addSegment(segment(`s${i}`, `議題${i}の詳細な議論。${'補足説明。'.repeat(6)}`))
    }
    store.setMeetingState(validState)

    const context = store.promptContext()

    expect(context).toContain('# 会議の状態')
    expect(context).toContain('田中')
    expect(estimateTokens(context)).toBeLessThanOrEqual(config.context.promptMaxTokens)
  })

  it('reset()で会議状態も破棄される(S13-1)', () => {
    const store = new ContextStore()
    store.setMeetingState(validState)
    store.reset()

    expect(store.promptContext()).not.toContain('# 会議の状態')
  })
})

describe('S36-2 MeetingStateExtractor: 抽出とフェイルオープン', () => {
  // 実インターフェース(Llm.client.chat.completions.create)と同じ形で偽装する。
  // 形が違うフェイクは本番経路を検証できない(PM反省: 初版は独自のchat()形だった)。
  function fakeLlm(responder: (messages: unknown[]) => string) {
    const calls: unknown[][] = []
    const create = async (req: { messages: unknown[] }) => {
      calls.push(req.messages)
      return { choices: [{ message: { content: responder(req.messages) } }] }
    }
    return {
      calls,
      llm: {
        local: true,
        fastModel: 'fake-fast',
        qualityModel: 'fake-quality',
        client: { chat: { completions: { create } } }
      }
    }
  }

  it('抽出成功で状態が更新され、次回呼び出しへprevious_stateが渡る', async () => {
    const { llm, calls } = fakeLlm(() => JSON.stringify(validState))
    const store = new ContextStore()
    store.addSegment(segment('s1', '田中です。治験DXの件、予算は凍結継続で。'))
    const extractor = new MeetingStateExtractor(llm as never, store)

    await extractor.update('ja')
    expect(store.promptContext()).toContain('# 会議の状態')

    await extractor.update('ja')
    const secondCall = JSON.stringify(calls[1])
    expect(secondCall).toContain('previous_state')
    expect(secondCall).toContain('製薬の治験DX')
  })

  it('LLM例外でもthrowせず、既存状態を維持する(フェイルオープン)', async () => {
    const failing = {
      local: true,
      fastModel: 'fake',
      qualityModel: 'fake',
      client: {
        chat: {
          completions: {
            create: async () => {
              throw new Error('LLM down')
            }
          }
        }
      }
    }
    const store = new ContextStore()
    store.addSegment(segment('s1', 'テスト発言'))
    store.setMeetingState(validState)
    const extractor = new MeetingStateExtractor(failing as never, store)

    await expect(extractor.update('ja')).resolves.toBeUndefined()
    expect(store.promptContext()).toContain('製薬の治験DX')
  })

  it('不正JSON応答でも状態を壊さない', async () => {
    const { llm } = fakeLlm(() => 'すみません、JSONでは出せません')
    const store = new ContextStore()
    store.addSegment(segment('s1', 'テスト発言'))
    store.setMeetingState(validState)
    const extractor = new MeetingStateExtractor(llm as never, store)

    await expect(extractor.update('ja')).resolves.toBeUndefined()
    expect(store.promptContext()).toContain('製薬の治験DX')
  })

  it('端末内からcloudへ復旧しても既処理発言とprevious_stateを暗黙送信しない', async () => {
    const local = fakeLlm(() => JSON.stringify(validState))
    const cloud = fakeLlm(() => JSON.stringify({ ...validState, flow: '復旧後の新着だけ' }))
    cloud.llm.local = false
    const store = new ContextStore()
    store.addSegment(segment('before-recovery', '復旧前の機密な発言'))
    const extractor = new MeetingStateExtractor(local.llm as never, store)
    await extractor.update('ja')

    extractor.replaceLlm(cloud.llm as never)
    store.addSegment(segment('after-recovery', '復旧後の新しい発言'))
    await extractor.update('ja')

    const userContent = (cloud.calls[0]?.[1] as { content?: unknown } | undefined)?.content
    expect(userContent).toContain('復旧後の新しい発言')
    expect(userContent).not.toContain('復旧前の機密な発言')
    expect(userContent).not.toContain('previous_state')
  })
})
