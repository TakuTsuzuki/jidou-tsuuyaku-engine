/**
 * S35-9: 保持ポリシーの実行系(electron非依存。パスは呼び出し側が渡す)。
 *
 * - purgeMeetingAudio: 「音声のみ削除して文字を残す」。WAVを消し、audio.jsonlへ
 *   `purged`イベントを追記(S35-4: スキーマ変更なしの追記表現)
 * - setAudioProtected: 保護アノテーション。segments.jsonlへmetaイベント追記(S35-2)
 * - enforceAudioRetention: 音声合計が上限超過なら、保護されていない古い会議の音声を
 *   自動削除する(文字・議事録は永久保存)
 *
 * 会議終了後の追記はいずれも「既存の最大seq+1」から単調増加を続ける(S35-2の義務)。
 * 削除の実行関数(remove)は注入: 手動操作=shell.trashItem(可逆)/自動=unlink。
 */
import { appendFileSync, existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  MEETING_LOG_VERSION,
  encodeEventLine,
  foldAudioChunks,
  foldSegments,
  parseAudioEventLines,
  parseEventLines
} from '@shared/meetingLog'
import { selectAudioPrunableMeetings, type MeetingAudioUsage } from '@shared/retention'
import { stampToDate } from '@shared/history'

// Protection and one WAV deletion share an ordering boundary. An already-issued
// unlink finishes before protection succeeds; queued protection precedes the next WAV.
const audioMutationTails = new Map<string, Promise<void>>()
function mutateMeetingAudio<T>(sessionDir: string, operation: () => T | Promise<T>): Promise<T> {
  const result = (audioMutationTails.get(sessionDir) ?? Promise.resolve()).then(operation)
  const settled = result.then(() => undefined, () => undefined)
  audioMutationTails.set(sessionDir, settled)
  void settled.then(() => {
    if (audioMutationTails.get(sessionDir) === settled) audioMutationTails.delete(sessionDir)
  })
  return result
}

export interface AudioRetentionFailure {
  stamp: string
  failedPaths: string[]
  remainingPaths: string[]
}

export interface AudioRetentionOutcome {
  purgedStamps: string[]
  failedMeetings: AudioRetentionFailure[]
}

export function formatAudioRetentionOutcome(outcome: AudioRetentionOutcome): string | null {
  const messages: string[] = []
  if (outcome.purgedStamps.length > 0) {
    messages.push(
      `録音の合計が上限を超えたため、古い会議${outcome.purgedStamps.length}件の音声を削除しました(文字・議事録は残っています)`
    )
  }
  if (outcome.failedMeetings.length > 0) {
    messages.push(
      `古い会議${outcome.failedMeetings.length}件の録音を削除できず、WAVが残っています。履歴の「録音のみ削除」から再試行できます。`
    )
  }
  return messages.length > 0 ? messages.join(' ') : null
}

/** 会議フォルダの音声合計バイト数(audio/*.wav)。無ければ0 */
export function meetingAudioBytes(sessionDir: string): number {
  try {
    const audioDir = join(sessionDir, 'audio')
    return readdirSync(audioDir)
      .filter((f) => f.endsWith('.wav'))
      .reduce((sum, f) => sum + statSync(join(audioDir, f)).size, 0)
  } catch {
    return 0
  }
}

/** 保護アノテーション(S35-2 metaイベントのlast-wins)を読む */
export function isAudioProtected(sessionDir: string): boolean {
  try {
    const { events } = parseEventLines(readFileSync(join(sessionDir, 'segments.jsonl'), 'utf8'))
    return foldSegments(events).meta.audioProtected === true
  } catch {
    return false
  }
}

/** 保護アノテーションの付け外し(会議終了後のsegments.jsonl追記) */
export function setAudioProtected(sessionDir: string, on: boolean): Promise<void> {
  return mutateMeetingAudio(sessionDir, () => {
    const path = join(sessionDir, 'segments.jsonl')
    const { events } = parseEventLines(readFileSync(path, 'utf8'))
    if ((foldSegments(events).meta.audioProtected === true) === on) return
    const nextSeq = events.reduce((max, e) => Math.max(max, e.seq), 0) + 1
    appendFileSync(
      path,
      encodeEventLine({
        v: MEETING_LOG_VERSION,
        seq: nextSeq,
        at: events.reduce((max, e) => Math.max(max, e.at), 0),
        kind: 'meta',
        meta: { audioProtected: on }
      }),
      'utf8'
    )
  })
}

/**
 * 音声のみ削除して文字を残す(S35-9②)。
 * WAV実体を消し、未purgedの全チャンクへ`purged`を追記する。全purged済みなら何もしない
 */
