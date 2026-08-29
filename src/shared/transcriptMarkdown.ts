import { LANG_LABEL } from './types'
import type { Lang, TranscriptSegment } from './types'
import { speechOutcomeLabel } from './speechOutcome'

/** S12: 自動保存と手動議事録エクスポートで共用する文字起こしMarkdown。 */
export function renderTranscriptMarkdown(segments: TranscriptSegment[]): string {
  return segments
    .map((segment) => {
      const head = `- **[${msToClock(segment.startMs)}] ${segment.speaker}**: ${singleLine(segment.text)}`
      const translations = Object.entries(segment.translations ?? {}).map(
        ([lang, text]) => `  - ${LANG_LABEL[lang as Lang]}: ${singleLine(String(text))}`
      )
      const outcome = segment.speechOutcome ? `  - delivery: ${speechOutcomeLabel(segment.speechOutcome)}` : null
      return [head, ...translations, ...(outcome ? [outcome] : [])].join('\n')
    })
    .join('\n')
}

const pad = (value: number): string => String(value).padStart(2, '0')

const msToClock = (ms: number): string => {
  const seconds = Math.floor(ms / 1000)
  return `${pad(Math.floor(seconds / 60))}:${pad(seconds % 60)}`
}

const singleLine = (text: string): string => text.replace(/\s*\n\s*/g, ' ')
