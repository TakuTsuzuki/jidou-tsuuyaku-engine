// S16-2: appendガード(LLM出力の単調性の機械強制。INV-2)
import { describe, expect, it } from 'vitest'
import { guardAppend } from '../src/shared/simul/appendOnly'

describe('S16-2 guardAppend: echo除去', () => {
  it('dstが空なら出力全量が追記可能', () => {
    expect(guardAppend('', 'こんにちは。')).toEqual({ appendDelta: 'こんにちは。', abort: false })
  })

  it('出力がdst全文の再出力+続きなら、続きだけを返す', () => {
    const r = guardAppend('こんにちは。', 'こんにちは。今日は良い天気です。')
    expect(r).toEqual({ appendDelta: '今日は良い天気です。', abort: false })
  })

  it('出力先頭がdst末尾の繰り返しなら重複をtrimする', () => {
    const r = guardAppend('私は元気です。', 'です。そして会議を始めます。')
    expect(r).toEqual({ appendDelta: 'そして会議を始めます。', abort: false })
  })

  it('出力がdstのプレフィックス(echo進行中)なら何も追記せず待つ', () => {
    const r = guardAppend('こんにちは。今日は', 'こんにちは。')
    expect(r).toEqual({ appendDelta: '', abort: false })
  })

  it('重複がなければ出力全量が追記可能', () => {
    const r = guardAppend('こんにちは。', 'さて本題です。')
    expect(r).toEqual({ appendDelta: 'さて本題です。', abort: false })
  })
})

describe('S16-2 guardAppend: 書き換えabort', () => {
  it('dstを先頭から再出力しつつ途中で乖離したらabort(dstは不変)', () => {
    const r = guardAppend('私は昨日東京へ行きました。', '私は昨日大阪へ行きました。')
    expect(r.abort).toBe(true)
    expect(r.appendDelta).toBe('')
  })

  it('短い偶然の一致(4文字未満)ではabortしない', () => {
    const r = guardAppend('はい、そうです。', 'はい、承知しました。')
    expect(r.abort).toBe(false)
  })
})

// ---- プロパティテスト(seeded PRNG) ----

function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const PIECES = ['今日は', '良い天気です。', '会議を', '始めます。', 'よろしく', 'お願いします。', 'さて', '次の議題へ。']

describe('S16-2 プロパティ: 任意入力列でdstは単調(prefix保存)', () => {
  it('100ケース: dstCommitted(t)は常にdstCommitted(t+1)のプレフィックス', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const rnd = mulberry32(seed)
      const pick = <T>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)]
      let dst = ''
      for (let i = 0; i < 30; i++) {
        // ランダムなLLM出力: 純増分/echo付き/dst再出力/でたらめ を混ぜる
        const r = rnd()
        let out: string
        if (r < 0.3) out = pick(PIECES) + (rnd() < 0.5 ? pick(PIECES) : '')
        else if (r < 0.5) out = dst.slice(Math.floor(rnd() * dst.length)) + pick(PIECES)
        else if (r < 0.7) out = dst + pick(PIECES)
        else if (r < 0.85) out = dst.slice(0, Math.floor(rnd() * (dst.length + 1)))
        else out = dst.slice(0, Math.floor(rnd() * (dst.length + 1))) + '書き換え' + pick(PIECES)

        const prev = dst
        const { appendDelta, abort } = guardAppend(dst, out)
        if (abort) {
          expect(appendDelta, `seed=${seed} step=${i}`).toBe('')
        } else {
          dst = dst + appendDelta
        }
        expect(dst.startsWith(prev), `seed=${seed} step=${i}`).toBe(true)
      }
    }
  })
})
