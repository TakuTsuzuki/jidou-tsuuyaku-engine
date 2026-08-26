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

  it('settle後はemitしない(清書レーンとの競合防止)', async () => {
    const { emits, tr } = harness(25)
    tr.offer('seg1', 'ja', 'will be settled', undefined, 'remote')
    await delay(15) // 飛行中
    tr.settle('seg1')
    await delay(80)
    expect(emits).toHaveLength(0)
    // settle後の再offerも無視
    tr.offer('seg1', 'ja', 'after settle', undefined, 'remote')
    await delay(40)
    expect(emits).toHaveLength(0)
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

describe('S44-1: 速報訳の複数ターゲット', () => {
  it('同一セグメントのja/enが独立して速報訳をemitし、同時実行数は従来どおり1', async () => {
    const calls: ProvisionalRequest[] = []
    const emits: Array<{ id: string; target: string; text: string }> = []
    let active = 0
    let maxActive = 0
    const tr = new ProvisionalTranslator(
      async (req) => {
        calls.push(req)
        active++
        maxActive = Math.max(maxActive, active)
        await delay(15)
        active--
        return `${req.targetLang}(${req.text})`
      },
      (id, target, text) => emits.push({ id, target, text }),
      cfg
    )

    tr.offer('seg-multi', 'ja', 'Shared partial', 'zh', 'remote')
    tr.offer('seg-multi', 'en', 'Shared partial', 'zh', 'remote')
    await delay(80)

    expect(calls.map((req) => req.targetLang)).toEqual(['ja', 'en'])
    expect(emits).toEqual([
      { id: 'seg-multi', target: 'ja', text: 'ja(Shared partial)' },
      { id: 'seg-multi', target: 'en', text: 'en(Shared partial)' }
    ])
    expect(maxActive).toBe(1)
  })

  it('zh原文からja/en併記の両ターゲットへsourceLangを保って速報訳する(CORE-5)', async () => {
    const calls: ProvisionalRequest[] = []
    const emits: Array<{ target: string; text: string }> = []
    const tr = new ProvisionalTranslator(
      async (req) => {
        calls.push(req)
        return `${req.targetLang}:${req.text}`
      },
      (_id, target, text) => emits.push({ target, text }),
      cfg
    )

    tr.offer('seg-zh', 'ja', '今天会下雨。', 'zh', 'remote')
    tr.offer('seg-zh', 'en', '今天会下雨。', 'zh', 'remote')
    await delay(30)

    expect(calls.map(({ sourceLang, targetLang }) => ({ sourceLang, targetLang }))).toEqual([
      { sourceLang: 'zh', targetLang: 'ja' },
      { sourceLang: 'zh', targetLang: 'en' }
    ])
    expect(emits).toEqual([
      { target: 'ja', text: 'ja:今天会下雨。' },
      { target: 'en', text: 'en:今天会下雨。' }
    ])
  })

  it('同一segmentIdへの言語変更後offerは新targetで速報訳を開始する', async () => {
    const emits: Array<{ target: string; text: string }> = []
    const tr = new ProvisionalTranslator(
      async (req) => `${req.targetLang}(${req.text})`,
      (_id, target, text) => emits.push({ target, text }),
      cfg
    )

    tr.offer('seg-change', 'ja', 'before change', 'en', 'remote')
    await delay(20)
    tr.offer('seg-change', 'en', 'after change', 'ja', 'remote')
    await delay(30)

    expect(emits).toEqual([
      { target: 'ja', text: 'ja(before change)' },
      { target: 'en', text: 'en(after change)' }
    ])
  })

  it('単一ターゲットは初回を即時実行し、settle後に飛行中の結果を破棄する', async () => {
    let finish!: (text: string) => void
    const calls: ProvisionalRequest[] = []
    const emits: string[] = []
    const tr = new ProvisionalTranslator(
      (req) => {
        calls.push(req)
        return new Promise<string>((resolve) => {
          finish = resolve
        })
      },
      (_id, _target, text) => emits.push(text),
      cfg
    )

    tr.offer('seg-single', 'ja', 'immediate then settle', 'en', 'remote')
    expect(calls).toHaveLength(1)
    tr.settle('seg-single')
    finish('discarded')
    await delay(0)

    expect(emits).toEqual([])
  })
})
