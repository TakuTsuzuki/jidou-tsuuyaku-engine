import type { Lang } from '@shared/types'

/**
 * S16: liveエンジン境界(archive/DESIGN-AUDIO-ENGINE-V4 §5.3)。
 * simulエンジン(SimulSession)はこの型越しに使う(入口=createSimulInterpreter)。
 * realtimeエンジンはspeak/live.tsがRealtimeTranslateSessionを直接生成する
 * (rtスロット共有+24kHz直送のため。AP-24)。エンジン選択はresolveLiveEngine(index.ts)。
 */

export type LiveEngineKind = 'simul' | 'realtime'

export interface LiveInterpreterSession {
  /** 16kHz PCM16 mono 50msフレーム(パイプライン正規形) */
  sendAudio(frame: ArrayBuffer): void
  setTargetLang(lang: Lang): void
  /** 用語集・会議ブリーフ・圧縮文脈(次のLLMリクエストへ反映) */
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
  sourceLang: Lang
  targetLang: Lang
  context: string
  /** S8-15: 出力音声の話者(openai-stream TTSのvoice。未指定=config既定) */
  voice?: string
}
