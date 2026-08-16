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
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  MEETING_LOG_VERSION,
  encodeEventLine,
  type MeetingMeta,
  type SegmentEvent
} from '@shared/meetingLog'
import type { TranscriptSegment } from '@shared/types'

export interface MeetingFolder {
  dir: string
  segmentsPath: string
  meta: MeetingMeta
}

/** 会議フォルダを作り meeting.json を書く(Listen開始時に1回)。失敗は呼び出し側で握る */
export function initMeetingFolder(
  sessionsDir: string,
  init: { stamp: string; t0WallMs: number; myLang: string; meetingLang: string }
): MeetingFolder {
  const dir = join(sessionsDir, init.stamp)
  mkdirSync(dir, { recursive: true })
  const meta: MeetingMeta = {
    formatVersion: 1,
    meetingId: randomUUID(),
    stamp: init.stamp,
    t0WallMs: init.t0WallMs,
    myLang: init.myLang,
    meetingLang: init.meetingLang
  }
  // フォルダ内で唯一の「全書き換え型」ファイルなのでtmp+renameで原子的に置く
  // (書きかけの電源断で「segments.jsonlは健在なのに会議が開けない」非対称破損を防ぐ)
  const metaPath = join(dir, 'meeting.json')
  writeFileSync(`${metaPath}.tmp`, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  renameSync(`${metaPath}.tmp`, metaPath)
  return { dir, segmentsPath: join(dir, 'segments.jsonl'), meta }
}

export class MeetingLogWriter {
  private chain: Promise<void> = Promise.resolve()
  private buf: string[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private seq = 0
  /**
   * 永続化済みidの控え。removeは**書いたことのあるidだけ**イベント化する
   * (partial表示のみで消えたidのremoveを書くと、ログが表示専用状態で汚れる)
   */
  private persisted = new Set<string>()
  private readonly t0Perf: number
  private closed = false

  constructor(
    private readonly filePath: string,
    private readonly flushMs = 1_000,
    nowPerf: () => number = () => performance.now()
  ) {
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
    if (this.closed) return
    this.buf.push(encodeEventLine(ev))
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
        // 永続化の失敗で会議を止めない(次のflushは再試行される)
        console.warn(`[sessionLog] 追記失敗 ${this.filePath}: ${(err as Error).message}`)
      })
  }

  /** 停止時: 残りを書き切ってから解決する(S12-4の終了シーケンスから待てる) */
  async close(): Promise<void> {
    this.flush()
    this.closed = true
    await this.chain
  }
}
