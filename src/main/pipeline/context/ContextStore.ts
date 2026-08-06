import type { MeetingBrief, TranscriptSegment } from '@shared/types'

/** JA→EN 採用ペア(スタイル学習データ。編集後の文を正とする) */
export interface StylePair {
  ja: string
  en: string
  editedByUser: boolean
  at: number
}

/**
 * 会話コンテキストの単一の真実源(docs/ARCHITECTURE.md §6)。
 * Translator / Rewriter / Suggester はここからプロンプトを組み立てる。
 */
export class ContextStore {
  private segments: TranscriptSegment[] = []
  private rollingSummary = ''
  private stylePairs: StylePair[] = []
  brief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }

  addSegment(seg: TranscriptSegment): void {
    const i = this.segments.findIndex((s) => s.id === seg.id)
    if (i >= 0) this.segments[i] = seg
    else this.segments.push(seg)
    // TODO(M3): トークン上限を超えたら古いsegmentをrollingSummaryへ圧縮
  }

  /** 確定済みtranscript(時系列)。議事録エクスポート等で使用 */
  finalSegments(): TranscriptSegment[] {
    return this.segments.filter((s) => s.isFinal)
  }

  addStylePair(pair: StylePair): void {
    this.stylePairs.push(pair)
    // TODO(M4): data/style-profile.json へ永続化
  }

  /** R20: 現在のスレッドに属する文脈をすべて破棄する。 */
  reset(): void {
    this.segments = []
    this.rollingSummary = ''
    this.stylePairs = []
    this.brief = { agenda: '', participants: '', myRole: '', glossary: [] }
  }

  /** 翻訳/提案プロンプト用の文脈ブロックを組み立てる */
  promptContext(maxRecent = 30): string {
    const recent = this.segments
      .filter((s) => s.isFinal)
      .slice(-maxRecent)
      .map((s) => `${s.speaker}: ${s.text}`)
      .join('\n')
    const glossary = this.brief.glossary.map((g) => `${g.term} = ${g.translation}`).join('\n')
    return [
      this.brief.agenda && `# 議題\n${this.brief.agenda}`,
      glossary && `# 用語集(訳語はこれに従う)\n${glossary}`,
      this.rollingSummary && `# ここまでの要約\n${this.rollingSummary}`,
      recent && `# 直近の会話\n${recent}`
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  /**
   * R12/R14: Realtime通訳へ渡す、推定トークン上限付きの文脈。
   * ブリーフ→要約→新しい確定発言の順に、収まる要素だけを採用する。
   */
  compressedContext(maxTokens: number): string {
    if (maxTokens <= 0) return ''

    const sections: Array<{ title: string; lines: string[] }> = []
    const addIfFits = (title: string, line: string): void => {
      if (!line) return
      const existing = sections.find((section) => section.title === title)
      if (existing) existing.lines.push(line)
      else sections.push({ title, lines: [line] })

      const candidate = this.renderSections(sections)
      if (this.estimateTokens(candidate) <= maxTokens) return

      if (existing) existing.lines.pop()
      else sections.pop()
    }

    addIfFits('# 会議ブリーフ', this.brief.agenda && `議題: ${this.brief.agenda}`)
    addIfFits('# 会議ブリーフ', this.brief.participants && `参加者: ${this.brief.participants}`)
    for (const entry of this.brief.glossary) {
      addIfFits('# 会議ブリーフ', `用語: ${entry.term} = ${entry.translation}`)
    }
    addIfFits('# ここまでの要約', this.rollingSummary)

    const recentFinals = this.segments.filter((segment) => segment.isFinal).reverse()
    for (const segment of recentFinals) {
      addIfFits('# 直近の確定発言（新しい順）', `${segment.speaker}: ${segment.text}`)
    }

    return this.renderSections(sections)
  }

  private renderSections(sections: Array<{ title: string; lines: string[] }>): string {
    return sections.map((section) => `${section.title}\n${section.lines.join('\n')}`).join('\n\n')
  }

  /** ASCIIは約4文字、非ASCIIは約1.5文字を1 tokenとして保守的に切り上げる。 */
  private estimateTokens(text: string): number {
    let ascii = 0
    let nonAscii = 0
    for (const char of text) {
      if (char.codePointAt(0)! <= 0x7f) ascii += 1
      else nonAscii += 1
    }
    return Math.ceil(ascii / 4 + nonAscii / 1.5)
  }

  /** Rewriterのfew-shotに注入するスタイル例(新しい・編集済み優先) */
  styleExamples(max = 8): StylePair[] {
    return [...this.stylePairs]
      .sort((a, b) => Number(b.editedByUser) - Number(a.editedByUser) || b.at - a.at)
      .slice(0, max)
  }
}
