import { performance } from 'node:perf_hooks'

export const CAPTURE_FRAME_MS = 50

export interface AudioFrameTiming {
  streamGeneration: number
  sequence: number
  /** Same-process monotonic audio timeline; immune to wall-clock changes. */
  audioTimeMs: number
  /** First complete frame after a helper launch or relaunch. */
  discontinuity: boolean
}

/** Assign frame time from sample cadence instead of pipe callback arrival time. */
export class AudioFrameTimeline {
  private nextSequence = 0
  private nextAudioTimeMs: number | null = null
  private readonly streamGeneration: number

  constructor(nextStreamGeneration: () => number) {
    this.streamGeneration = nextStreamGeneration()
  }

  stampBurst(count: number, arrivedAtMs = performance.now()): AudioFrameTiming[] {
    if (!Number.isInteger(count) || count < 0) throw new Error('invalid frame burst count')
    if (count === 0) return []
    // A delayed pipe read is not evidence of missing samples: the next read may
    // contain the rest of the backlog. Reanchoring here permanently shifts just
    // one lane when 48k mic and 16k tap bytes are split into different read sizes.
    // Only a capture restart (a new timeline) establishes a new generation.
    if (this.nextAudioTimeMs === null) {
      // Anchor the burst tail; each earlier frame is exactly one sample-duration earlier.
      this.nextAudioTimeMs = arrivedAtMs - ((count - 1) * CAPTURE_FRAME_MS)
    }
    const result: AudioFrameTiming[] = []
    for (let index = 0; index < count; index += 1) {
      const sequence = this.nextSequence++
      result.push({
        streamGeneration: this.streamGeneration,
        sequence,
        audioTimeMs: this.nextAudioTimeMs,
        discontinuity: sequence === 0
      })
      this.nextAudioTimeMs += CAPTURE_FRAME_MS
    }
    return result
  }
}
