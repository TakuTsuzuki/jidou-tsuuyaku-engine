/**
 * S1-10: セッション内推論スケジューラ。
 *
 * 旧実装(LocalWhisperSession)は推論ビジー中のfinalを「pendingFinalフラグ+共有バッファ」で
 * 表現していたため、ビジー中に次の発話が始まると同じバッファへ連結され、
 * (a) 2発話が1つのfinalに潰れる (b) startMsが後の発話で上書きされ話者ラベル窓が壊れる
 * という実地バグがあった。本スケジューラはジョブを不変スナップショットとして受け取り:
 *
 * - final: FIFOで絶対に破棄しない(実行順=投入順、各ジョブが自分の時刻範囲を保持)
 * - partial: 保留は常に最新1件へ畳み込む(過負荷時は自然に間引かれる)
 * - 優先度: final > partial。finalが来たら保留partialは意味を失うので破棄
 * - 直列実行(whisper-serverはプロセス内で直列のため並列化しても待ち行列が移るだけ)
 */
export interface InferenceJob {
  utteranceId: string
  /** 16kHz mono PCM16 の不変スナップショット。owned framesからdispatch時に遅延連結してよい。 */
  readonly pcm: Int16Array
  voicedSamples: number
  startMs: number
  endMs?: number
  isFinal: boolean
}

export class InferenceScheduler {
  private finals: InferenceJob[] = []
  private pendingPartial: InferenceJob | null = null
  private running = false
  private dispatch: ReturnType<typeof setImmediate> | null = null
  private closed = false
  private drainWaiters: Array<() => void> = []

  constructor(
    private readonly run: (job: InferenceJob) => Promise<void>,
    private readonly onError: (err: Error, job: InferenceJob) => void
  ) {}

  /** finalは絶対に破棄しない。 */
  submitFinal(job: InferenceJob): void {
    if (this.closed) return
    this.finals.push(job)
    this.pendingPartial = null // finalが確定した発話のpartialは意味を失う
    this.scheduleDispatch()
  }

  /** 保留partialは最新1件のみ保持する。 */
  offerPartial(job: InferenceJob): void {
    if (this.closed) return
    this.pendingPartial = job
    this.scheduleDispatch()
  }

  /**
   * P20: これまで受理した推論をすべて終える。Listen の close barrier は、
   * flush が final を投入した直後にこの Promise を待つことで確定結果の欠落を防ぐ。
   */
  drain(): Promise<void> {
    if (!this.running && this.finals.length === 0 && this.pendingPartial === null) {
      return Promise.resolve()
    }
    return new Promise<void>((resolve) => this.drainWaiters.push(resolve))
  }

  close(): void {
    this.closed = true
    if (this.dispatch !== null) clearImmediate(this.dispatch)
    this.dispatch = null
    this.finals = []
    this.pendingPartial = null
    this.resolveDrainWaiters()
  }

  /** 復帰通知用: 未実行finalの数 */
  get pendingFinals(): number {
    return this.finals.length
  }

  /** 入力callbackを戻してからWAV/requestを準備し、同batchのfinalを先に選ぶ。 */
  private scheduleDispatch(): void {
    if (this.running || this.dispatch !== null) return
    this.dispatch = setImmediate(() => {
      this.dispatch = null
      void this.pump()
    })
  }

  private async pump(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      while (!this.closed) {
        const job = this.finals.shift() ?? this.takePartial()
        if (!job) break
        try {
          await this.run(job)
        } catch (err) {
          this.onError(err as Error, job)
        }
      }
    } finally {
      this.running = false
      if (this.finals.length === 0 && this.pendingPartial === null) this.resolveDrainWaiters()
    }
  }

  private resolveDrainWaiters(): void {
    for (const resolve of this.drainWaiters.splice(0)) resolve()
  }

  private takePartial(): InferenceJob | null {
    const job = this.pendingPartial
    this.pendingPartial = null
    return job
  }
}
