import { describe, expect, it } from 'vitest'
import { buildContextDigest, digestLine } from '../src/main/pipeline/context/contextDigest'
import { estimateTokens } from '../src/main/pipeline/profile/tokens'
import type { TranscriptSegment } from '../src/shared/types'

function segment(id: string, text: string, speaker = 'S1'): TranscriptSegment {
  return { id, speaker, lang: 'ja', text, isFinal: true, startMs: 0 }
}

/**
 * R14/S36-1: 古い発言を「捨てる」のではなく上限付きダイジェストへ畳み、
 * リアルタイムレーンのプロンプトが会議長に比例して膨らまないことを保証する。
 */
describe('S36-1 buildContextDigest: 古い文脈の上限付き圧縮', () => {
  it('会議がどれだけ長くても推定トークン上限を必ず守る', () => {
    const segments = Array.from({ length: 500 }, (_, i) =>
      segment(`s${i}`, `決定事項${i}: ${'この案件は次の四半期へ持ち越す。'.repeat(4)}`)
    )

    const digest = buildContextDigest(segments, 200)

    expect(digest).not.toBe('')
    expect(estimateTokens(digest)).toBeLessThanOrEqual(200)
  })

  it('上限内なら新しい発言が優先して残る', () => {
    const segments = [
      segment('s1', `oldest-${'a'.repeat(200)}`),
      segment('s2', `newest-${'b'.repeat(200)}`)
    ]

    const digest = buildContextDigest(segments, 60)

    expect(digest).toContain('newest-')
    expect(digest).not.toContain('oldest-')
  })

  it('話者を保持し、時系列順(古い→新しい)で並べる', () => {
    const digest = buildContextDigest(
      [segment('s1', '見積もりを送ります', 'me'), segment('s2', '確認します', 'S2')],
      200
    )

    expect(digest.indexOf('見積もり')).toBeLessThan(digest.indexOf('確認'))
    expect(digest).toContain('me:')
    expect(digest).toContain('S2:')
  })

  it('連続する重複発言は1行へ畳む(マイク回り込み等の反復でトークンを使わない)', () => {
    const digest = buildContextDigest(
      [
        segment('s1', '本日はよろしくお願いします'),
        segment('s2', '本日はよろしくお願いします'),
        segment('s3', '本日はよろしくお願いします')
      ],
      400
    )

    expect(digest.match(/本日はよろしくお願いします/g)).toHaveLength(1)
  })

  it('空入力・上限0では空文字を返す', () => {
    expect(buildContextDigest([], 400)).toBe('')
    expect(buildContextDigest([segment('s1', 'あいうえお')], 0)).toBe('')
  })

  it('未確定セグメントは含めない', () => {
    const interim: TranscriptSegment = { ...segment('s1', 'interim-text'), isFinal: false }

    expect(buildContextDigest([interim], 400)).toBe('')
  })

  // CORE-5/R23: 非既定ペア(zh)を含む言語で同じ性質が成り立つこと
  it('zh・enでも上限を守り、サロゲートペアを壊さない', () => {
    const zh = Array.from({ length: 80 }, (_, i) => segment(`z${i}`, `这个项目${i}需要在下个季度完成。`, 'S2'))
    const en = Array.from({ length: 80 }, (_, i) => segment(`e${i}`, `We must ship item ${i} next quarter.`))
    const emoji = [segment('x1', `結論🧑‍🚀${'👩‍👩‍👧‍👦'.repeat(40)}`)]

    // 正当なサロゲートペア(絵文字)は残るが、片割れだけの孤立サロゲートは残らないこと
    const loneSurrogate = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/

    for (const segs of [zh, en, emoji]) {
      const digest = buildContextDigest(segs, 120)
      expect(estimateTokens(digest)).toBeLessThanOrEqual(120)
      expect(digest).not.toMatch(loneSurrogate)
    }
    // ZWJ結合絵文字が途中で割れていない(結合子で終わらない)
    expect(buildContextDigest(emoji, 120).endsWith('‍…')).toBe(false)
  })
})

describe('S36-1 digestLine: 1発言の要約表現', () => {
  it('長い発言は文境界を優先して切り詰める', () => {
    const line = digestLine(segment('s1', '結論から言います。次の四半期へ持ち越します。理由は三つあります。'), 20)

    expect(line.startsWith('S1: 結論から言います。')).toBe(true)
    expect(line.length).toBeLessThan(60)
  })

  it('文境界がなければ文字数で切り、省略記号を付ける', () => {
    const line = digestLine(segment('s1', 'あ'.repeat(300)), 20)

    expect(line).toContain('…')
    expect(estimateTokens(line)).toBeLessThanOrEqual(20)
  })
})
