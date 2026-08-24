import { mergeText, shouldMerge } from './segmentMerge'
import type { TranscriptSegment } from './types'

export interface TranscriptAssemblerOptions {
  quietMs: number
  maxWaitMs: number
  now?: () => number
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  onDrafts: (upserts: TranscriptSegment[], removeIds: string[]) => void
  onCommit: (segments: TranscriptSegment[]) => void
}

/**
 * Cloud STT's completed event is a provider turn boundary, not necessarily a
 * product utterance boundary.  Buffer a small audio-time window, reorder late
 * completions, and expose only rebuilt tail drafts until the window commits.
 */
export class TranscriptAssembler {
  private readonly atoms = new Map<string, TranscriptSegment>()
  private draftIds = new Set<string>()
  private timer: ReturnType<typeof setTimeout> | null = null
  private firstBufferedAt = 0
  private readonly now: () => number
  private readonly setTimer: NonNullable<TranscriptAssemblerOptions['setTimer']>
  private readonly clearTimer: NonNullable<TranscriptAssemblerOptions['clearTimer']>

  constructor(private readonly opts: TranscriptAssemblerOptions) {
    this.now = opts.now ?? Date.now
    this.setTimer = opts.setTimer ?? setTimeout
    this.clearTimer = opts.clearTimer ?? clearTimeout
  }

  add(segment: TranscriptSegment): void {
    if (!segment.isFinal) throw new Error('TranscriptAssembler accepts final provider turns only')
    if (this.atoms.size === 0) this.firstBufferedAt = this.now()
    this.atoms.set(segment.id, segment)
    this.publishDrafts()
    this.schedule()
  }

  flush(): void {
    if (this.timer) this.clearTimer(this.timer)
    this.timer = null
    if (this.atoms.size === 0) return
    const groups = this.groups().map((segment) => ({ ...segment, isFinal: true }))
    this.atoms.clear()
    this.draftIds.clear()
    this.firstBufferedAt = 0
    this.opts.onCommit(groups)
  }

  discard(): void {
    if (this.timer) this.clearTimer(this.timer)
    this.timer = null
    const removeIds = [...this.draftIds]
    this.atoms.clear()
    this.draftIds.clear()
    this.firstBufferedAt = 0
    if (removeIds.length > 0) this.opts.onDrafts([], removeIds)
  }

  private schedule(): void {
    if (this.timer) this.clearTimer(this.timer)
    const elapsed = Math.max(0, this.now() - this.firstBufferedAt)
    const delay = Math.max(0, Math.min(this.opts.quietMs, this.opts.maxWaitMs - elapsed))
    this.timer = this.setTimer(() => this.flush(), delay)
  }

  private publishDrafts(): void {
    const drafts = this.groups().map((segment) => ({ ...segment, isFinal: false }))
    const nextIds = new Set(drafts.map((segment) => segment.id))
    const removeIds = [...this.draftIds].filter((id) => !nextIds.has(id))
    this.draftIds = nextIds
    this.opts.onDrafts(drafts, removeIds)
  }

  private groups(): TranscriptSegment[] {
    const ordered = [...this.atoms.values()].sort((a, b) => {
      if (a.startMs !== b.startMs) return a.startMs - b.startMs
      return a.id.localeCompare(b.id)
    })
    const groups: TranscriptSegment[] = []
    for (const atom of ordered) {
      const previous = groups.at(-1) ?? null
      if (!shouldMerge(previous, atom)) {
        groups.push({ ...atom, translations: undefined, translationStates: undefined })
        continue
      }
      groups[groups.length - 1] = {
        ...previous!,
        text: mergeText(previous!.text, atom.text, atom.lang),
        endMs: atom.endMs ?? atom.startMs,
        translations: undefined,
        translationStates: undefined
      }
    }
    return groups
  }
}
