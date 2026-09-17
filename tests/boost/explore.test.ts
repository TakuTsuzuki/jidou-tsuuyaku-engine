/**
 * 網羅探索(明示状態モデル検査)の回帰。property test(乱数歩行)と違い、各状態から
 * command・外部の事実・効果の全 outcome を**全部**枝分かれさせ、depth 4 までの全状態で
 * O1〜O6(busy 終端・表示=provider・admission なしの cloud 効果・recovery none の限定・出口・意図対応)を検査する。
 * 本体: scripts/lib/boostExplorer.ts(CLI: scripts/boost-explore.ts で depth 6 以上を回す)。
 */
import { describe, expect, it } from 'vitest'
import { explore } from '../../scripts/lib/boostExplorer'

describe('Boost 状態機械の網羅探索(depth 4)', () => {
  it('全状態で不変条件 O1〜O6 が成立し、command+効果完了だけで local へ戻れる', async () => {
    const result = await explore({ maxDepth: 4, maxStates: 6_000 })
    expect(result.states.size).toBeGreaterThan(500)
    const summary = result.findings.map((f) => `${f.oracle}: ${f.detail.slice(0, 200)}\n  ${f.path.join(' → ')}`).join('\n')
    expect(result.findings, summary).toEqual([])
  }, 180_000)
})
