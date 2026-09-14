import type { Lang } from '@shared/types'
import type { SttProvider } from '../stt/SttProvider'
import type { StreamingTtsProvider } from '../tts/StreamingTtsProvider'
import type { CommitPolicyConfig } from '@shared/simul/commitPolicy'
import { SourceTracker } from './SourceTracker'
import {
  IncrementalTranslator,
  type TranslateFn
} from './IncrementalTranslator'
import { TtsScheduler, type TtsSchedulerConfig } from './TtsScheduler'
import type {
  LiveInterpreterCallbacks,
  LiveInterpreterOptions,
  LiveInterpreterSession
} from './types'

/**
 * S16: 自前同時通訳エンジンのオーケストレータ。
 * SourceTracker(whisper+commitPolicy)→IncrementalTranslator(LLM+appendOnly)→
 * TtsScheduler(sentenceChunk+StreamingTts)を配線し、LiveInterpreterSessionを実装する。
 * LLM/TTSの連続3失敗でfatalエラーを上げる(縮退=realtime片道切替は上位speak.tsの責務)。
 */

export interface SimulSessionConfig {
  commit: CommitPolicyConfig & { minCommitChars: number }
  translate: { debounceMs: number }
  tts: TtsSchedulerConfig
  /** 連続失敗がこの回数に達したらfatal(既定3) */
  maxConsecutiveFailures?: number
}

export interface SimulSessionDeps {
  stt: SttProvider
  translate: TranslateFn
  tts: StreamingTtsProvider
  ttsVoice?: string
}

export class SimulSession implements LiveInterpreterSession {
  private tracker: SourceTracker
  private translator: IncrementalTranslator
  private scheduler: TtsScheduler
  private consecutiveFailures = 0
  private readonly maxFailures: number
  private closed = false

  constructor(
    deps: SimulSessionDeps,
    cfg: SimulSessionConfig,
    opts: LiveInterpreterOptions,
    private cb: LiveInterpreterCallbacks
  ) {
    this.maxFailures = cfg.maxConsecutiveFailures ?? 3

    this.scheduler = new TtsScheduler(
      deps.tts,
      { lang: opts.targetLang, voice: deps.ttsVoice },
      cfg.tts,
      {
        onAudio: (pcm) => {
          this.consecutiveFailures = 0
          this.emit({ kind: 'audio', pcm })
        },
        onDone: () => {},
        onError: (err) => this.fail(`TTS失敗: ${err.message}`)
      }
    )

    this.translator = new IncrementalTranslator(
      deps.translate,
      { minCommitChars: cfg.commit.minCommitChars, debounceMs: cfg.translate.debounceMs },
      {
        onCommit: (delta) => {
          this.emit({ kind: 'outputTranscript', delta })
          this.scheduler.push(delta)
        },
        onError: (err) => this.fail(`翻訳失敗: ${err.message}`),
        onFlightSuccess: () => {
          this.consecutiveFailures = 0
        }
      },
      { targetLang: opts.targetLang, context: opts.context }
    )

    this.tracker = new SourceTracker(
      deps.stt,
      {
        agreementN: cfg.commit.agreementN,
        guardTailChars: cfg.commit.guardTailChars,
        maxHoldMs: cfg.commit.maxHoldMs
      },
      {
        onCommitDelta: (delta) => {
          this.emit({ kind: 'inputTranscript', delta })
          this.translator.addSource(delta)
        },
        onUtteranceFinal: () => {
          // 発話確定: 訳を完走(INV-3)→残りをTTSへ流し切る
          void this.translator.finalize().then(() => {
            if (!this.closed) this.scheduler.finalizeUtterance()
          })
        },
        // S16-7: terminal(STT起動失敗=セッションが二度と確立しない)は即fatalで上位へ。
        // 非fatal継続にするとliveが「無音の生存」で固まる
        onError: (err, terminal) => this.fail(`STT失敗: ${err.message}`, terminal === true)
      },
      opts.sourceLang
    )
  }

  sendAudio(frame: ArrayBuffer): void {
    if (this.closed) return
    this.tracker.sendAudio(Buffer.from(frame))
  }

  setTargetLang(lang: Lang): void {
    this.translator.setTargetLang(lang)
    this.scheduler.setLang(lang)
  }

  updateContext(context: string): void {
    this.translator.setContext(context)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.tracker.close()
    this.translator.close()
    this.scheduler.close()
  }

  private emit(ev: Parameters<LiveInterpreterCallbacks['onEvent']>[0]): void {
    if (!this.closed) this.cb.onEvent(ev)
  }

  private fail(message: string, forceFatal = false): void {
    if (this.closed) return
    this.consecutiveFailures++
    const fatal = forceFatal || this.consecutiveFailures >= this.maxFailures
    this.emit({ kind: 'error', message, fatal })
  }
}
