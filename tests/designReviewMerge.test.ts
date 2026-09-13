import { describe, expect, it } from 'vitest'
import { mergeReviews, parseJsonArray, similarity } from '../scripts/design-review/merge.mjs'

describe('DESIGN-PRINCIPLES §2 目の検査: 複数レビュアーの一覧を一致数で並べる(純関数)', () => {
  it('同じ surface の似た指摘を束ね、レビュアー数を一致数にする。違う surface は束ねない', () => {
    const merged = mergeReviews([
      { reviewer: 'a', ok: true, rows: [{ surface: 'tip-sheet', aspect: 3, finding: '5万円特典の段落が5行を占め、投げ銭の軽さと釣り合わない', fix: '1行にする', confidence: 0.8 }] },
      { reviewer: 'b', ok: true, rows: [{ surface: 'tip-sheet.png', aspect: 2, finding: '下部の5万円の特典の段落が5行あり、応援の軽さと釣り合わない', fix: '詳細へ', confidence: 0.6 },
        { surface: 'boost-sheet', aspect: 1, finding: '横長で枚数と価格が離れる', fix: '幅を縮める', confidence: 0.9 }] }
    ])
    expect(merged[0]).toMatchObject({ surface: 'tip-sheet', agree: 2, reviewers: ['a', 'b'], confidence: 0.8 })
    expect(merged[1]).toMatchObject({ surface: 'boost-sheet', agree: 1 })
  })
  it('壊れた行は捨て、JSON はコードフェンスや前置きがあっても拾う', () => {
    expect(parseJsonArray('前置き\n```json\n[{"surface":"x","finding":"y"}]\n```')).toEqual([{ surface: 'x', finding: 'y' }])
    expect(() => parseJsonArray('nothing')).toThrow()
    expect(mergeReviews([{ reviewer: 'a', ok: true, rows: [{ surface: '', finding: 'no surface' }, { finding: 'no surface either' }] }])).toEqual([])
  })
  it('類似度は文字bigramのJaccardで、無関係な文は束ねない', () => {
    expect(similarity('主ボタンが灰色で価格より目立つ', '押せないボタンが灰色の帯で価格より目立つ')).toBeGreaterThan(0.22)
    expect(similarity('主ボタンが灰色で価格より目立つ', 'カレンダー連携で出席者を議事録へ')).toBeLessThan(0.1)
  })
})
