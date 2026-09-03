import { existsSync } from 'node:fs'
import { config } from '../../config'
import { isCloudSttActive, noteCloudSttFailure } from '../../cloudHealth'
import { getProcessingMode } from '../llm'
import { DiarizingStt } from '../diarize/DiarizingStt'
import type { SttProvider, SttSession, SttSessionOptions } from './SttProvider'
import { LocalWhisperStt, type LocalWhisperOptions } from './localWhisper'
import { OpenAiRealtimeStt, decideSttEngine } from './openaiSpeech'

/**
 * S32-1: セッション開始時にエンジンを決める自動選択プロバイダ。
 * 判定は純関数decideSttEngine(テスト対象)。クラウド経路の失敗(WS接続不能・
 * readyタイムアウト・セッション途中の断)はwhisperへフォールバックし、Listenを止めない
 * (旧S27-5 Apple→whisper縮退と同じ性質の防御。CORE-2に直結する安全機構)。
 */
class AutoSelectStt implements SttProvider {
  private lastEngine: string | null = null
  private readonly openai = new OpenAiRealtimeStt(config.openaiStt)
  private readonly whisper: LocalWhisperStt

  constructor(
    private readonly notify?: (message: string) => void,
    private readonly cloudProvider?: SttProvider,
    private readonly forceLocal = false,
    localWhisper: LocalWhisperOptions = config.localWhisper
  ) {
    this.whisper = new LocalWhisperStt(localWhisper)
  }

  /** 直近セッションの実エンジン名(UIのsttEngine表示用。開始前は'auto-stt') */
  get name(): string {
    return this.lastEngine ?? 'auto-stt'
  }

  async start(opts: SttSessionOptions): Promise<SttSession> {
    const engine = this.forceLocal
      ? 'whisper'
      : decideSttEngine({
          engine: config.listen.stt.engine,
          mode: getProcessingMode(),
          cloudActive: isCloudSttActive()
        })
    if (process.env.JIDO_E2E === '1') {
      console.log(`[dbg] stt engine=${engine} lang=${opts.language} channel=${opts.channel ?? 'remote'}`)
    }
    if (engine === 'openai') {
      try {
        const provider = this.cloudProvider ?? this.openai
        const session = await provider.start({
          ...opts,
          // S32-2: セッション途中のWS断も失敗シグナルとして状態機械へ届ける
          // (即時再プローブ→実際にオフラインなら次セッションからwhisperへ縮退)
          onError: (err) => {
            noteCloudSttFailure(err)
            opts.onError(err)
          }
        })
        this.lastEngine = provider.name
        return session
      } catch (err) {
        // S32-1: クラウド経路失敗はwhisper縮退(フェイルオープン。Listen継続が最優先)
        noteCloudSttFailure(err as Error)
        this.notify?.(
          `⚠ クラウドSTTに接続できないためローカルwhisperで続行します(${(err as Error).message})`
        )
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] stt openai start failed -> whisper: ${(err as Error).message}`)
        }
      }
    }
    const session = await this.whisper.start(opts)
    this.lastEngine = this.whisper.name
    return session
  }
}

/**
 * Listen/Speak用STTプロバイダの生成(選択はconfig.listen.stt.engine。パラメータはconfigに集約)。
 * notifyは縮退時のユーザー通知(announceMessage経路)。
 */
export function createListenStt(opts?: {
  diarize?: boolean
  notify?: (message: string) => void
  /** Commercial relay editionだけが注入。Personal/BYOKは従来のOpenAI直結。 */
  cloudProvider?: SttProvider
  /** S11-7 local prepare/publish中は旧cloud attemptをproviderとして再選択しない。 */
  forceLocal?: boolean
  /** レーン固有のlocal fallback設定。未指定時はconfig.localWhisper。 */
  localWhisper?: LocalWhisperOptions
}): SttProvider {
  const provider: SttProvider =
    config.listen.stt.engine === 'localWhisper'
      ? new LocalWhisperStt(opts?.localWhisper ?? config.localWhisper)
      : new AutoSelectStt(
          opts?.notify,
          opts?.cloudProvider,
          opts?.forceLocal,
          opts?.localWhisper ?? config.localWhisper
        )
  if (opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)) {
    return new DiarizingStt(provider, config.diarize)
  }
  return provider
}
