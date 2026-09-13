import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DESIGN_LINT_EXCEPTIONS, DESIGN_PRINCIPLE_IDS, lintSurface, type LintNode } from '../src/shared/designLint'

const node = (text: string, over: Partial<LintNode> = {}): LintNode => ({ text, fontSizePx: 15, tag: 'p', buttonKind: null, inDetails: false, ...over })

describe('DP design lint (docs/DESIGN-PRINCIPLES.md ⇔ src/shared/designLint.ts)', () => {
  it('文書の原則IDと lint の規則IDは一致する(検査のない原則は書けない)', () => {
    const doc = readFileSync(resolve(__dirname, '../docs/DESIGN-PRINCIPLES.md'), 'utf8')
    const src = readFileSync(resolve(__dirname, '../src/shared/designLint.ts'), 'utf8')
    for (const id of DESIGN_PRINCIPLE_IDS) {
      expect(doc, `${id} in doc`).toMatch(new RegExp(`\\| ${id} \\|`, 'u'))
      expect(src, `${id} in lint`).toContain(`'${id}'`)
    }
    const docIds = [...doc.matchAll(/\| (DP-\d+) \|/gu)].map((m) => m[1])
    expect(new Set(docIds)).toEqual(new Set(DESIGN_PRINCIPLE_IDS))
    // every code exception is written down in §3 (an exception nobody can read is a silent hole)
    for (const e of DESIGN_LINT_EXCEPTIONS) expect(doc, `${e.principle}/${e.surface} exception in §3`).toContain(e.textIncludes)
  })
  it('例外表: 文書に書かれた違反だけを許し、summary(折りたたみの見出し)は DP-6 の対象外', () => {
    expect(lintSurface({ surface: 'power-up-sheet', nodes: [node('追加機能（近日追加予定）が使えるようになります。')] })).toEqual([])
    expect(lintSurface({ surface: 'boost-sheet', nodes: [node('料金・失効条件', { tag: 'summary', isSummary: true })] })).toEqual([])
    expect(lintSurface({ surface: 'boost-sheet', nodes: [node('失効条件はこちら')] }).map((x) => x.principle)).toEqual(['DP-6'])
  })
  it('DP-1: 購入シートの主ボタンは1つ。設定やおねだりには適用しない', () => {
    const two = [node('買う', { buttonKind: 'primary', tag: 'button' }), node('月額をはじめる', { buttonKind: 'primary', tag: 'button' })]
    expect(lintSurface({ surface: 'boost-sheet', nodes: two }).map((x) => x.principle)).toEqual(['DP-1'])
    expect(lintSurface({ surface: 'settings-account', nodes: two })).toEqual([])
  })
  it('DP-2: 本文は2文・72字まで。ボタンと金額は数えない。折りたたみの中は数えない', () => {
    const long = node('一文目です。二文目です。三文目です。')
    expect(lintSurface({ surface: 'tip-sheet', nodes: [long] })[0]?.principle).toBe('DP-2')
    expect(lintSurface({ surface: 'tip-sheet', nodes: [{ ...long, inDetails: true }] })).toEqual([])
    expect(lintSurface({ surface: 'tip-sheet', nodes: [node('あ'.repeat(73))] })[0]?.principle).toBe('DP-2')
    expect(lintSurface({ surface: 'tip-sheet', nodes: [node('あ'.repeat(72))] })).toEqual([])
  })
  it('DP-3: 大きな金額は1つ。DP-4: 13px未満は不可', () => {
    const big = (t: string) => node(t, { fontSizePx: 34, tag: 'b' })
    expect(lintSurface({ surface: 'boost-sheet', nodes: [big('¥1,000'), big('¥2,850')] }).map((x) => x.principle)).toEqual(['DP-3'])
    expect(lintSurface({ surface: 'boost-sheet', nodes: [big('¥1,000')] })).toEqual([])
    expect(lintSurface({ surface: 'tip-nudge', nodes: [node('5%お得', { fontSizePx: 12 })] }).map((x) => x.principle)).toEqual(['DP-4'])
  })
  it('DP-5〜DP-8: 予定・法定文面・provider名・禁止語', () => {
    expect(lintSurface({ surface: 'power-up-sheet', nodes: [node('この機能は準備中です。')] }).map((x) => x.principle)).toEqual(['DP-5'])
    expect(lintSurface({ surface: 'power-up-sheet', nodes: [node('日割りの返金はありません。')] }).map((x) => x.principle)).toEqual(['DP-6'])
    expect(lintSurface({ surface: 'power-up-sheet', nodes: [node('日割りの返金はありません。', { inDetails: true })] })).toEqual([])
    expect(lintSurface({ surface: 'settings-account', nodes: [node('OpenAIで処理します')] }).map((x) => x.principle)).toEqual(['DP-7'])
    expect(lintSurface({ surface: 'tip-sheet', nodes: [node('寄付をお願いします')] }).map((x) => x.principle)).toEqual(['DP-8'])
  })
})
