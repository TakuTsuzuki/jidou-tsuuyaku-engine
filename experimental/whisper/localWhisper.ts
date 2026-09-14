import { existsSync } from 'node:fs'
import type { SttProvider, SttSession, SttSessionOptions } from '../../src/main/pipeline/stt/SttProvider'
import { stopAllServers } from './serverPool'
import { ensureServer as ensureWhisperServer } from './serverPool'
import { StreamingWhisperSession, type StreamingSessionConfig } from './streamingSession'

/** パラメータは config.localWhisper に集約(不変条件「ハードコード禁止」)。 */
export type LocalWhisperOptions = StreamingSessionConfig & { prepareModel?: () => boolean }

/**
 * whisper.cpp(whisper-server, Metal)によるローカル完結ストリーミングSTT。
 * ネットワーク往復ゼロ・API費用ゼロ・キー不要(docs/ARCHITECTURE.md §5a)。
 * サーバーはチャンネル別プロセスプール(S1-9)、セッション実体はStreamingWhisperSession。
 */
export class LocalWhisperStt implements SttProvider {
  readonly name = 'local-whisper'
  private opts: LocalWhisperOptions

  constructor(opts: LocalWhisperOptions) {
    this.opts = { ...opts, ports: { ...opts.ports }, vad: { ...opts.vad } }
  }

  async start(sessionOpts: SttSessionOptions): Promise<SttSession> {
    if (this.opts.prepareModel && !this.opts.prepareModel()) {
      throw new Error('Whisperモデルを準備しています。準備後に認識を再開します。')
    }
    if (!existsSync(this.opts.serverBin)) {
      throw new Error(`whisper-server not found: ${this.opts.serverBin}(README「ローカルSTT」参照)`)
    }
    if (!existsSync(this.opts.modelPath)) {
      throw new Error(`whisperモデルがありません: ${this.opts.modelPath}(npm run setup:models)`)
    }
    await ensureWhisperServer(this.opts, sessionOpts.channel ?? 'remote')
    return new StreamingWhisperSession(this.opts, sessionOpts)
  }
}

/** アプリ終了時に呼ぶ(main/index.tsのwill-quit) */
export function stopWhisperServer(): void {
  stopAllServers()
}
