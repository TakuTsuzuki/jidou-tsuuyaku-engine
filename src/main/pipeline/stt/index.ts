import { existsSync } from 'node:fs'
import { config } from '../../config'
import { DiarizingStt } from '../diarize/DiarizingStt'
import type { SttProvider, SttSession, SttSessionOptions } from './SttProvider'
import { AppleSpeechStt, decideSttEngine, probeAppleSupport } from './appleSpeech'
import { LocalWhisperStt } from './localWhisper'

/**
 * S27-3: セッション開始時にエンジンを決める自動選択プロバイダ。
 * 判定は純関数decideSttEngine(テスト対象)。Apple経路の失敗(ヘルパー起動不能・
 * ready timeout等)はwhisperへフォールバックし、Listenを止めない。
 */
class AutoSelectStt implements SttProvider {
  readonly name = 'auto-stt'
  private readonly apple = new AppleSpeechStt(config.appleStt)
  private readonly whisper = new LocalWhisperStt(config.localWhisper)

  async start(opts: SttSessionOptions): Promise<SttSession> {
    const engine = decideSttEngine({
      engine: config.listen.stt.engine,
      language: opts.language,
      appleSupported: await probeAppleSupport(config.appleStt, opts.language)
    })
    if (process.env.JIDO_E2E === '1') {
      console.log(`[dbg] stt engine=${engine} lang=${opts.language} channel=${opts.channel ?? 'remote'}`)
    }
    if (engine === 'appleSpeech') {
      try {
        return await this.apple.start(opts)
      } catch (err) {
        // S27-5: Apple経路失敗はwhisper縮退(フェイルオープン。Listen継続が最優先)
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] stt apple start failed -> whisper: ${(err as Error).message}`)
        }
        return this.whisper.start(opts)
      }
    }
    return this.whisper.start(opts)
  }
}

/** Listen用STTプロバイダの生成(選択はconfig.listen.stt.engine。パラメータはconfigに集約) */
export function createListenStt(opts?: { diarize?: boolean }): SttProvider {
  const provider: SttProvider =
    config.listen.stt.engine === 'localWhisper'
      ? new LocalWhisperStt(config.localWhisper)
      : new AutoSelectStt()
  if (opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)) {
    return new DiarizingStt(provider, config.diarize)
  }
  return provider
}
