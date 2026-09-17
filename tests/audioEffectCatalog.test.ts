/**
 * 音声経路の継ぎ目(終端を誰も持たない効果・期限の無い待ち・枯渇の分岐)の件数を固定する。
 *
 * 設計: docs/design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md §3/§6。
 * Boost 側は調停器形なので網羅探索で状態を全列挙できるが、音声経路はまだ 5 つの小さな状態機械で、
 * 効果の完了が事実として戻らない継ぎ目が残る。**増えたら落とす**のがこの検査の役目。
 * 減らす(移行の段 1)ときは期待値を下げる。上げる変更は、理由を同設計書に書いてから。
 */
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

interface Catalog {
  counts: {
    'X1-void': number
    'X1-catch': number
    'X2-unbounded': number
    'X3-exhaustion-unannounced': number
    'X3-exhaustion-total': number
  }
  dual: string[]
}

function catalog(): Catalog {
  const root = resolve(import.meta.dirname, '..')
  const out = execFileSync(resolve(root, 'node_modules/.bin/tsx'), [resolve(root, 'scripts/audio-effect-catalog.ts'), '--json'], {
    cwd: root, encoding: 'utf8'
  })
  return JSON.parse(out.trim().split('\n').at(-1)!) as Catalog
}

describe('音声経路の継ぎ目カタログ(増やさない)', () => {
  const current = catalog()

  it('X1: 撃ちっぱなしの効果(void / 握り潰す catch)が増えていない', () => {
    expect(current.counts['X1-void'], '効果を void で撃ちっぱなしにする箇所が増えた').toBeLessThanOrEqual(34)
    expect(current.counts['X1-catch'], '結果を握り潰す catch が増えた').toBeLessThanOrEqual(6)
  })

  it('X2: 期限の無い helper 待ちが 0(CoreAudio が固まっても会議ごと止まらない)', () => {
    // audioSetup の全ヘルパー実行は既定 10 秒で SIGKILL する(S6-15)。この既定を外すと 14 件へ戻り落ちる
    expect(current.counts['X2-unbounded'], 'CoreAudio ヘルパーの待ちに期限が無い(固まると通訳が止まる)').toBe(0)
  })

  it('X3: 再試行の枯渇は必ず利用者へ届く(無言の打ち切りを作らない)', () => {
    expect(current.counts['X3-exhaustion-unannounced'], '枯渇したのに何も知らせない分岐がある').toBe(0)
    expect(current.counts['X3-exhaustion-total']).toBeGreaterThan(0)
  })

  it('X6: 戻り方が二通りの port(await と void の混在)が増えていない', () => {
    expect(current.dual.length, '同じ port を await と void の両方で呼ぶ箇所が増えた').toBeLessThanOrEqual(7)
  })
})
