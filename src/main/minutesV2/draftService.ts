import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Lang, TranscriptSegment } from '@shared/types'
import type { CalendarCandidateEvent } from '@shared/history'
import { foldSegments, parseEventLines } from '@shared/meetingLog'
import { renderComposedMinutes, renderMinutesFile, minutesDateLabel, stripSourceComments } from '@shared/minutesV2/render'
import { renameRosterEntry, type SpeakerRoster } from '@shared/minutesV2/roster'
import { markdownViolations } from '@shared/minutesV2/invariants'
import type {
  MinutesBackend,
  MinutesBackendOption,
  MinutesDraftMeta,
  MinutesDraftProgress,
  MinutesDraftResult,
  MinutesDraftSaveRequest,
  MinutesDraftSaveResult
} from '@shared/minutesV2/types'
import type { Llm } from '../pipeline/llm'
import { composeDraft } from './compose'
import type { LocalWork } from './localComposer'

/**
 * 詳細議事録 v2 の一連(MINUTES-REBUILD §2): 生成先の選択肢 → 生成(進捗・キャンセル)→ 校正後の保存。
 * 開いている会議だけでなく、履歴の会議(停止済み・再起動後)も `sessions/<stamp>/` から作り直せる。
 */

export interface MinutesDraftDeps {
  userDataDir: string
  currentStamp(): string | null
  /** 開いている会議ならメモリ上の確定 segment(永続化前の末尾を含む)。それ以外は null */
  liveSegments(stamp: string): TranscriptSegment[] | null
  readCalendar(stamp: string): Promise<CalendarCandidateEvent | null>
  resolveLlm(backend: MinutesBackend): Promise<Llm | null>
  cloudAvailability(): Promise<{ available: boolean; reason?: string }>
  historyTitle(stamp: string): string | undefined
  glossary(): string[]
  resolveFolder(): Promise<string | null>
  saveToFolder(dir: string, titleBase: string, body: string): string
  syncCalendar(stamp: string, minutes: string): Promise<Pick<MinutesDraftSaveResult, 'calendar' | 'calendarError'>>
  /** R13: 保存した議事録から用語・言い回しを学ぶ(非同期・失敗は無害) */
  learnFromMinutes(body: string, langs: { myLang: Lang; meetingLang: Lang | 'auto' }): void
  notifyHistoryChanged(stamp: string): void
  progress(progress: MinutesDraftProgress): void
}

interface MeetingFile { t0WallMs: number; myLang: Lang; meetingLang: Lang | 'auto' }

interface HeldDraft {
  stamp: string
  meta: MinutesDraftMeta
  segments: TranscriptSegment[]
  roster: SpeakerRoster
}

const STAMP = /^meeting-\d{8}-\d{6}$/u

function writeAtomic(path: string, body: string): void {
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, body, { mode: 0o600 })
  renameSync(tmp, path)
}

