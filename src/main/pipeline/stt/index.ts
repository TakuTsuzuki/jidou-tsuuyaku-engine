import { existsSync } from 'node:fs'
import { config } from '../../config'
import { isCloudSttActive, noteCloudSttFailure } from '../../cloudHealth'
import { getProcessingMode } from '../llm'
import { DiarizingStt } from '../diarize/DiarizingStt'
import { createAppleSpeechProvider } from '../../helperProcesses'
import type { SttProvider, SttSession, SttSessionOptions } from './SttProvider'
import { decideLocalSttEngine, probeAppleSpeechReadiness } from './appleSpeech'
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
  private readonly apple = createAppleSpeechProvider(config.appleStt)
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
      ? 'localWhisper'
      : decideSttEngine({
          engine: config.listen.stt.engine,
          mode: getProcessingMode(),
          cloudActive: isCloudSttActive(),
          language: opts.language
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
        // クラウド失敗後もローカル自動選択(Apple→whisper)でListenを継続する。
        noteCloudSttFailure(err as Error)
        this.notify?.(
          `⚠ クラウドSTTに接続できないためローカルSTT` +
          `（Apple/whisper自動選択）で続行します(${(err as Error).message})`
        )
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] stt openai start failed -> local: ${(err as Error).message}`)
        }
      }
    }
    return this.startLocal(opts)
  }

  private async startLocal(opts: SttSessionOptions): Promise<SttSession> {
    const configured = config.listen.stt.engine
    const preference = configured === 'appleSpeech' || configured === 'localWhisper'
      ? configured
      : 'auto'
    const readiness = await probeAppleSpeechReadiness(config.appleStt, opts.language)
    const localEngine = decideLocalSttEngine({
      engine: preference,
      language: opts.language,
      appleReadiness: readiness
    })
    if (localEngine === 'appleSpeech') {
      try {
        const session = await this.apple.start(opts)
        this.lastEngine = this.apple.name
        return session
      } catch (error) {
        // Explicit mode is a benchmark/diagnostic contract; silently changing engines invalidates evidence.
        if (preference === 'appleSpeech') throw error
        this.notify?.(
          `⚠ Apple SpeechAnalyzerを開始できないためwhisperで続行します(${(error as Error).message})`
        )
      }
    }
    const session = await this.whisper.start(opts)
    this.lastEngine = this.whisper.name
    return session
  }
}

/** UI/status policy: Apple and whisper are both fully on-device. */
export function isLocalSttProviderName(name: string): boolean {
  return name === 'apple-speech' || name === 'local-whisper'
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
