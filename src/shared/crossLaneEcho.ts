import { containment, textNgrams } from './logArbiter'

export interface AudioTimelineTranscript {
  id: string
  text: string
  startMs: number
  endMs: number
}

export interface CrossLaneEchoConfig {
  containmentThreshold: number
  alignmentToleranceMs: number
}

function intervalsAlign(
  candidate: AudioTimelineTranscript,
  reference: AudioTimelineTranscript,
  toleranceMs: number
): boolean {
  return (
    candidate.startMs <= reference.endMs + toleranceMs &&
    reference.startMs <= candidate.endMs + toleranceMs
  )
}

/**
 * 同じ会議音声区間からremote/meの両STTが作った本文だけをspeaker bleedとみなす。
 * 推論の完了時刻は使わない。2つのwhisper-serverは独立キューなので、同じ音でも
 * final到着が数十秒ずれることがあるため。
 */
export function isCrossLaneTranscriptEcho(
  candidate: AudioTimelineTranscript,
  references: readonly AudioTimelineTranscript[],
  cfg: CrossLaneEchoConfig
): boolean {
  const candidateNgrams = textNgrams(candidate.text)
  if (candidateNgrams.size === 0) return false
  return references.some(
    (reference) =>
      intervalsAlign(candidate, reference, cfg.alignmentToleranceMs) &&
      containment(candidateNgrams, textNgrams(reference.text)) >= cfg.containmentThreshold
  )
}
