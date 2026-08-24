/**
 * S35: 会議フォルダ(userData/sessions/<stamp>/)への永続化の実行系。
 *
 * - `initMeetingFolder`: フォルダ作成+meeting.json(1回書き)
 * - `MeetingLogWriter`: segments.jsonl への追記専用ライター
 *
 * 書き込みは**非同期直列キュー+群flush約1秒**(S35-5)。ホットパス(キャプチャ〜STT投入)
 * からはメモリ追加のみで、fsへは触れない(R21/D6。録音器v4と同じ作法)。
 * 書き込み失敗はログのみ(永続化は補助機能。パイプラインを止めない)。
 *
 * 時刻は**会議相対ms(performance.now基準=単調)**で書く(S35-3)。壁時計は
 * meeting.json の t0WallMs だけに閉じ、NTPジャンプで音声オフセット参照がズレる事故を防ぐ。
 */
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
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
  const dir = join(sessionsDir, init.stamp)
  mkdirSync(dir, { recursive: true })
  const meta: MeetingMeta = {
    formatVersion: 1,
    meetingId: randomUUID(),
    stamp: init.stamp,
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

/**
 * S35-5: 非同期直列キュー+群flush(既定約1秒)の追記口。
 * MeetingLogWriter / AudioLogWriter で共用。書き込み失敗はログのみ
 * (永続化は補助機能。パイプラインを止めない。次のflushは再試行される)
 */
class JsonlAppendQueue {
  private chain: Promise<void> = Promise.resolve()
  private buf: string[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private closed = false

  constructor(
    private readonly filePath: string,
    private readonly flushMs: number
  ) {}

  push(line: string): void {
    if (this.closed) return
    this.buf.push(line)
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => this.flush(), this.flushMs)
    ;(this.flushTimer as unknown as { unref?: () => void }).unref?.()
  }

  private flush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer)
    this.flushTimer = null
    if (this.buf.length === 0) return
    const chunk = this.buf.join('')
    this.buf = []
    this.chain = this.chain
      .then(() => appendFile(this.filePath, chunk, 'utf8'))
      .catch((err: unknown) => {
        console.warn(`[sessionLog] 追記失敗 ${this.filePath}: ${(err as Error).message}`)
      })
  }

  /** 残りを書き切ってから解決する(終了シーケンスから待てる) */
  async close(): Promise<void> {
    this.flush()
    this.closed = true
    await this.chain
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
    nowPerf: () => number = () => performance.now()
  ) {
    this.queue = new JsonlAppendQueue(filePath, flushMs)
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

  /** 停止時: 残りを書き切ってから解決する(S12-4の終了シーケンスから待てる) */
  close(): Promise<void> {
    return this.queue.close()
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
    nowPerf: () => number = () => performance.now()
  ) {
    this.queue = new JsonlAppendQueue(filePath, flushMs)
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

  close(): Promise<void> {
    return this.queue.close()
  }
}
