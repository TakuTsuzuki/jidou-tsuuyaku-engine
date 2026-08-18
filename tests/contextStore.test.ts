import { describe, expect, it } from 'vitest'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import { estimateTokens } from '../src/main/pipeline/profile/tokens'
import { config } from '../src/main/config'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, speaker = 'S1'): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs: 0 }
}

describe('S36-1 ContextStore: promptContextの上限化とローリング圧縮', () => {
  it('会議が長くなってもpromptContextは上限トークンを超えない', () => {
    const store = new ContextStore()
    for (let i = 0; i < 400; i += 1) {
      store.addSegment(segment(`s${i}`, `議題${i}について検討します。${'詳細な背景説明が続きます。'.repeat(3)}`))
    }

    const context = store.promptContext()

    expect(context).not.toBe('')
    expect(estimateTokens(context)).toBeLessThanOrEqual(config.context.promptMaxTokens)
  })

  it('発話数が増えてもプロンプト長が単調増加しない(原価が会議長に比例しない)', () => {
    const store = new ContextStore()
    const sizes: number[] = []
    for (let i = 0; i < 300; i += 1) {
      store.addSegment(segment(`s${i}`, `決定${i}: この案件は次の四半期へ持ち越します。`))
      if (i % 50 === 49) sizes.push(estimateTokens(store.promptContext()))
    }

    expect(Math.max(...sizes)).toBeLessThanOrEqual(config.context.promptMaxTokens)
    // 後半3点がほぼ一定(上限に張り付く)= 会議長に比例していない
    expect(Math.max(...sizes.slice(-3)) - Math.min(...sizes.slice(-3))).toBeLessThan(
      config.context.promptMaxTokens * 0.2
    )
  })

  it('古い発言は捨てられずローリング要約へ畳まれ、直近発言は原文で残る', () => {
    const store = new ContextStore()
    store.addSegment(segment('old', '初回の決定事項は予算の凍結です。'))
    for (let i = 0; i < 60; i += 1) {
      store.addSegment(segment(`s${i}`, `以後の議論${i}が続きます。${'詳細'.repeat(20)}`))
    }
    store.addSegment(segment('newest', '最後の確認事項はスケジュールです。'))

    const context = store.promptContext()

    expect(context).toContain('最後の確認事項') // 直近は原文
    expect(context).toContain('# ここまでの要約') // 古い分は要約セクションへ
    expect(estimateTokens(context)).toBeLessThanOrEqual(config.context.promptMaxTokens)
  })

  it('スレッド初期化で圧縮済み要約も破棄される(S13-1)', () => {
    const store = new ContextStore()
    for (let i = 0; i < 80; i += 1) store.addSegment(segment(`s${i}`, `発言${i}。${'内容'.repeat(20)}`))

    store.reset()

    expect(store.promptContext()).toBe('')
  })

  it('finalSegments()は圧縮の影響を受けず全件を返す(履歴・エクスポートの正)', () => {
    const store = new ContextStore()
    for (let i = 0; i < 120; i += 1) store.addSegment(segment(`s${i}`, `発言${i}。${'内容'.repeat(20)}`))

    expect(store.finalSegments()).toHaveLength(120)
  })
})
