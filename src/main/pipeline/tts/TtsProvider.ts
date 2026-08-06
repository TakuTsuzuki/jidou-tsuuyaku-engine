import type { Lang } from '@shared/types'

export interface TtsOptions {
  voiceId?: string
  /** 発話言語(sayフォールバックの音声選択等に使用) */
  lang?: Lang
}

/**
 * TTSの共通インターフェース(実装: openai / say / cartesia / elevenlabs)。
 * 返り値は再生可能なWAVバイト列(rendererがBlackHole 16ch=仮想マイクへ再生する)。
 */
export interface TtsProvider {
  readonly name: string
  synthesize(text: string, opts?: TtsOptions): Promise<Buffer>
  /** barge-in: 生成の即時中断(ベストエフォート) */
  cancel(): void
}
