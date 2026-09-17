import { LANG_LABEL } from './types'
import { displaySpeakerLabel } from './speakerLabel'
import type { Lang, TranscriptSegment } from './types'
import { compareTranscriptSegments } from './transcriptTimeline'

/** Export has two explicit parts: the minutes first, then the complete transcript. */
export function renderMinutesWithTranscript(minutes: string, segments: TranscriptSegment[]): string {
  const source = segments.filter((segment) => segment.isFinal).sort(compareTranscriptSegments)
  return [
    '## 議事録', '', minutes.replace(/^(#{2,5}) /gm, '$1# '), '',
    '## 文字起こし全文', '', renderTranscriptMarkdown(source, 'display')
  ].join('\n')
}

export interface TranscriptDocumentHeader {
  title: string
  /** 「- 日時: …」等の見出し直下メタ行(呼び出し側が言語に合わせて組む) */
  metaLines: string[]
}

/**
 * S5-2: 発言ログ単独の書き出し文書。議事録(LLM生成)を含まず、確定セグメントだけを
 * 時系列で並べる。本文の描画は自動保存と同じ renderTranscriptMarkdown を共用する。
 */
export function renderTranscriptDocument(header: TranscriptDocumentHeader, segments: TranscriptSegment[]): string {
  const source = segments.filter((segment) => segment.isFinal).sort(compareTranscriptSegments)
  return [
    `# ${header.title}`,
    '',
    ...header.metaLines.map((line) => `- ${line}`),
    ...(header.metaLines.length > 0 ? [''] : []),
    renderTranscriptMarkdown(source, 'display'),
    ''
  ].join('\n')
}

/**
 * S12: 自動保存と手動議事録エクスポートで共用する文字起こしMarkdown。
 * lifecycle終端情報(delivery等)は内部観測専用で、顧客向け書き出しへ混入させない(2026-08-30裁定)
 */
/**
 * 話者名の出し方。`internal` = 内部 ID(`me`/`S1`/`S?`)。自動保存の `transcript.md` は
 * S26-3 の逆パース対象(機械が読み戻す資産)なので内部 ID のまま書く。
 * `display` = 顧客向けの表示名(自分 / 相手 1)。**人が読む書き出し**はこちら(owner 2026-09-17)。
 */
export type SpeakerNaming = 'internal' | 'display'

export function renderTranscriptMarkdown(
  segments: TranscriptSegment[],
  naming: SpeakerNaming = 'internal'
): string {
  return segments
    .map((segment) => {
      const shown = naming === 'display' ? displaySpeakerLabel(segment.speaker) : segment.speaker
      const head = `- **[${msToClock(segment.startMs)}] ${shown}**: ${singleLine(segment.text)}`
      const translations = Object.entries(segment.translations ?? {}).map(
        ([lang, text]) => `  - ${LANG_LABEL[lang as Lang]}: ${singleLine(String(text))}`
      )
      return [head, ...translations].join('\n')
    })
    .join('\n')
}

const pad = (value: number): string => String(value).padStart(2, '0')

const msToClock = (ms: number): string => {
  const seconds = Math.floor(ms / 1000)
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`
}

const singleLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ')
