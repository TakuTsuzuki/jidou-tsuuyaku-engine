import type { Lang } from '@shared/types'

/**
 * S16-4: ストリーミングTTSの共通インターフェース。
 * 既存TtsProvider(1テキスト→1WAV)と異なり、テキストを逐次append()しながら
 * 24kHz PCM16のチャンクをonAudioで受け取る(SimulEngineのTtsSchedulerが使う)。
 * 実装: cartesia(contexts=continuation合成) / openaiStream(文単位の疑似ストリーミング縮退)。
 */

export interface StreamingTtsOptions {
  lang: Lang
  /** 実装依存のvoice指定(OpenAI=voice名 / Cartesia=voiceId)。省略時はconfigの既定 */
  voice?: string
  /** 出力PCMのサンプルレート(パイプライン正規形は24kHz固定) */
  sampleRate: 24000
}

export interface TtsStreamCallbacks {
  /** 24kHz PCM16 monoのチャンク */
  onAudio(pcm: Buffer): void
  /** flush()後、残りの合成が終わった */
  onDone(): void
  /** 合成失敗(縮退判断は上位=SimulSessionが行う) */
  onError(err: Error): void
}

/** 1発話ぶんの合成ストリーム。append→…→flushで閉じる。cancel=barge-in破棄 */
export interface TtsStream {
  append(text: string): void
  flush(): void
  cancel(): void
}

export interface StreamingTtsProvider {
  readonly name: string
  openStream(opts: StreamingTtsOptions, cb: TtsStreamCallbacks): TtsStream
}
