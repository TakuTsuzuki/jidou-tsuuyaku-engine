import type { MeetingBrief, TranscriptSegment } from '@shared/types'
import { buildContextDigest } from '@shared/contextDigest'
import { config } from '../../config'
import { estimateTokens } from '../profile/tokens'
import {
  renderMeetingState,
  type MeetingState
} from './meetingState'

/** Attributes that can change the meaning or evidence of an original utterance. */
export function transcriptSourceKey(segment: TranscriptSegment): string {
  return JSON.stringify([segment.id, segment.isFinal, segment.text, segment.speaker,
    segment.lang, segment.startMs, segment.endMs])
}

export interface SourceSnapshot {
  readonly generation: number
  readonly segments: readonly TranscriptSegment[]
}

interface ContextSection {
  title: string
  lines: string[]
}

/**
 * 採用ペア(スタイル学習データ。編集後の文を正とする)。
 *
 * R23/CORE-5: **言語ペアをハードコードしない**。旧実装は `{ja, en}` という
 * フィールド名で、zh↔ja のような非既定ペアでは名前と中身が食い違っていた
 * (蒸留プロンプトも「ja→enのペア」を要求しており、非既定ペアで壊れる)。
 * `source`=話者が話した言語、`target`=相手へ届けた言語。
 */
export interface StylePair {
  source: string
  target: string
  editedByUser: boolean
  at: number
}

/**
 * 会話コンテキストの単一の真実源(docs/ARCHITECTURE.md §6)。
 * 翻訳・通訳・議事録の各生成器はここからプロンプトを組み立てる。
 */
