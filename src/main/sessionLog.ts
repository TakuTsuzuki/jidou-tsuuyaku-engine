/**
 * S35: 会議フォルダ(userData/sessions/<stamp>/)への永続化の実行系。
 *
 * - `initMeetingFolder`: フォルダ作成+meeting.json(1回書き)
 * - `MeetingLogWriter`: segments.jsonl への追記専用ライター
 *
 * 書き込みは**非同期直列キュー+群flush約1秒**(S35-5)。ホットパス(キャプチャ〜STT投入)
 * からはメモリ追加のみで、fsへは触れない(R21/D6。録音器v4と同じ作法)。
 * 書き込み失敗はパイプラインを止めず、失敗chunkは次のflushで再試行される(S52-14)。
 *
 * 時刻は**会議相対ms(performance.now基準=単調)**で書く(S35-3)。壁時計は
 * meeting.json の t0WallMs だけに閉じ、NTPジャンプで音声オフセット参照がズレる事故を防ぐ。
 */
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  MEETING_LOG_VERSION,
  encodeEventLine,
  type AudioChannel,
  type AudioEvent,
  type MeetingMeta,
  type SegmentEvent
} from '@shared/meetingLog'
import type { EpochPair } from '@shared/languageProfile'
import type { TranscriptSegment } from '@shared/types'
import { config } from './config'
import { stampToDate } from '@shared/history'
import { meetingStamp } from '@shared/stamp'

export interface MeetingFolder {
  dir: string
  segmentsPath: string
  /** S35-4: audio.jsonl(音声チャンクのメタイベント) */
  audioLogPath: string
  /** S35-8: 録音WAVの置き場(<dir>/audio/) */
  audioDir: string
  meta: MeetingMeta
}

/** LF-14: Start前にAudioJournalの保存先へ実書込+fsyncできることを1回probeする。 */
export function probeAudioJournalWrite(dir: string): void {
  const path = join(dir, '.audio-journal-probe')
  let fd: number | null = null
  try {
    fd = openSync(path, 'wx', 0o600)
    writeSync(fd, Buffer.from('ok\n', 'utf8'))
    fsyncSync(fd)
  } finally {
    if (fd !== null) closeSync(fd)
    try {
      unlinkSync(path)
    } catch {
      // open失敗時はprobe fileが存在しない。元のI/O errorを優先する。
    }
  }
}

