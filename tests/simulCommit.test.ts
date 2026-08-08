// S16-1: コミットポリシー(whisper partial列→単調なコミット済みソース。INV-1)
import { describe, expect, it } from 'vitest'
import {
  advanceCommit,
  initialCommitState,
  normalizeSource,
  reconcileAppend,
  snapToWordBoundary,
  type CommitPolicyConfig,
  type CommitState
} from '../src/shared/simul/commitPolicy'

const cfg = (over: Partial<CommitPolicyConfig> = {}): CommitPolicyConfig => ({
  agreementN: 2,
  guardTailChars: 2,
  maxHoldMs: 2500,
  ...over
})

/** partial列を順に流すヘルパ(atMsは300ms間隔) */
function feed(
  inputs: Array<{ text: string; isFinal?: boolean; atMs?: number }>,
  c: CommitPolicyConfig
): { state: CommitState; deltas: string[] } {
  let state = initialCommitState()
  const deltas: string[] = []
  inputs.forEach((input, i) => {
    const r = advanceCommit(
      state,
      { text: input.text, isFinal: input.isFinal ?? false, atMs: input.atMs ?? i * 300 },
      c
    )
    state = r.state
    if (r.commitDelta) deltas.push(r.commitDelta)
  })
  return { state, deltas }
}

describe('S16-1 advanceCommit: agreement成立', () => {
  it('連続2 partialの共通プレフィックス(-guardTail、語境界スナップ)をコミットする', () => {
    const { state, deltas } = feed(
      [{ text: 'こんにちは皆さん' }, { text: 'こんにちは皆さん今日は' }],
      cfg()
    )
    // LCP=こんにちは皆さん(8) - guard2 = 6 → 語境界スナップ → こんにちは(5)
    expect(state.committed).toBe('こんにちは')
    expect(deltas).toEqual(['こんにちは'])
  })

  it('agreementN未満(partial 1個)ではコミットしない', () => {
    const { state } = feed([{ text: 'こんにちは皆さん' }], cfg())
    expect(state.committed).toBe('')
  })

  it('committedは後続partialで単調に伸びる', () => {
    const { state, deltas } = feed(
      [
        { text: 'こんにちは皆さん' },
        { text: 'こんにちは皆さん今日は' },
        { text: 'こんにちは皆さん今日は良い天気ですね' },
        { text: 'こんにちは皆さん今日は良い天気ですねさて' }
      ],
      cfg()
    )
    expect(state.committed.startsWith('こんにちは')).toBe(true)
    expect(deltas.join('')).toBe(state.committed)
  })
})

describe('S16-1 advanceCommit: guardTail保留', () => {
  it('末尾guardTailChars文字は一致していてもコミットしない', () => {
    const { state } = feed(
      [{ text: 'こんにちは' }, { text: 'こんにちは' }],
      cfg({ guardTailChars: 6 })
    )
    expect(state.committed).toBe('')
  })
})

describe('S16-1 advanceCommit: maxHold強制コミット', () => {
  it('候補が進まないまま滞留したらguardTail無視で語境界までコミットする', () => {
    const c = cfg({ guardTailChars: 6, maxHoldMs: 2500 })
    const { state, deltas } = feed(
      [
        { text: 'こんにちは', atMs: 0 },
        { text: 'こんにちは', atMs: 300 }, // 滞留開始
        { text: 'こんにちは', atMs: 1000 },
        { text: 'こんにちは', atMs: 3000 } // 300から2700ms経過 → 強制
      ],
      c
    )
    expect(state.committed).toBe('こんにちは')
    expect(deltas).toEqual(['こんにちは'])
  })

  it('maxHold未満では保留のまま', () => {
    const c = cfg({ guardTailChars: 6, maxHoldMs: 2500 })
    const { state } = feed(
      [
        { text: 'こんにちは', atMs: 0 },
        { text: 'こんにちは', atMs: 300 },
        { text: 'こんにちは', atMs: 2000 }
      ],
      c
    )
    expect(state.committed).toBe('')
  })
})

describe('S16-1 advanceCommit: final reconcile', () => {
  it('finalで残り全量を確定する', () => {
    let { state } = feed([{ text: 'こんにちは皆さん' }, { text: 'こんにちは皆さん今日は' }], cfg())
    const r = advanceCommit(
      state,
      { text: 'こんにちは皆さん今日は良い天気です', isFinal: true, atMs: 900 },
      cfg()
    )
    expect(r.state.committed).toBe('こんにちは皆さん今日は良い天気です')
    expect(r.state.committed).toBe('こんにちは' + r.commitDelta)
  })

  it('finalがcommittedのプレフィックスでなくてもcommittedは縮まない(INV-1)', () => {
    const state: CommitState = { committed: 'こんにちは皆さん', history: [], pendingSinceMs: null }
    const r = advanceCommit(
      state,
      { text: '皆さん今日は', isFinal: true, atMs: 1000 },
      cfg()
    )
    // committed絶対視+末尾重複除去(「皆さん」を二重にしない)
    expect(r.state.committed).toBe('こんにちは皆さん今日は')
    expect(r.commitDelta).toBe('今日は')
  })
})

