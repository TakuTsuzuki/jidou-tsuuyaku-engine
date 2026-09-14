import type { Lang } from '@shared/types'
import { PCM_SAMPLE_RATE } from '@shared/pcm'
import type { CommitPolicyConfig, CommitState } from '@shared/simul/commitPolicy'
import { advanceCommit, initialCommitState } from '@shared/simul/commitPolicy'
import type { SttProvider, SttSession } from '../stt/SttProvider'

/**
 * S16-1配線: STTセッション(Apple SpeechAnalyzer channel:'my' language=保存済み自分言語)を保有し、
 * partial/finalへadvanceCommitを適用してコミット済みソースの増分だけを上げる。
 * 発話(utterance)単位でCommitStateをリセットし、final時にonUtteranceFinalを発火する。
 */

export interface SourceTrackerCallbacks {
  /** コミット済みソースの増分(単調。INV-1) */
  onCommitDelta(delta: string): void
  /** 1発話の確定(IncrementalTranslatorのfinalize・TTS flushのトリガ) */
  onUtteranceFinal(): void
  /**
   * terminal=true はSTTセッションが二度と確立しない失敗(start()の拒否)。
   * S16-7: 非terminalな単発エラーはセッション継続で自己回復するが、terminalは
   * 上位が即fatal扱いで再作成しないとliveが「無音の生存」で固まる
   */
  onError(err: Error, terminal?: boolean): void
}

export class SourceTracker {
  private session: SttSession | null = null
  private queue: Buffer[] = []
  private closed = false
  private state: CommitState = initialCommitState()
  private currentUtteranceId: string | null = null
  private readonly startedAt: number

  constructor(
    private stt: SttProvider,
    private cfg: CommitPolicyConfig,
    private cb: SourceTrackerCallbacks,
    private language: Lang,
    private now: () => number = () => Date.now()
  ) {
    this.startedAt = this.now()
    void this.start()
  }

  private async start(): Promise<void> {
    try {
      const session = await this.stt.start({
        language: this.language,
        sampleRate: PCM_SAMPLE_RATE,
        channel: 'my',
        onEvent: (e) => this.onSttEvent(e.utteranceId, e.text, e.isFinal),
        onError: (err) => {
          if (!this.closed) this.cb.onError(err)
        }
      })
      if (this.closed) {
        void session.close()
        return
      }
      this.session = session
      for (const buf of this.queue) session.sendAudio(buf)
      this.queue = []
    } catch (err) {
      if (this.closed) return
      // 起動失敗はセッションが永遠に来ない=queueが無限に伸びるだけなので畳む
      this.closed = true
      this.queue = []
      this.cb.onError(err as Error, true)
    }
  }

  private onSttEvent(utteranceId: string, text: string, isFinal: boolean): void {
    if (this.closed) return
    if (utteranceId !== this.currentUtteranceId) {
      // 新しい発話。前発話はfinalで畳まれている前提(取りこぼしてもstateを引きずらない)
      this.currentUtteranceId = utteranceId
      this.state = initialCommitState()
    }
    const atMs = this.now() - this.startedAt
    const { state, commitDelta } = advanceCommit(this.state, { text, isFinal, atMs }, this.cfg)
    this.state = state
    if (commitDelta !== '') this.cb.onCommitDelta(commitDelta)
    if (isFinal) {
      // 発話区切りをソース列に残す(次発話との連結を防ぐ)
      this.cb.onCommitDelta('\n')
      this.currentUtteranceId = null
      this.state = initialCommitState()
      this.cb.onUtteranceFinal()
    }
  }

  sendAudio(pcm16: Buffer): void {
    if (this.closed) return
    if (this.session) this.session.sendAudio(pcm16)
    else this.queue.push(pcm16)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.queue = []
    void this.session?.close()
    this.session = null
  }
}
