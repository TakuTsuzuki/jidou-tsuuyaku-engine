/**
 * experimental/cloud-stt: クラウドSTTの発話安定化(TranscriptAssembler)。**製品の実行経路外**。
 * 現行の文字起こしは Local/Boost とも Apple SpeechAnalyzer だけ(SPECS S62-1 / REQUIREMENTS R25-2)。
 * Apple が扱えない言語を将来加えるときの候補として残す。`src/` から import しない(2026-09-24 監査で移設)。
 */
import { mergeText, shouldMerge } from '../../src/shared/segmentMerge'
import type { TranscriptSegment } from '../../src/shared/types'

export interface TranscriptAssemblerOptions {
  quietMs: number
  maxWaitMs: number
  now?: () => number
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void
  onDrafts: (upserts: TranscriptSegment[], removeIds: string[]) => void
  onCommit: (segments: TranscriptSegment[], sourceIds: string[][]) => void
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
    const groups = this.groups()
    this.atoms.clear()
    this.draftIds.clear()
    this.firstBufferedAt = 0
    this.opts.onCommit(groups.map(({ segment }) => ({ ...segment, isFinal: true })),
      groups.map(({ sourceIds }) => sourceIds))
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
    const drafts = this.groups().map(({ segment }) => ({ ...segment, isFinal: false }))
    const nextIds = new Set(drafts.map((segment) => segment.id))
    const removeIds = [...this.draftIds].filter((id) => !nextIds.has(id))
    this.draftIds = nextIds
    this.opts.onDrafts(drafts, removeIds)
  }

  private groups(): { segment: TranscriptSegment; sourceIds: string[] }[] {
    const ordered = [...this.atoms.values()].sort((a, b) => {
      if (a.startMs !== b.startMs) return a.startMs - b.startMs
      return a.id.localeCompare(b.id)
    })
    const groups: { segment: TranscriptSegment; sourceIds: string[] }[] = []
    for (const atom of ordered) {
      const previousGroup = groups.at(-1)
      const previous = previousGroup?.segment ?? null
      if (!shouldMerge(previous, atom)) {
        groups.push({ segment: { ...atom, translations: undefined, translationStates: undefined }, sourceIds: [atom.id] })
        continue
      }
      previousGroup!.sourceIds.push(atom.id)
      previousGroup!.segment = {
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