describe('S16-1 advanceCommit: 語頭書き換え無視', () => {
  it('candidateがcommittedで始まらないpartialはコミットに使わない(INV-1優先)', () => {
    let state = feed([{ text: 'こんにちは皆さん' }, { text: 'こんにちは皆さん今日は' }], cfg()).state
    const before = state.committed
    expect(before).toBe('こんにちは')
    // whisperが語頭を書き換えた列
    const r1 = advanceCommit(state, { text: 'こんばんは皆さん今日は', isFinal: false, atMs: 600 }, cfg())
    const r2 = advanceCommit(r1.state, { text: 'こんばんは皆さん今日は', isFinal: false, atMs: 900 }, cfg())
    expect(r1.commitDelta).toBe('')
    expect(r2.commitDelta).toBe('')
    expect(r2.state.committed).toBe(before)
  })
})

describe('S16-1 reconcileAppend / 補助関数', () => {
  it('fullがcommittedで始まるなら残りをそのまま返す', () => {
    expect(reconcileAppend('今日は', '今日は良い天気')).toBe('良い天気')
  })
  it('末尾重複を除去して増分だけ返す', () => {
    expect(reconcileAppend('こんにちは皆さん', '皆さん今日は')).toBe('今日は')
  })
  it('committedが空なら全量', () => {
    expect(reconcileAppend('', 'こんにちは')).toBe('こんにちは')
  })
  it('fullがcommittedの一部しかカバーしないなら増分なし', () => {
    expect(reconcileAppend('こんにちは皆さん', 'こんにちは')).toBe('')
  })
  it('normalizeSource: NFKC+空白の畳み込み', () => {
    expect(normalizeSource('Hello  world')).toBe('Hello world')
    expect(normalizeSource(' テスト')).toBe('テスト')
  })
  it('snapToWordBoundary: limit以下の最大語境界へ切り下げる', () => {
    // こんにちは(5) 皆さん(8)
    expect(snapToWordBoundary('こんにちは皆さん', 6)).toBe(5)
    expect(snapToWordBoundary('こんにちは皆さん', 8)).toBe(8)
    expect(snapToWordBoundary('こんにちは皆さん', 0)).toBe(0)
  })
})

// ---- プロパティテスト(seeded PRNG) ----

/** mulberry32: 再現可能な擬似乱数 */
function mulberry32(seed: number): () => number {
  return () => {
    let t = (seed += 0x6d2b79f5)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const WORDS = ['今日', 'は', '良い', '天気', 'です', '会議', 'を', '始め', 'ます', 'ね', 'さて', '資料', 'の', '共有']

describe('S16-1 プロパティ: ランダムpartial列でも単調性が保たれる', () => {
  it('100ケース: (a)committedは単調伸長 (b)全commitDeltaの連結===最終committed', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const rnd = mulberry32(seed)
      const pick = <T>(arr: T[]): T => arr[Math.floor(rnd() * arr.length)]
      const c = cfg({
        agreementN: 2 + Math.floor(rnd() * 2),
        guardTailChars: Math.floor(rnd() * 7),
        maxHoldMs: 500 + Math.floor(rnd() * 3000)
      })

      let trueWords: string[] = [pick(WORDS)]
      let state = initialCommitState()
      const deltas: string[] = []
      const steps = 5 + Math.floor(rnd() * 20)
      for (let i = 0; i < steps; i++) {
        // 発話が進む
        const grow = Math.floor(rnd() * 3)
        for (let g = 0; g < grow; g++) trueWords.push(pick(WORDS))
        // partial生成: 末尾揺れ(30%)・語頭書き換え(10%)
        let text = trueWords.join('')
        const r = rnd()
        if (r < 0.3) text = text.slice(0, Math.max(1, text.length - 1 - Math.floor(rnd() * 3)))
        else if (r < 0.4) text = pick(WORDS) + text.slice(Math.floor(rnd() * 3))

        const prev = state.committed
        const res = advanceCommit(state, { text, isFinal: false, atMs: i * 300 }, c)
        state = res.state
        if (res.commitDelta) deltas.push(res.commitDelta)
        // (a) 単調伸長: 前のcommittedのプレフィックスであり続ける
        expect(state.committed.startsWith(prev), `seed=${seed} step=${i}`).toBe(true)
        expect(state.committed).toBe(prev + res.commitDelta)
      }
      // final
      const prev = state.committed
      const fin = advanceCommit(
        state,
        { text: trueWords.join(''), isFinal: true, atMs: steps * 300 },
        c
      )
      state = fin.state
      if (fin.commitDelta) deltas.push(fin.commitDelta)
      expect(state.committed.startsWith(prev), `seed=${seed} final`).toBe(true)
      // (b) 増分の連結 === 最終committed
      expect(deltas.join(''), `seed=${seed}`).toBe(state.committed)
    }
  })
})