export class ContextStore {
  private segments: TranscriptSegment[] = []
  private generation = 0
  private rollingSummary = ''
  private stylePairs: StylePair[] = []
  private meetingState: MeetingState | null = null
  brief: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }

  addSegment(seg: TranscriptSegment): void {
    const i = this.segments.findIndex((s) => s.id === seg.id)
    if (i >= 0) {
      if (transcriptSourceKey(this.segments[i]) !== transcriptSourceKey(seg)) this.meetingState = null
      this.segments[i] = seg
    }
    else this.segments.push(seg)
  }

  /** 後着した確定情報で重複・エコーと判明したセグメントを全生成文脈から除く。 */
  removeSegment(id: string): void {
    if (!this.segments.some(segment => segment.id === id)) return
    this.segments = this.segments.filter((segment) => segment.id !== id)
    this.meetingState = null
  }

  /** 確定済みtranscript(時系列)。議事録エクスポート等で使用 */
  finalSegments(): TranscriptSegment[] {
    return this.segments.filter((s) => s.isFinal)
  }

  sourceSnapshot(): SourceSnapshot {
    return { generation: this.generation, segments: this.finalSegments() }
  }

  /** Appends do not obsolete valid work; corrections/removals of its evidence do. */
  sourceIsCurrent(snapshot: SourceSnapshot): boolean {
    if (snapshot.generation !== this.generation) return false
    const current = new Map(this.finalSegments().map(segment => [segment.id, transcriptSourceKey(segment)]))
    return snapshot.segments.every(segment => current.get(segment.id) === transcriptSourceKey(segment))
  }

  addStylePair(pair: StylePair): void {
    this.stylePairs.push(pair)
    // TODO(M4): data/style-profile.json へ永続化
  }

  setMeetingState(state: MeetingState | null): void {
    this.meetingState = state
      ? {
          ...state,
          people: state.people.map((person) => ({ ...person })),
          terms: [...state.terms]
        }
      : null
  }

  /** デバッグ観測・抽出器のprevious_state用の読み取りスナップショット。 */
  getMeetingState(): MeetingState | null {
    return this.meetingState
      ? {
          ...this.meetingState,
          people: this.meetingState.people.map((person) => ({ ...person })),
          terms: [...this.meetingState.terms]
        }
      : null
  }

  /**
   * R20: 現在のスレッドに属する文脈をすべて破棄する。
   * briefは会議レベルの設定(設定UIで入力・settings.jsonへ永続化)のためスレッド初期化では保持する
   */
  reset(): void {
    this.generation += 1
    this.segments = []
    this.rollingSummary = ''
    this.stylePairs = []
    this.meetingState = null
  }

  /**
   * S36-1(R12/R14): 翻訳/提案プロンプト用の上限付き文脈。
   * 古い確定発言は履歴から削除せず、プロンプト上でだけダイジェスト化する。
   */
  promptContext(maxTokens = config.context.promptMaxTokens): string {
    const limit = this.tokenLimit(maxTokens)
    if (limit <= 0) return ''

    const finals = this.segments.filter((segment) => segment.isFinal)
    const recentStart = Math.max(0, finals.length - config.context.verbatimRecentSegments)
    const older = finals.slice(0, recentStart)
    const recent = finals.slice(recentStart)
    const digest = buildContextDigest(
      older,
      config.context.digestMaxTokens,
      config.context.digestPerLineMaxTokens
    )
    const summaryLines = this.cappedLines(
      [this.rollingSummary, digest].filter(Boolean).flatMap((text) => text.split('\n')),
      config.context.digestMaxTokens
    )

    const sections: ContextSection[] = []
    const addIfFits = (title: string, line: string, prepend = false): void => {
      if (!line) return
      const existing = sections.find((section) => section.title === title)
      if (existing) {
        if (prepend) existing.lines.unshift(line)
        else existing.lines.push(line)
      } else {
        sections.push({ title, lines: [line] })
      }

      if (estimateTokens(this.renderSections(sections)) <= limit) return

      if (existing) {
        if (prepend) existing.lines.shift()
        else existing.lines.pop()
      } else {
        sections.pop()
      }
    }

    addIfFits('# 議題', this.brief.agenda)
    for (const entry of this.brief.glossary) {
      addIfFits('# 用語集(訳語はこれに従う)', `${entry.term} = ${entry.translation}`)
    }
    if (this.meetingState) {
      const renderedState = renderMeetingState(
        this.meetingState,
        config.context.stateMaxTokens
      )
      for (const line of renderedState.split('\n')) addIfFits('# 会議の状態', line)
    }
    for (const line of summaryLines) addIfFits('# ここまでの要約', line)

    // 直近発言は新しいものから採用し、表示は時系列に戻す。
    for (let i = recent.length - 1; i >= 0; i -= 1) {
      const segment = recent[i]
      addIfFits('# 直近の会話', `${segment.speaker}: ${segment.text}`, true)
    }

    return this.renderSections(sections)
  }

  /**
   * R12/R14: Realtime通訳へ渡す、推定トークン上限付きの文脈。
   * ブリーフ→要約→新しい確定発言の順に、収まる要素だけを採用する。
   */
  compressedContext(maxTokens: number): string {
    if (maxTokens <= 0) return ''

    const sections: ContextSection[] = []
    const addIfFits = (title: string, line: string): void => {
      if (!line) return
      const existing = sections.find((section) => section.title === title)
      if (existing) existing.lines.push(line)
      else sections.push({ title, lines: [line] })

      const candidate = this.renderSections(sections)
      if (estimateTokens(candidate) <= maxTokens) return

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

  private tokenLimit(maxTokens: number): number {
    if (maxTokens === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY
    return Number.isFinite(maxTokens) ? Math.max(0, Math.floor(maxTokens)) : 0
  }

  private cappedLines(lines: string[], maxTokens: number): string[] {
    const capped: string[] = []
    const limit = this.tokenLimit(maxTokens)
    for (const line of lines) {
      const candidate = [...capped, line].join('\n')
      if (estimateTokens(candidate) <= limit) capped.push(line)
    }
    return capped
  }

  private renderSections(sections: ContextSection[]): string {
    return sections.map((section) => `${section.title}\n${section.lines.join('\n')}`).join('\n\n')
  }

  /** Rewriterのfew-shotに注入するスタイル例(新しい・編集済み優先) */
  styleExamples(max = 8): StylePair[] {
    return [...this.stylePairs]
      .sort((a, b) => Number(b.editedByUser) - Number(a.editedByUser) || b.at - a.at)
      .slice(0, max)
  }
}
