import type { LiveMinutes } from './types'
import { displaySpeakerLabel } from './speakerLabel'

/** 右パネルの構造化議事録をコピー用Markdownへ写す。 */
export function minutesToMarkdown(live: LiveMinutes): string {
  const lines: string[] = []
  if (live.currentIssue) lines.push('## いまの論点', live.currentIssue, '')
  if (live.overview) lines.push('## 概要', live.overview, '')
  if (live.points.length > 0) {
    lines.push(
      '## 主張',
      ...live.points.map((point) => `- ${displaySpeakerLabel(point.speaker)}: ${point.text}`),
      ''
    )
  }
  if (live.decisions.length > 0) {
    lines.push('## 決定事項', ...live.decisions.map((decision) => `- ${decision}`), '')
  }
  if ((live.actionItems ?? []).length > 0) {
    lines.push(
      '## アクションアイテム',
      ...(live.actionItems ?? []).map((action) => `- [ ] ${action}`),
      ''
    )
  }
  if (live.openQuestions.length > 0) {
    lines.push('## 未解決の問い', ...live.openQuestions.map((question) => `- ${question}`), '')
  }
  return lines.join('\n').trim()
}

/** boundedな構造化stateを、保存用の確定議事録本文へ決定的に写す。 */
export function minutesDocumentToMarkdown(live: LiveMinutes): string {
  const lines = [
    '## 概要',
    live.overview || 'なし',
    '',
    '## 主な論点',
    ...(live.points.length > 0
      ? live.points.map((point) => `- ${displaySpeakerLabel(point.speaker)}: ${point.text}`)
      : ['- なし']),
    '',
    '## 決定事項',
    ...(live.decisions.length > 0 ? live.decisions.map((decision) => `- ${decision}`) : ['- なし']),
    '',
    '## アクションアイテム',
    ...((live.actionItems ?? []).length > 0
      ? (live.actionItems ?? []).map((action) => `- [ ] ${action}`)
      : ['- なし'])
  ]
  if (live.openQuestions.length > 0) {
    lines.push('', '## 未解決・次回への持ち越し', ...live.openQuestions.map((question) => `- ${question}`))
  }
  return lines.join('\n').trim()
}
