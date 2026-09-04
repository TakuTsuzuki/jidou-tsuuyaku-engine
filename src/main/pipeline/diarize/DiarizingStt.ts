import type { SttEvent, SttProvider, SttSession, SttSessionOptions } from '../stt/SttProvider'
import { assign, emptyClusterState, type ClusterState, type SpeakerLabel } from './cluster'
import { createEmbedClient } from '../../helperProcesses'
import type { EmbedClient } from './embedClient'
import { PcmRingBuffer } from './ringBuffer'

/** 閾値は config.diarize に集約(不変条件「ハードコード禁止」)。 */
export interface DiarizingSttOptions {
  modelPath: string
  helper: string
  ringSec: number
  marginMs: number
  minVoicedMs: number
  similarThreshold: number
  margin: number
  emaAlpha: number
  embedTimeoutMs: number
  /** centroid更新可否の音質判定(int16スケールRMS/clipping率) */
  voicedFrameRms: number
  minWindowRms: number
  maxClippingRatio: number
}

/** R16/S10: 既存STTのfinalだけへローカル話者ラベルを付けるprovider wrapper。 */
export class DiarizingStt implements SttProvider {
  constructor(
    private readonly inner: SttProvider,
    private readonly config: DiarizingSttOptions
  ) {}

  /** S32-1: 内側の自動選択(AutoSelectStt)が開始後に実エンジン名を持つため、常に委譲する */
  get name(): string {
    return this.inner.name
  }

  async start(opts: SttSessionOptions): Promise<SttSession> {
    const ring = new PcmRingBuffer(opts.sampleRate, this.config.ringSec)
    let client: EmbedClient | null = null
    let lowLatencyFinals = false
    let cluster: ClusterState = emptyClusterState()
    let finalQueue = Promise.resolve()
    let closing = false

    const innerSession = await this.inner.start({
      ...opts,
      onEvent: (event) => {
        if (!event.isFinal) {
          // partialの段階では埋め込みが未確定。S1を仮装するとUIで確定後に
          // 話者が変わったように見えるため、内部値S?として「相手」表示へ落とす。
          opts.onEvent({ ...event, speaker: 'S?' })
          return
        }
        // SpeechAnalyzer already owns a tight endpoint. Waiting up to 800ms for a
        // separate speaker embedding would erase most of its final-latency advantage.
        if (lowLatencyFinals || !client) {
          opts.onEvent({ ...event, speaker: 'S?' })
          return
        }
        const currentClient = client
        finalQueue = finalQueue
          .then(async () => {
            try {
              const result = await this.assignSpeaker(
                event, ring, currentClient, cluster, opts.sampleRate
              )
              cluster = result.state
              opts.onEvent({ ...event, speaker: result.label })
            } catch {
              // helper/品質判定の想定外例外でもfinalを落とさず、後続queueを解放する。
              opts.onEvent({ ...event, speaker: 'S?' })
            }
          })
          .catch(() => {}) // consumerのonEvent例外で後続finalのqueueを固着させない
      }
    })

    lowLatencyFinals = innerSession.capabilities?.lowLatencyFinals === true
    if (!lowLatencyFinals) {
      // S33-2: diarize区間の話者埋め込みヘルパーは単一マネージャから取得。
      client = createEmbedClient('diarize', {
        helper: this.config.helper,
        modelPath: this.config.modelPath,
        timeoutMs: this.config.embedTimeoutMs
      })
      // モデルロードはSTT起動を失敗させない。失時はS?へ縮退。
      void client.start()
    }

    return {
      capabilities: innerSession.capabilities,
      providesTranslations: innerSession.providesTranslations,
      sendAudio: (pcm16) => {
        if (closing) return
        if (client) ring.push(pcm16)
        innerSession.sendAudio(pcm16)
      },
      flush: () => innerSession.flush?.(),
      close: async () => {
        if (closing) return
        closing = true
        try {
          await innerSession.close()
          await finalQueue
        } finally {
          await client?.close()
          cluster = emptyClusterState()
        }
      }
    }
  }

  private async assignSpeaker(
    event: SttEvent,
    ring: PcmRingBuffer,
    client: EmbedClient,
    state: ClusterState,
    sampleRate: number
  ): Promise<{ label: SpeakerLabel; state: ClusterState }> {
    const pcm = ring.slice(event.startMs, event.endMs ?? event.startMs, this.config.marginMs)
    const quality = trimAndMeasure(pcm, sampleRate, this.config)
    if (!quality.highQuality) {
      return { label: state.lastLabel ?? 'S?', state }
    }

    const embedding = await client.embed(quality.pcm)
    if (!embedding) return { label: 'S?', state }
    return assign(embedding, state, {
      similarThreshold: this.config.similarThreshold,
      margin: this.config.margin,
      emaAlpha: this.config.emaAlpha,
      highQuality: true
    })
  }
}

interface QualityResult {
  pcm: Buffer
  highQuality: boolean
}

const FRAME_MS = 20

/** 無音の前後だけをtrimし、有声長・RMS・clipping率でcentroid更新可否を決める。 */
function trimAndMeasure(
  pcm: Buffer,
  sampleRate: number,
  thresholds: Pick<DiarizingSttOptions, 'minVoicedMs' | 'voicedFrameRms' | 'minWindowRms' | 'maxClippingRatio'>
): QualityResult {
  const sampleCount = Math.floor(pcm.byteLength / 2)
  const frameSamples = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000))
  let firstVoiced = -1
  let lastVoicedEnd = -1
  let voicedSamples = 0

  for (let start = 0; start < sampleCount; start += frameSamples) {
    const end = Math.min(sampleCount, start + frameSamples)
    let sum = 0
    for (let i = start; i < end; i++) {
      const value = pcm.readInt16LE(i * 2)
      sum += value * value
    }
    const rms = Math.sqrt(sum / (end - start))
    if (rms < thresholds.voicedFrameRms) continue
    if (firstVoiced < 0) firstVoiced = start
    lastVoicedEnd = end
    voicedSamples += end - start
  }

  if (firstVoiced < 0 || lastVoicedEnd <= firstVoiced) {
    return { pcm: Buffer.alloc(0), highQuality: false }
  }

  const trimmed = Buffer.from(pcm.subarray(firstVoiced * 2, lastVoicedEnd * 2))
  let sum = 0
  let clipped = 0
  for (let i = 0; i < trimmed.byteLength / 2; i++) {
    const value = trimmed.readInt16LE(i * 2)
    sum += value * value
    if (Math.abs(value) >= 32_760) clipped++
  }
  const trimmedSamples = trimmed.byteLength / 2
  const rms = Math.sqrt(sum / trimmedSamples)
  const voicedMs = (voicedSamples / sampleRate) * 1000
  return {
    pcm: trimmed,
    highQuality:
      voicedMs >= thresholds.minVoicedMs &&
      rms >= thresholds.minWindowRms &&
      clipped / trimmedSamples <= thresholds.maxClippingRatio
  }
}
