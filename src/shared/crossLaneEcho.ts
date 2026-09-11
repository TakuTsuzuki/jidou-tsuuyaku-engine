import { containment, textNgrams } from './logArbiter'

export interface AudioTimelinePart {
  text: string
  startMs: number
  endMs: number
}

export interface AudioTimelineTranscript extends AudioTimelinePart {
  id: string
  /** A combined draft may include genuine speech beside speaker bleed. */
  parts?: readonly AudioTimelinePart[]
}

export interface AudioClockAnchor {
  /** STT sessionへ実際に投入したPCMの累積時刻。 */
  audioMs: number
  /** 上記PCM batch先頭の会議相対capture時刻。 */
  meetingMs: number
}

export interface CrossLaneEchoConfig {
  containmentThreshold: number
  alignmentToleranceMs: number
  maxAcousticChecks?: number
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
 * STTの圧縮された音声時計を、capture時の会議時計へ戻す。
 * me laneは逐次/live中にSTT投入を止めるため、単一originではその停止時間だけ過去へずれる。
 */
export function mapAudioClockMs(
  anchors: readonly AudioClockAnchor[],
  audioMs: number
): number | null {
  let selected: AudioClockAnchor | null = null
  for (const anchor of anchors) {
    if (anchor.audioMs > audioMs) break
    selected = anchor
  }
  return selected ? selected.meetingMs + (audioMs - selected.audioMs) : null
}

/**
 * 1つのSTT eventがcapture discontinuityを跨ぐ場合、連続した会議区間へは写像できない。
 * 長い偽区間を構成せずtimeline evidenceなしへfail-openする。
 */
export function mapAudioClockInterval(
  anchors: readonly AudioClockAnchor[],
  startAudioMs: number,
  endAudioMs: number
): { startMs: number; endMs: number } | null {
  if (endAudioMs < startAudioMs) return null
  if (anchors.some((anchor) => anchor.audioMs > startAudioMs && anchor.audioMs <= endAudioMs)) {
    return null
  }
  const startMs = mapAudioClockMs(anchors, startAudioMs)
  const endMs = mapAudioClockMs(anchors, endAudioMs)
  return startMs === null || endMs === null ? null : { startMs, endMs }
}

/**
 * 同じ会議音声区間からremote/meの両STTが作った本文だけをspeaker bleedとみなす。
 * 推論の完了時刻は使わない。2つのwhisper-serverは独立キューなので、同じ音でも
 * final到着が数十秒ずれることがあるため。
 */
export function isCrossLaneTranscriptEcho(
  candidate: AudioTimelineTranscript,
  references: readonly AudioTimelineTranscript[],
  cfg: CrossLaneEchoConfig,
  hasAcousticIdentity: (
    candidate: AudioTimelineTranscript,
    reference: AudioTimelineTranscript
  ) => boolean
): boolean {
  if (candidate.parts?.length) {
    return candidate.parts.every(part => isCrossLaneTranscriptEcho(
      { id: candidate.id, ...part }, references, cfg, hasAcousticIdentity
    ))
  }
  const candidateNgrams = textNgrams(candidate.text)
  if (candidateNgrams.size === 0) return false
  let acousticChecks = 0
  for (const reference of references) {
    if (!intervalsAlign(candidate, reference, cfg.alignmentToleranceMs)) continue
    const referenceNgrams = textNgrams(reference.text)
    // STTは同じ音をレーンごとに異なる長さでfinalizeする。
    // remoteが長い場合だけでなく、meが複数発話を連結した場合も候補に残す。
    const semanticContainment = Math.max(
      containment(candidateNgrams, referenceNgrams),
      containment(referenceNgrams, candidateNgrams)
    )
    if (semanticContainment < cfg.containmentThreshold) continue
    if (acousticChecks >= (cfg.maxAcousticChecks ?? 4)) return false
    acousticChecks++
    if (hasAcousticIdentity(candidate, reference)) return true
  }
  return false
}
