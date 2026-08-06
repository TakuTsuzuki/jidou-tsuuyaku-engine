export interface SttEvent {
  /** 同一発話のpartial/finalを対応付けるID(provider内で採番) */
  utteranceId: string
  text: string
  isFinal: boolean
  /** STTが検出した言語(自動判定時)。未対応言語はListen側の言語ゲートで除外する */
  lang?: string
  speaker?: string
  startMs: number
  endMs?: number
}

export interface SttSessionOptions {
  language: 'ja' | 'en' | 'zh' | 'auto'
  sampleRate: number // PCM16 mono
  onEvent: (e: SttEvent) => void
  onError: (err: Error) => void
}

export interface SttSession {
  sendAudio(pcm16: Buffer): void
  /** 現在の発話バッファを即時確定させfinalイベントを発火する(PTT停止時などに使用) */
  flush?(): void
  close(): Promise<void>
}

/** ストリーミングSTTの共通インターフェース(実装: deepgram / assemblyai / openai-realtime) */
export interface SttProvider {
  readonly name: string
  start(opts: SttSessionOptions): Promise<SttSession>
}
