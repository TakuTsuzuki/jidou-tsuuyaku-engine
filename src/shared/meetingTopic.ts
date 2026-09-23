import type { TranscriptSegment } from './types'

/**
 * S60-10: on-device judgement of "the meeting is over but capture is still running".
 * Pure prompt assembly and verdict parsing; main owns the schedule and the model.
 */
export interface MeetingTopicCheckOptions {
  /** The latest span that is judged against the rest of the meeting. */
  windowMs: number
  /** Each side needs enough words for a judgement; otherwise the check is skipped. */
  minChars: number
  /** Per-section cap, keeping the whole prompt under the on-device model's limit. */
  maxSectionChars: number
}

export interface MeetingTopicPrompt { system: string; user: string }

const line = (segment: TranscriptSegment): string => `${segment.speaker}: ${segment.text.trim()}`
const chars = (lines: readonly string[]): number => lines.reduce((sum, item) => sum + item.length, 0)

function head(lines: readonly string[], max: number): string[] {
  const out: string[] = []
  let used = 0
  for (const item of lines) {
    if (used + item.length > max) break
    out.push(item)
    used += item.length
  }
  return out
}

function tail(lines: readonly string[], max: number): string[] {
  return head([...lines].reverse(), max).reverse()
}

// 2026-09-23: probed on the real on-device model. A "has it ended? (unsure → continue)" wording
// answered CONTINUING even for obvious post-meeting small talk (0/3); this classification
// wording separated small talk, media, next agenda, digressions and all-casual 1on1s (18/18).
export const MEETING_TOPIC_SYSTEM = [
  'You classify the latest part of a recorded meeting transcript.',
  'MEETING: the latest part continues the same conversation as the earlier part (any agenda item, decision, task, or a related digression). If the earlier part was itself casual conversation, similar casual talk is MEETING.',
  'OTHER: the meeting has closed and the speech has become something else: small talk after a work meeting, lunch plans, private matters, a video or broadcast, or another unrelated conversation.',
  'Reply with exactly one word: MEETING or OTHER.'
].join('\n')

export function buildMeetingTopicPrompt(
  segments: readonly TranscriptSegment[],
  options: MeetingTopicCheckOptions
): MeetingTopicPrompt | null {
  const finals = segments.filter(segment => segment.isFinal && segment.text.trim().length > 0)
    .slice().sort((a, b) => a.startMs - b.startMs)
  if (finals.length === 0) return null
  const cutoff = finals[finals.length - 1].startMs - options.windowMs
  const earlier = finals.filter(segment => segment.startMs < cutoff).map(line)
  const latest = finals.filter(segment => segment.startMs >= cutoff).map(line)
  if (chars(earlier) < options.minChars || chars(latest) < options.minChars) return null
  const half = Math.floor(options.maxSectionChars / 2)
  const opening = head(earlier, half)
  const before = tail(earlier.slice(opening.length), options.maxSectionChars - chars(opening))
  const excerpt = before.length > 0 ? [...opening, '…', ...before] : opening
  return {
    system: MEETING_TOPIC_SYSTEM,
    user: [
      '[Earlier in the meeting]', ...excerpt, '',
      '[Latest part]', ...tail(latest, options.maxSectionChars), '',
      'Classify the latest part: MEETING or OTHER.'
    ].join('\n')
  }
}

/** Anything other than an unambiguous OTHER is treated as "keep going". */
export function parseMeetingTopicVerdict(text: string): 'ended' | 'continuing' {
  const words = text.toUpperCase().match(/\b(OTHER|MEETING)\b/g) ?? []
  return words.length > 0 && words.every(word => word === 'OTHER') ? 'ended' : 'continuing'
}
