import { describe, expect, it } from 'vitest'
import {
  ProvisionalTranslator,
  splitSentences,
  type ProvisionalRequest
} from '../src/main/pipeline/translate/provisional'

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const cfg = () => ({ debounceMs: 10, minTailChars: 3 })

function harness(translateDelayMs = 0): {
  calls: string[]
  emits: Array<{ id: string; text: string }>
  tr: ProvisionalTranslator
} {
  const calls: string[] = []
  const emits: Array<{ id: string; text: string }> = []
  const tr = new ProvisionalTranslator(
    async (req: ProvisionalRequest) => {
      calls.push(req.text)
      if (translateDelayMs > 0) await delay(translateDelayMs)
      return `ja(${req.text})`
    },
    (id, _target, text) => emits.push({ id, text }),
    cfg
  )
  return { calls, emits, tr }
}

describe('S44-1: 速報(暫定)訳レーン', () => {
  it('文分割: 完結文と末尾未完部分', () => {
    expect(splitSentences('One. Two! Thr')).toEqual({ complete: ['One.', 'Two!'], tail: 'Thr' })
    expect(splitSentences('こんにちは。続きです')).toEqual({
      complete: ['こんにちは。'],
      tail: '続きです'
    })
  })

  it('デバウンス後に暫定訳をemitし、完結文はキャッシュして再訳しない', async () => {
    const { calls, emits, tr } = harness()
    tr.offer('seg1', 'ja', 'We cannot let them.', undefined, 'remote')
    await delay(30)
    expect(emits).toHaveLength(1)
    expect(emits[0].text).toBe('ja(We cannot let them.)')

    // 同じ文+末尾未完部分が伸びた: 完結文は再訳せず末尾だけ訳す
    tr.offer('seg1', 'ja', 'We cannot let them. You will see', undefined, 'remote')
    await delay(30)
    expect(emits).toHaveLength(2)
    expect(emits[1].text).toBe('ja(We cannot let them.)ja(You will see)')
    expect(calls.filter((c) => c === 'We cannot let them.')).toHaveLength(1)
  })

  it('飛行中の新partialはlatest-winsで1回だけ追走する', async () => {
    const { calls, emits, tr } = harness(25)
    tr.offer('seg1', 'ja', 'first version', undefined, 'remote')
    await delay(15) // デバウンス発火→飛行中
    tr.offer('seg1', 'ja', 'second version A', undefined, 'remote')
    tr.offer('seg1', 'ja', 'second version B', undefined, 'remote')
    await delay(120)
    // 1回目(first)+追走1回(最新のB)。Aは訳されない
    expect(emits.map((e) => e.text)).toEqual(['ja(first version)', 'ja(second version B)'])
    expect(calls).not.toContain('second version A')
  })

  it('settle前に開始した飛行の結果は捨てる(清書を上書きしない)', async () => {
    const { emits, tr } = harness(25)
    tr.offer('seg1', 'ja', 'will be settled', undefined, 'remote')
    await delay(15) // 飛行中
    tr.settle('seg1')
    await delay(80)
    expect(emits).toHaveLength(0)
  })

  it('S45-3: settle後の新offer=結合継続として再オープンし、速報を再開する', async () => {
    const { calls, emits, tr } = harness()
    tr.offer('seg1', 'ja', 'First sentence.', undefined, 'me')
    await delay(30)
    expect(emits).toHaveLength(1)
    tr.settle('seg1') // 確定(清書へ)
    // 後続発話が結合され、結合後テキストで速報が再開する
    tr.offer('seg1', 'ja', 'First sentence. Second part', undefined, 'me')
    await delay(30)
    expect(emits).toHaveLength(2)
    expect(emits[1].text).toBe('ja(First sentence.)ja(Second part)')
    // 文キャッシュ持ち越し: First sentence.は再訳されない
    expect(calls.filter((c) => c === 'First sentence.')).toHaveLength(1)
  })

  it('reset後は全セグメントが無効', async () => {
    const { emits, tr } = harness()
    tr.offer('seg1', 'ja', 'before reset', undefined, 'remote')
    tr.reset()
    await delay(40)
    expect(emits).toHaveLength(0)
  })

  it('短すぎる末尾は訳さない(点滅防止)', async () => {
    const { calls, tr } = harness()
    tr.offer('seg1', 'ja', 'Complete sentence. ab', undefined, 'remote')
    await delay(30)
    expect(calls).toEqual(['Complete sentence.'])
  })
})

describe('S44-1: 初回partialは即訳(デバウンス待ちなし)', () => {
  it('最初のofferはデバウンス0で飛ぶ', async () => {
    const { emits, tr } = harness()
    tr.offer('seg1', 'ja', 'Immediate first.', undefined, 'remote')
    await delay(5) // debounceMs=10より短い待ちでemit済み
    expect(emits).toHaveLength(1)
    expect(emits[0].text).toBe('ja(Immediate first.)')
  })
})

describe('S45-3改: sentenceモード(結合継続)は完結文の増分だけ訳す', () => {
  it('新規の完結文が無ければ飛ばず、tailも訳さない', async () => {
    const { calls, emits, tr } = harness()
    tr.offer('seg1', 'ja', 'Done sentence.', undefined, 'me', 'sentence')
    await delay(30)
    expect(emits).toHaveLength(1)
    // tailだけ伸びた: 増分なし=飛ばない(MTレーンを消費しない)
    tr.offer('seg1', 'ja', 'Done sentence. growing tail here', undefined, 'me', 'sentence')
    await delay(30)
    expect(emits).toHaveLength(1)
    expect(calls).toEqual(['Done sentence.'])
    // 文が完結したら増分1文だけ訳して更新
    tr.offer('seg1', 'ja', 'Done sentence. Second done.', undefined, 'me', 'sentence')
    await delay(30)
    expect(emits).toHaveLength(2)
    expect(calls).toEqual(['Done sentence.', 'Second done.'])
  })
})