/** 議事録本文(校正画面で直した Markdown)だけを取り出す。文字起こし全文が混ざっていれば落とす */
export function minutesBodyOnly(markdown: string): string {
  return markdown.split(/^#{2,3} 文字起こし全文\s*$/mu)[0].trimEnd()
}

export class MinutesDraftService {
  private running: AbortController | null = null
  private held: HeldDraft | null = null

  constructor(private readonly deps: MinutesDraftDeps) {}

  private sessionDir(stamp: string): string {
    return join(this.deps.userDataDir, 'sessions', stamp)
  }

  private resolveStamp(requested: unknown): string | null {
    const stamp = typeof requested === 'string' && requested ? requested : this.deps.currentStamp()
    return stamp && STAMP.test(stamp) && existsSync(join(this.sessionDir(stamp), 'segments.jsonl')) ? stamp : null
  }

  private readSegments(stamp: string): TranscriptSegment[] {
    const live = this.deps.liveSegments(stamp)
    if (live) return live.filter((segment) => segment.isFinal)
    const raw = readFileSync(join(this.sessionDir(stamp), 'segments.jsonl'), 'utf8')
    return foldSegments(parseEventLines(raw).events).segments.filter((segment) => segment.isFinal)
  }

  private readMeeting(stamp: string): MeetingFile {
    try {
      const meeting = JSON.parse(readFileSync(join(this.sessionDir(stamp), 'meeting.json'), 'utf8')) as Partial<MeetingFile>
      return { t0WallMs: meeting.t0WallMs ?? Date.now(), myLang: meeting.myLang ?? 'ja', meetingLang: meeting.meetingLang ?? 'auto' }
    } catch {
      return { t0WallMs: Date.now(), myLang: 'ja', meetingLang: 'auto' }
    }
  }

  async options(requested?: unknown): Promise<{ stamp: string | null; options: MinutesBackendOption[] }> {
    const stamp = this.resolveStamp(requested)
    const cloud = await this.deps.cloudAvailability()
    return {
      stamp,
      options: [
        { backend: 'local', available: true, label: '端末内で生成' },
        { backend: 'cloud', available: cloud.available, label: 'クラウドで生成', ...(cloud.reason ? { reason: cloud.reason } : {}) }
      ]
    }
  }

  cancel(): void {
    this.running?.abort()
  }

  async start(request: { stamp?: unknown; backend?: unknown }): Promise<MinutesDraftResult> {
    const stamp = this.resolveStamp(request.stamp)
    if (!stamp) return { ok: false, error: '議事録を作る会議が見つかりません' }
    const backend: MinutesBackend = request.backend === 'cloud' ? 'cloud' : 'local'
    if (this.running) return { ok: false, error: '別の議事録を生成中です' }
    const controller = new AbortController()
    this.running = controller
    try {
      this.deps.progress({ stamp, phase: 'preparing' })
      const segments = this.readSegments(stamp)
      if (segments.length === 0) return { ok: false, error: '文字起こしがまだありません' }
      const llm = await this.deps.resolveLlm(backend)
      if (!llm) return { ok: false, error: backend === 'cloud' ? 'クラウドの議事録生成を利用できません' : '端末内の AI(Apple Intelligence)を利用できません' }
      const meeting = this.readMeeting(stamp)
      const calendar = await this.deps.readCalendar(stamp).catch(() => null)
      const workPath = join(this.sessionDir(stamp), 'minutes-work.json')
      let work: LocalWork = {}
      if (backend === 'local' && existsSync(workPath)) {
        try { work = JSON.parse(readFileSync(workPath, 'utf8')) as LocalWork } catch { work = {} }
      }
      const result = await composeDraft({
        segments,
        backend,
        llm,
        lang: meeting.myLang,
        calendar,
        glossary: this.deps.glossary(),
        work,
        onWork: (next) => { try { writeAtomic(workPath, JSON.stringify(next)) } catch { /* 途中結果の保存失敗は再計算で済む */ } },
        signal: controller.signal,
        onProgress: (done, total) => this.deps.progress({ stamp, phase: 'generating', done, total })
      })
      this.deps.progress({ stamp, phase: 'finishing' })
      const lastEnd = Math.max(...segments.map((segment) => segment.endMs ?? segment.startMs))
      const { date } = minutesDateLabel(meeting.t0WallMs)
      const meta: MinutesDraftMeta = {
        stamp,
        title: `${date} ${this.deps.historyTitle(stamp) || calendar?.title || '会議議事録'}`,
        startedAtMs: meeting.t0WallMs,
        durationMin: Math.max(1, Math.round(lastEnd / 60_000)),
        myLang: meeting.myLang,
        meetingLang: meeting.meetingLang,
        ...(calendar?.title ? { calendarTitle: calendar.title } : {})
      }
      // 評価の再現用に入力の文脈を残す(本文は含まない)
      try {
        writeAtomic(join(this.sessionDir(stamp), 'minutes-context.json'), JSON.stringify({
          formatVersion: 1, backend, calendar, roster: result.roster, report: result.report, generatedAt: new Date().toISOString()
        }, null, 2))
      } catch { /* 補助情報 */ }
      this.held = { stamp, meta, segments, roster: result.roster }
      return {
        ok: true,
        draft: {
          meta,
          backend,
          roster: result.roster,
          composed: result.composed,
          // S5-3b: 校正欄は人が読んで直す本文。保存ファイル・履歴・カレンダーもこの版になる
          markdown: stripSourceComments(renderComposedMinutes(result.composed, result.roster, result.turns)),
          report: result.report
        }
      }
    } catch (error) {
      if (controller.signal.aborted) return { ok: false, error: '生成を中止しました', cancelled: true }
      return { ok: false, error: `議事録の生成に失敗しました: ${(error as Error).message}` }
    } finally {
      this.running = null
    }
  }

  async save(request: MinutesDraftSaveRequest): Promise<MinutesDraftSaveResult> {
    const held = this.held
    if (!held || held.stamp !== request.stamp) return { ok: false, error: '保存する下書きがありません。もう一度生成してください' }
    const body = minutesBodyOnly(request.markdown)
    if (!body.trim()) return { ok: false, error: '議事録が空です' }
    let roster = held.roster
    for (const [speaker, name] of Object.entries(request.names ?? {})) roster = renameRosterEntry(roster, speaker, name)
    const file = renderMinutesFile(held.meta, body, held.segments, roster)
    const violations = markdownViolations(file)
    if (violations.internalSpeakerIds > 0) console.warn(`[minutes-v2] saved minutes still contain ${violations.internalSpeakerIds} internal speaker ids`)
    try {
      const dir = await this.deps.resolveFolder()
      if (!dir) return { ok: false, error: '保存先フォルダが選択されませんでした' }
      const path = this.deps.saveToFolder(dir, held.meta.title, file)
      // 履歴のビューアーとカレンダーの既定本文も校正後の版にする
      try { writeAtomic(join(this.sessionDir(held.stamp), 'minutes.md'), `${body}\n`) } catch { /* フォルダ保存は済んでいる */ }
      this.deps.notifyHistoryChanged(held.stamp)
      this.deps.learnFromMinutes(file, { myLang: held.meta.myLang, meetingLang: held.meta.meetingLang })
      return { ok: true, path, ...(await this.deps.syncCalendar(held.stamp, body)) }
    } catch (error) {
      return { ok: false, error: `議事録の保存に失敗しました: ${(error as Error).message}` }
    }
  }
}