export async function purgeMeetingAudio(
  sessionDir: string,
  remove: (path: string) => Promise<void>,
  options: { respectProtection?: boolean } = {}
): Promise<{ purgedPaths: string[]; failedPaths: string[]; remainingPaths: string[]; protected?: true }> {
  const audioLogPath = join(sessionDir, 'audio.jsonl')
  let events: ReturnType<typeof parseAudioEventLines>['events'] = []
  try {
    events = parseAudioEventLines(readFileSync(audioLogPath, 'utf8')).events
  } catch {
    // audio.jsonlが無い(録音なし)場合も、実体WAVだけは掃除対象にする
  }
  const chunks = foldAudioChunks(events)
  const toPurge = chunks.filter((c) => !c.purged)

  // 実体の削除はイベント記録に無い孤児WAVも含めて全て(残すと表示上「削除済み」なのに容量が残る)
  const audioDir = join(sessionDir, 'audio')
  const wavs = existsSync(audioDir) ? readdirSync(audioDir).filter((f) => f.endsWith('.wav')) : []
  if (toPurge.length === 0 && wavs.length === 0) return { purgedPaths: [], failedPaths: [], remainingPaths: [] }
  const failedPaths: string[] = []
  let protectedDuringPurge = false
  for (const f of wavs) {
    const relativePath = `audio/${f}`
    try {
      await mutateMeetingAudio(sessionDir, async () => {
        if (options.respectProtection && isAudioProtected(sessionDir)) {
          protectedDuringPurge = true
          return
        }
        await remove(join(audioDir, f))
      })
    } catch {
      failedPaths.push(relativePath)
    }
  }

  const remainingPaths = existsSync(audioDir)
    ? readdirSync(audioDir).filter((f) => f.endsWith('.wav')).map((f) => `audio/${f}`).sort()
    : []
  const protection = protectedDuringPurge ? { protected: true as const } : {}
  if (toPurge.length === 0) return { purgedPaths: [], failedPaths: failedPaths.sort(), remainingPaths, ...protection }
  // Another purge can finish while a WAV deletion awaits. Re-read immediately
  // before the synchronous append so completed paths and seq are never reused.
  try {
    events = parseAudioEventLines(readFileSync(audioLogPath, 'utf8')).events
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    events = []
  }
  const purged = foldAudioChunks(events).filter((chunk) => !chunk.purged && !remainingPaths.includes(chunk.path))
  let nextSeq = events.reduce((max, e) => Math.max(max, e.seq), 0)
  const at = events.reduce((max, e) => Math.max(max, e.at), 0)
  const lines = purged
    .map((c) =>
      encodeEventLine({ v: MEETING_LOG_VERSION, seq: ++nextSeq, at, kind: 'purged', path: c.path })
    )
    .join('')
  if (lines) appendFileSync(audioLogPath, lines, 'utf8')
  return { purgedPaths: purged.map((chunk) => chunk.path), failedPaths: failedPaths.sort(), remainingPaths, ...protection }
}

/** sessionsDir配下の会議ごとの音声使用量(自動削除の選定材料+一覧のサイズ表示) */
export function listMeetingAudioUsage(sessionsDir: string): MeetingAudioUsage[] {
  let stamps: string[] = []
  try {
    stamps = readdirSync(sessionsDir)
  } catch {
    return []
  }
  return stamps.flatMap((stamp) => {
    const started = stampToDate(stamp)
    if (!started) return []
    const dir = join(sessionsDir, stamp)
    const audioBytes = meetingAudioBytes(dir)
    return [
      {
        stamp,
        audioBytes,
        startedAtMs: started.getTime(),
        // 保護判定はsegments.jsonl全読みのため、音声ゼロ(選定対象外)の会議では読まない
        audioProtected: audioBytes > 0 ? isAudioProtected(dir) : false
      }
    ]
  })
}

/**
 * 上限執行(S35-9③)。超過分だけ古い会議の音声をpurgeし、
 * 実際にWAVが残らなかった会議と、削除失敗でWAVが残った会議を分けて返す。
 * 会議停止後に非同期で走る(ホットパス外)
 */
export async function enforceAudioRetention(
  sessionsDir: string,
  maxTotalBytes: number,
  remove: (path: string) => Promise<void>
): Promise<AudioRetentionOutcome> {
  const usage = listMeetingAudioUsage(sessionsDir)
  const targets = selectAudioPrunableMeetings(usage, maxTotalBytes)
  const purgedStamps: string[] = []
  const failedMeetings: AudioRetentionFailure[] = []
  for (const stamp of targets) {
    const result = await purgeMeetingAudio(join(sessionsDir, stamp), remove, { respectProtection: true })
    if (result.remainingPaths.length === 0) {
      purgedStamps.push(stamp)
    } else if (!result.protected) {
      failedMeetings.push({
        stamp,
        failedPaths: result.failedPaths,
        remainingPaths: result.remainingPaths
      })
    }
  }
  return { purgedStamps, failedMeetings }
}