/** 会議フォルダを作り meeting.json を書く(Listen開始時に1回)。失敗は呼び出し側で握る */
export function initMeetingFolder(
  sessionsDir: string,
  init: {
    stamp: string
    t0WallMs: number
    myLang: string
    meetingLang: string
    /** S11-8 durable barrier. 初回cloud POST/開始成功より前にmeeting.jsonへ入れる。 */
    initialSelection?: EpochPair
  }
): MeetingFolder {
  mkdirSync(sessionsDir, { recursive: true })
  let stamp = init.stamp
  let dir: string
  const userData = dirname(sessionsDir)
  const recordingsDir = join(userData, 'recordings')
  const legacyRecordings = existsSync(recordingsDir) ? readdirSync(recordingsDir) : []
  for (;;) {
    dir = join(sessionsDir, stamp)
    const legacyExists = ['transcripts', 'minutes'].some(name =>
      existsSync(join(userData, name, `${stamp}.md`))) || legacyRecordings.some(name => name.startsWith(stamp))
    if (!legacyExists) {
      try {
        mkdirSync(dir) // Exclusive admission: never overwrite another meeting's metadata.
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const previous = stampToDate(stamp)
    if (!previous) throw new Error('meeting_stamp_collision')
    previous.setSeconds(previous.getSeconds() + 1)
    stamp = meetingStamp(previous)
  }
  const meta: MeetingMeta = {
    formatVersion: 1,
    meetingId: randomUUID(),
    stamp,
    t0WallMs: init.t0WallMs,
    myLang: init.myLang,
    meetingLang: init.meetingLang,
    ...(init.initialSelection
      ? {
          initialCapabilitySelectionV2: {
            eventVersion: 2 as const,
            initialSelection: init.initialSelection
          }
        }
      : {})
  }
  // フォルダ内で唯一の「全書き換え型」ファイルなのでtmp+renameで原子的に置く
  // (書きかけの電源断で「segments.jsonlは健在なのに会議が開けない」非対称破損を防ぐ)
  const metaPath = join(dir, 'meeting.json')
  writeFileSync(`${metaPath}.tmp`, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  renameSync(`${metaPath}.tmp`, metaPath)
  const audioDir = join(dir, 'audio')
  mkdirSync(audioDir, { recursive: true })
  return {
    dir,
    segmentsPath: join(dir, 'segments.jsonl'),
    audioLogPath: join(dir, 'audio.jsonl'),
    audioDir,
    meta
  }
}

/** S52-14: 追記失敗の通知・保持上限オプション(MeetingLogWriter / AudioLogWriter 共通) */
export interface JsonlWriteOptions {
  /**
   * 書き込み失敗episodeの初回に1回だけ呼ばれる(UI通知用)。
   * 回復して書けたらepisode終了とし、再度失敗したらもう1回だけ呼ぶ
   */
  onWriteError?: (error: unknown) => void
  /** 再試行保持バッファの上限bytes。超過は古い行から捨てる(既定=config.sessionLog) */
  maxRetryBufferBytes?: number
}

/**
 * S35-5: 非同期直列キュー+群flush(既定約1秒)の追記口。
 * MeetingLogWriter / AudioLogWriter で共用。書き込み失敗はパイプラインを止めない
 * (永続化は補助機能)。S52-14: 失敗chunkはバッファ先頭へ戻して次flushで再試行し、
 * 恒久失敗でもメモリが有界になるよう保持上限(超過=古い行から破棄)を持つ。
 */
class JsonlAppendQueue {
  private chain: Promise<void> = Promise.resolve()
  private buf: string[] = []
  private bufBytes = 0
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false
  /** S52-14: 失敗episode中か(初回失敗でだけonWriteErrorを呼ぶ) */
  private failing = false
  /** S52-14: 上限超過で破棄が起きたか(警告を1回に抑える) */
  private droppedLines = false
  /** L-A5: 保持上限で捨てた行の累計(未保存として数える) */
  private droppedCount = 0
  private readonly maxRetryBufferBytes: number

  constructor(
    private readonly filePath: string,
    private readonly flushMs: number,
    private readonly options: JsonlWriteOptions = {}
  ) {
    this.maxRetryBufferBytes = options.maxRetryBufferBytes ?? config.sessionLog.maxRetryBufferBytes
  }

  push(line: string): void {
    if (this.closed) return
    this.buf.push(line)
    this.bufBytes += Buffer.byteLength(line, 'utf8')
    this.trimToLimit()
    if (this.flushTimer) return
    this.armFlushTimer()
  }

  private armFlushTimer(): void {
    this.flushTimer = setTimeout(() => this.flush(), this.flushMs)
    ;(this.flushTimer as unknown as { unref?: () => void }).unref?.()
  }

  /** S52-14: 保持上限超過は古い行から捨てる(最新1行は常に残す=次回retry対象を空にしない) */
  private trimToLimit(): void {
    while (this.bufBytes > this.maxRetryBufferBytes && this.buf.length > 1) {
      const dropped = this.buf.shift() as string
      this.bufBytes -= Buffer.byteLength(dropped, 'utf8')
      this.droppedCount += 1
      if (!this.droppedLines) {
        this.droppedLines = true
        console.warn(`[sessionLog] 再試行バッファ上限超過。古いイベントを破棄 ${this.filePath}`)
      }
    }
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (this.buf.length === 0) return
    // 取り出しは実行時に行う(chain直列化で、失敗の書き戻し後も追記順序が保たれる)
    this.chain = this.chain.then(() => this.writeBuffered())
  }

  /** 例外を漏らさない(chainを常に解決状態に保つ) */
  private async writeBuffered(): Promise<void> {
    if (this.buf.length === 0) return
    const lines = this.buf
    const bytes = this.bufBytes
    this.buf = []
    this.bufBytes = 0
    try {
      await appendFile(this.filePath, lines.join(''), 'utf8')
      this.failing = false
    } catch (err) {
      // S52-14: 失敗chunkはバッファ先頭へ戻す(prepend=追記専用ログの順序維持)
      this.buf = lines.concat(this.buf)
      this.bufBytes += bytes
      this.trimToLimit()
      if (!this.failing) {
        this.failing = true
        try {
          this.options.onWriteError?.(err)
        } catch {
          // 通知側の失敗で書き込み系を壊さない
        }
      }
      console.warn(`[sessionLog] 追記失敗 ${this.filePath}: ${(err as Error).message}`)
      // 新イベントが来なくても次flush周期で再試行が回るよう再武装する
      if (!this.closed && !this.flushTimer) this.armFlushTimer()
    }
  }

  /** S72-2: run停止時。残りを書き切るが、ノートは開いたまま次のrunの追記を受け付ける */
  async flushAll(): Promise<void> {
    this.flush()
    await this.chain
    if (this.buf.length > 0) {
      // 失敗で書き戻された分をもう1回だけ試す(駄目でも次flush周期の再試行に残す)
      this.chain = this.chain.then(() => this.writeBuffered())
      await this.chain
    }
  }

  /** 残りを書き切ってから解決する(終了シーケンスから待てる) */
  async close(): Promise<void> {
    this.closed = true
    await this.flushAll()
  }

  /**
   * L-A5: 書けずに残っている行と、保持上限で捨てた行の合計。flushAll/close は会議を止めないため
   * 失敗でも解決するので、停止処理はこの値で「保存が完了したか」を判定する。
   */
  unwrittenLines(): number {
    return this.buf.length + this.droppedCount
  }
}

export class MeetingLogWriter {
  private readonly queue: JsonlAppendQueue
  private seq = 0
  /**
   * 永続化済みidの控え。removeは**書いたことのあるidだけ**イベント化する
   * (partial表示のみで消えたidのremoveを書くと、ログが表示専用状態で汚れる)
   */
  private persisted = new Set<string>()
  private readonly t0Perf: number

  constructor(
    filePath: string,
    flushMs = 1_000,
    nowPerf: () => number = () => performance.now(),
    options: JsonlWriteOptions = {}
  ) {
    this.queue = new JsonlAppendQueue(filePath, flushMs, options)
    this.nowPerf = nowPerf
    this.t0Perf = nowPerf()
  }

  private nowPerf: () => number

  /** 会議相対ms(単調クロック由来=S35-3) */
  private at(): number {
    return Math.max(0, Math.round(this.nowPerf() - this.t0Perf))
  }

  logUpsert(segment: TranscriptSegment): void {
    this.persisted.add(segment.id)
    this.push({ v: MEETING_LOG_VERSION, seq: ++this.seq, at: this.at(), kind: 'upsert', segment })
  }

  logRemove(id: string): void {
    if (!this.persisted.has(id)) return
    this.persisted.delete(id)
    this.push({ v: MEETING_LOG_VERSION, seq: ++this.seq, at: this.at(), kind: 'remove', id })
  }

  /** 保護アノテーション(audioProtected)・タイトル等の会議メタ */
  logMeta(meta: Record<string, unknown>): void {
    this.push({ v: MEETING_LOG_VERSION, seq: ++this.seq, at: this.at(), kind: 'meta', meta })
  }

  private push(ev: SegmentEvent): void {
    this.queue.push(encodeEventLine(ev))
  }

  /** S72-2: run停止時に書き切る(ノートは閉じない) */
  flush(): Promise<void> {
    return this.queue.flushAll()
  }

  /** 停止時: 残りを書き切ってから解決する(S12-4の終了シーケンスから待てる) */
  close(): Promise<void> {
    return this.queue.close()
  }

  /** L-A5: 書けずに残った行数(停止結果の「未完了」判定に使う) */
  unwrittenLines(): number {
    return this.queue.unwrittenLines()
  }
}

/**
 * S35-4: audio.jsonl(音声チャンクのメタイベント)のライター。
 * chunk-open→chunk-close の対で書き、open行のみ=クラッシュ中断が検知可能。
 * startMs/durationMsは会議相対ms(S35-3。呼び出し側がt0WallMs起点で換算して渡す)
 */
export class AudioLogWriter {
  private readonly queue: JsonlAppendQueue
  private seq = 0
  private readonly t0Perf: number
  private nowPerf: () => number

  constructor(
    filePath: string,
    flushMs = 1_000,
    nowPerf: () => number = () => performance.now(),
    options: JsonlWriteOptions = {}
  ) {
    this.queue = new JsonlAppendQueue(filePath, flushMs, options)
    this.nowPerf = nowPerf
    this.t0Perf = nowPerf()
  }

  private at(): number {
    return Math.max(0, Math.round(this.nowPerf() - this.t0Perf))
  }

  logChunkOpen(chunk: {
    path: string
    channel: AudioChannel
    startMs: number
    sampleRate: number
  }): void {
    this.push({
      v: MEETING_LOG_VERSION,
      seq: ++this.seq,
      at: this.at(),
      kind: 'chunk-open',
      chunk: { ...chunk, startMs: Math.max(0, Math.round(chunk.startMs)) }
    })
  }

  logChunkClose(path: string, durationMs: number): void {
    this.push({
      v: MEETING_LOG_VERSION,
      seq: ++this.seq,
      at: this.at(),
      kind: 'chunk-close',
      path,
      durationMs: Math.max(0, Math.round(durationMs))
    })
  }

  /** S35-9: 音声実体のみ削除の印(スキーマ変更なしの追記表現) */
  logPurged(path: string): void {
    this.push({ v: MEETING_LOG_VERSION, seq: ++this.seq, at: this.at(), kind: 'purged', path })
  }

  private push(ev: AudioEvent): void {
    this.queue.push(encodeEventLine(ev))
  }

  /** S72-2: run停止時に書き切る(ノートは閉じない) */
  flush(): Promise<void> {
    return this.queue.flushAll()
  }

  close(): Promise<void> {
    return this.queue.close()
  }

  unwrittenLines(): number {
    return this.queue.unwrittenLines()
  }
}
