import type { Lang, LiveMinutes } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import type { TranscriptSegment } from '@shared/types'
import type { Llm } from '../llm'
import { parseJsonLoose } from '../llm'
import { normalizeLiveMinutes } from '@shared/liveMinutes'
import type { ContextStore } from '../context/ContextStore'
import { config } from '../../config'
import { estimateTokens } from '../profile/tokens'
import {
  minutesDetailInstruction,
  minutesDetailMaxCompletionTokens,
  type MinutesDetail
} from '@shared/minutesDetail'
import { compareTranscriptSegments } from '@shared/transcriptTimeline'
import { speechOutcomeLabel } from '@shared/speechOutcome'
import { translationOutcomeLabels } from '@shared/translationOutcome'

const system = (lang: Lang, detail: MinutesDetail): string => `あなたは会議のリアルタイム書記です。会議冒頭から現在までの累積状態と、続きの文字起こしを統合し、${LANG_LABEL[lang]}でJSON出力してください:
{
  "currentIssue": "いま議論している論点(1行、体言止め)",
  "overview": "会議全体の主要論点と流れ",
  "points": [{ "speaker": "S1", "text": "主要な論点・主張・立場" }],
  "decisions": ["確定した決定事項のみ"],
  "actionItems": ["担当: 内容(期限)。担当・期限が不明なら内容のみ"],
  "openQuestions": ["未解決・保留の論点"]
}
- previous_stateは会議先頭から直前チャンクまでを統合済みの正しい累積議事録である
- transcript_chunkをprevious_stateへ追記統合し、直近の話題だけで全体を置き換えない
- 会議全体の主要イシューを重要度順に維持し、単なる発言の羅列にしない
- pointsは同じ論点・話者の立場を統合し、重複を増やさない
- 確定していないものをdecisions/actionItemsに入れない
- 発言ログにない事実を補わない
- 不要な言い換えを避け、既存の確定事項を新着発言だけを理由に消さない
${minutesDetailInstruction(detail)}`

interface CoveredSegment {
  fingerprint: string
  rendered: string
}

interface LiveMinutesGeneratorOptions {
  sourceChunkMaxTokens?: number
}

function formatTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  return hours > 0
    ? `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    : `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

function coverSegment(segment: TranscriptSegment, index: number, total: number): CoveredSegment {
  const terminal = [
    ...(segment.speechOutcome ? [`delivery: ${speechOutcomeLabel(segment.speechOutcome)}`] : []),
    ...translationOutcomeLabels(segment.translationOutcomes)
  ]
  return {
    fingerprint: JSON.stringify([
      segment.id,
      segment.speaker,
      segment.text,
      segment.startMs,
      segment.endMs ?? null,
      segment.speechOutcome ?? null,
      segment.translationOutcomes ?? null
    ]),
    rendered: `[${index + 1}/${total}][${formatTime(segment.startMs)}] ${segment.speaker}: ${segment.text}${terminal.length ? ` [terminal: ${terminal.join('; ')}]` : ''}`
  }
}

function chunkCoveredSegments(segments: CoveredSegment[], maxTokens: number): string[][] {
  const chunks: string[][] = []
  let current: string[] = []
  for (const segment of segments) {
    const candidate = [...current, segment.rendered]
    if (current.length > 0 && estimateTokens(candidate.join('\n')) > maxTokens) {
      chunks.push(current)
      current = [segment.rendered]
    } else {
      current = candidate
    }
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

/**
 * リアルタイム議事録(docs/ARCHITECTURE.md §7)。初回は全発言を時系列チャンクで統合し、
 * 以後は前回の累積状態へ新着suffixだけを足す。速度優先の議事録専用レーンを使う。
 */
export class LiveMinutesGenerator {
  private previous: LiveMinutes | null = null
  private coveredFingerprints: string[] = []
  private previousDetail: MinutesDetail | null = null
  private readonly sourceChunkMaxTokens: number

  constructor(
    private llm: Llm,
    private store: ContextStore,
    options: LiveMinutesGeneratorOptions = {}
  ) {
    this.sourceChunkMaxTokens =
      options.sourceChunkMaxTokens ?? config.liveMinutes.sourceChunkMaxTokens
  }

  async update(
    lang: Lang,
    detail: MinutesDetail = 'standard',
    options: { rebuild?: boolean } = {}
  ): Promise<LiveMinutes> {
    // remote/meは別STTレーンなので到着順は会議時刻順とは限らない。発言ログの表示順と同じく
    // startMsで安定整列してからcoverageを作り、「最初から最後まで」を入力順でも保証する。
    const finals = [...this.store.finalSegments()].sort(compareTranscriptSegments)
    const covered = finals.map((segment, index) => coverSegment(segment, index, finals.length))
    const prefixUnchanged =
      this.coveredFingerprints.length <= covered.length &&
      this.coveredFingerprints.every(
        (fingerprint, index) => fingerprint === covered[index]?.fingerprint
      )
    const rebuild =
      options.rebuild === true ||
      this.previous === null ||
      this.previousDetail !== detail ||
      !prefixUnchanged
    const source = rebuild ? covered : covered.slice(this.coveredFingerprints.length)

    if (source.length === 0 && this.previous) return this.previous

    let accumulated = rebuild ? null : this.previous
    const chunks = chunkCoveredSegments(source, this.sourceChunkMaxTokens)
    if (chunks.length === 0) {
      const empty: LiveMinutes = {
        detail,
        currentIssue: '',
        overview: '',
        points: [],
        decisions: [],
        actionItems: [],
        openQuestions: []
      }
      this.previous = empty
      this.coveredFingerprints = []
      this.previousDetail = detail
      return empty
    }

    for (const chunk of chunks) {
      accumulated = await this.mergeChunk(lang, detail, accumulated, chunk)
    }

    if (!accumulated) throw new Error('議事録の統合結果がありません')
    this.previous = accumulated
    this.coveredFingerprints = covered.map((segment) => segment.fingerprint)
    this.previousDetail = detail
    return accumulated
  }

  private async mergeChunk(
    lang: Lang,
    detail: MinutesDetail,
    accumulated: LiveMinutes | null,
    chunk: string[]
  ): Promise<LiveMinutes> {
    const res = await this.llm.client.chat.completions.create({
      model: this.llm.fastModel,
      // S30-10: 背景処理は必ず上限を切る(オンデバイスFMは無制限だと数十秒生成し続ける)
      max_completion_tokens: minutesDetailMaxCompletionTokens(detail),
      ...(this.llm.local ? {} : { response_format: { type: 'json_object' as const } }),
      messages: [
        { role: 'system', content: system(lang, detail) },
        {
          role: 'user',
          content: [
            accumulated && `<previous_state coverage="meeting-start-through-before-this-chunk">\n${JSON.stringify(accumulated)}\n</previous_state>`,
            `<transcript_chunk chronological="true">\n${chunk.join('\n')}\n</transcript_chunk>`
          ]
            .filter(Boolean)
            .join('\n\n')
        }
      ]
    })
    // S30-12: 型アサーションは禁止。LLMはスキーマを守らず、実測ではactionItemsに
    // {task, deadline}オブジェクトを返してrendererのReactを落とした(画面が真っ暗)。
    // 要素ごとに検査して文字列へ落とすのはnormalizeLiveMinutesの責務
    return {
      ...normalizeLiveMinutes(parseJsonLoose(res.choices[0]?.message?.content ?? '')),
      detail
    }
  }
}
