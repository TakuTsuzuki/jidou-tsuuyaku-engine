export type SpeakerLabel = 'S1' | 'S2' | 'S?'
type ConfirmedSpeaker = Exclude<SpeakerLabel, 'S?'>

export interface ClusterState {
  readonly centroids: Readonly<Partial<Record<ConfirmedSpeaker, readonly number[]>>>
  readonly lastLabel?: ConfirmedSpeaker
}

export interface ClusterConfig {
  similarThreshold: number
  margin: number
  emaAlpha: number
  /** falseならラベル判定は行うが、cluster作成とcentroid更新は行わない。 */
  highQuality: boolean
}

export interface Assignment {
  label: SpeakerLabel
  state: ClusterState
}

export function emptyClusterState(): ClusterState {
  return { centroids: {} }
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length === 0 || a.length !== b.length) return Number.NEGATIVE_INFINITY
  let dot = 0
  let a2 = 0
  let b2 = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    a2 += a[i] * a[i]
    b2 += b[i] * b[i]
  }
  if (a2 === 0 || b2 === 0) return Number.NEGATIVE_INFINITY
  return dot / Math.sqrt(a2 * b2)
}

/** R16/S10: 最大2話者、会議内の確定順を固定したオンラインクラスタリング。 */
export function assign(
  embedding: readonly number[],
  state: ClusterState,
  cfg: ClusterConfig
): Assignment {
  const normalized = l2Normalize(embedding)
  if (!normalized) return { label: 'S?', state }

  const s1 = state.centroids.S1
  const s2 = state.centroids.S2
  if (!s1) {
    if (!cfg.highQuality) return { label: 'S?', state }
    return createCluster('S1', normalized, state)
  }

  const similarity1 = cosineSimilarity(normalized, s1)
  if (!s2) {
    if (similarity1 >= cfg.similarThreshold) {
      return confirm('S1', normalized, state, cfg)
    }
    if (!cfg.highQuality) return { label: 'S?', state }
    return createCluster('S2', normalized, state)
  }

  const similarity2 = cosineSimilarity(normalized, s2)
  const label: ConfirmedSpeaker = similarity1 >= similarity2 ? 'S1' : 'S2'
  const best = Math.max(similarity1, similarity2)
  const runnerUp = Math.min(similarity1, similarity2)
  if (best < cfg.similarThreshold || best - runnerUp < cfg.margin) {
    return { label: 'S?', state }
  }
  return confirm(label, normalized, state, cfg)
}

function createCluster(
  label: ConfirmedSpeaker,
  embedding: readonly number[],
  state: ClusterState
): Assignment {
  return {
    label,
    state: {
      centroids: { ...state.centroids, [label]: embedding },
      lastLabel: label
    }
  }
}

function confirm(
  label: ConfirmedSpeaker,
  embedding: readonly number[],
  state: ClusterState,
  cfg: ClusterConfig
): Assignment {
  if (!cfg.highQuality) return { label, state }
  const previous = state.centroids[label]
  if (!previous) return createCluster(label, embedding, state)
  const alpha = Math.min(1, Math.max(0, cfg.emaAlpha))
  const blended = previous.map((value, index) => value * (1 - alpha) + embedding[index] * alpha)
  return {
    label,
    state: {
      centroids: { ...state.centroids, [label]: l2Normalize(blended) ?? previous },
      lastLabel: label
    }
  }
}

function l2Normalize(values: readonly number[]): readonly number[] | null {
  if (values.length === 0 || values.some((value) => !Number.isFinite(value))) return null
  const norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
  if (norm === 0) return null
  return values.map((value) => value / norm)
}
