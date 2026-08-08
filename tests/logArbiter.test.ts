import { describe, expect, it } from 'vitest'
import {
  containment,
  judgeMeCandidate,
  judgeRemoteCandidate,
  textNgrams,
  type ArbiterConfig,
  type ArbiterHistory
} from '@shared/logArbiter'

const cfg: ArbiterConfig = {
  windowMs: 30_000,
  containmentThreshold: 0.55,
  aiOutTailMs: 8_000,
  remoteActiveMs: 10_000
}

const emptyHistory = (): ArbiterHistory => ({ spoken: [], remote: [] })

describe('S19-1: LogArbiter調停ルール', () => {
  it('実地再現: 送出訳の細切れエコーを表記差があってもdropする', () => {
    const history = emptyHistory()
    history.spoken.push({
      text: "Um, my name is Taku Tsudzuki, and I have a lovely little daughter and a lovely little wife, and I'm a thirty-three-year-old man living the best days of my life.",
      atMs: 1_000
    })

    expect(
      judgeRemoteCandidate(
        'My name is Taku Suzuki.',
        6_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('drop-echo')
  })

  it('同じ文面でもAI送出時間窓外ならacceptする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'My name is Taku Suzuki.', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        'My name is Taku Suzuki.',
        12_001,
        [{ startMs: 2_000, endMs: 4_000 }],
        history,
        cfg
      )
    ).toBe('accept')
  })

  it('AI送出時間窓内でも無関係な相手発話はacceptする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: 'We should finalize the budget by Friday.', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        'Do you have any pet?',
        5_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('accept')
  })

  it('相手final直後の同文me混入だけをdropする', () => {
    const history = emptyHistory()
    history.remote.push({ text: "Do you have any pets? What's her name?", atMs: 10_000 })

    expect(judgeMeCandidate('Do you have any pets', 12_000, history, cfg)).toBe(
      'drop-reverse'
    )
    expect(judgeMeCandidate('I have a dog named Pochi', 12_000, history, cfg)).toBe('accept')
    expect(judgeMeCandidate('Do you have any pets', 20_001, history, cfg)).toBe('accept')
  })

  it('非既定ペア: 中文送出の断片エコーをdropする', () => {
    const history = emptyHistory()
    history.spoken.push({ text: '我叫铃木拓', atMs: 1_000 })

    expect(
      judgeRemoteCandidate(
        '我叫铃木',
        5_000,
        [{ startMs: 2_000, endMs: 3_000 }],
        history,
        cfg
      )
    ).toBe('drop-echo')
  })
})

describe('S19-1: textNgrams/containment境界', () => {
  it('空文字とCJK 1文字は空集合、ラテン1単語は1-gramにする', () => {
    expect(textNgrams('')).toEqual(new Set())
    expect(textNgrams('我')).toEqual(new Set())
    expect(textNgrams(' HELLO! ')).toEqual(new Set(['hello']))
  })

  it('混在文はラテン単語とCJK文字バイグラムの和集合にする', () => {
    expect(textNgrams('Hello, 世界!')).toEqual(new Set(['hello', '世界']))
  })

  it('containmentはcandidate側を分母にし、空集合なら0にする', () => {
    expect(containment(new Set(), new Set(['hello']))).toBe(0)
    expect(containment(new Set(['my', 'name']), new Set(['my', 'name', 'is']))).toBe(1)
    expect(containment(new Set(['my', 'name']), new Set(['my']))).toBe(0.5)
  })
})
