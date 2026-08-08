import type { Lang } from '@shared/types'

/**
 * S16: liveエンジン境界(DESIGN-AUDIO-ENGINE-V4 §5.3)。
 * speak.tsはこの型だけに依存し、実体(simul=自前エンジン / realtime=OpenAI Realtime)を
 * createLiveInterpreter(index.ts)で選ぶ。
 */

export type LiveEngineKind = 'simul' | 'realtime'

export interface LiveInterpreterSession {
  /** 16kHz PCM16 mono 50msフレーム(パイプライン正規形) */
  sendAudio(frame: ArrayBuffer): void
  setTargetLang(lang: Lang): void
  /** 用語集・会議ブリーフ・圧縮文脈(simul=次リクエスト反映 / realtime=no-op S8-6v2) */
  updateContext(context: string): void
  close(): void
}

export type LiveInterpreterEvent =
  | { kind: 'audio'; pcm: Buffer } // 24kHz PCM16
  | { kind: 'inputTranscript'; delta: string } // コミット済みソース増分(単調)
  | { kind: 'outputTranscript'; delta: string } // コミット済み訳増分(単調)
  | { kind: 'error'; message: string; fatal: boolean } // fatal=縮退要求

export interface LiveInterpreterCallbacks {
  onEvent(ev: LiveInterpreterEvent): void
}

export interface LiveInterpreterOptions {
  targetLang: Lang
  context: string
  /** S8-15: 出力音声の話者(simul=TTS voice / realtimeアダプタ=session voice) */
  voice?: string
}
