/**
 * S9-8: 表示タイムライン監査(純ロジック)。
 *
 * mainがrendererへ送ったTRANSCRIPT/TRANSLATION/REMOVE/STATUSのイベントジャーナルを、
 * rendererと同一のreducer(transcriptTimeline)で再構成し、「画面の伸び縮み」が
 * 仕様内の変化(partial差し替え・速報訳の置換・S1-13原文訂正・S42-1の訂正時クリア)か、
 * 事故(原文不変の確定訳の消失=AP-33類・done→生成中への逆行)かを機械判定する。
 * サンプリングではなくイベント全量の再生なので、瞬間的な劣化も取り逃がさない。
 *
 * 判定の典拠: S42-1(訳文消失の禁止)/ S1-13(別発話IDで上書きしない・同一IDの訂正は許す)/
 * S4-6(meレーンは送達補正で実送出内容へ書き換わりうる)/ S43-5(セッション境界のクリア)/
 * S44-1(速報訳はdoneまで可変)/ S19(エコー抑制のremove)。
 */
import { IPC } from './ipc'
import {
  applyTranslationUpdate,
  transcriptAfterNoteChange,
  upsertTranscriptSegment
} from './transcriptTimeline'
import type { AppStatus, Lang, TranscriptSegment, TranslationUpdate } from './types'

/** ジャーナル1行。payloadはmainが実際に送った内容(undefinedはnullへ正規化済み) */
export interface TranscriptJournalEntry {
  seq: number
  atMs: number
  channel: string
  payload: unknown
}

export interface TranscriptAuditIssue {
  severity: 'violation' | 'notice'
  kind: string
  seq: number
  segmentId?: string
  detail: string
}

export interface TranscriptAuditStats {
  events: number
  transcriptEvents: number
  translationEvents: number
  removes: number
  segmentsSeen: number
  finalsSeen: number
  partialUpdates: number
  /** partial本文の縮み(STT再解釈。仕様内だが「伸び縮み」の実量として報告する) */
  partialShrinks: number
  /** 確定行の成長(R17結合)。仕様内 */
  finalGrowths: number
  /** 速報訳(running)の置換回数(S44-1。仕様内) */
  provisionalReplacements: number
  sessionResets: number
}

interface CommittedTranslation {
  text: string
  /** commit時点の原文。原文が変わらないままの訳消失・逆行だけを違反にする */
  sourceText: string
}

const translationTextOf = (seg: TranscriptSegment | undefined, lang: Lang): string | undefined => {
  const text = seg?.translations?.[lang]
  return typeof text === 'string' && text.length > 0 ? text : undefined
}

export function auditTranscriptJournal(entries: TranscriptJournalEntry[]): {
  issues: TranscriptAuditIssue[]
  stats: TranscriptAuditStats
} {
  const issues: TranscriptAuditIssue[] = []
  const stats: TranscriptAuditStats = {
    events: 0,
    transcriptEvents: 0,
    translationEvents: 0,
    removes: 0,
    segmentsSeen: 0,
    finalsSeen: 0,
    partialUpdates: 0,
    partialShrinks: 0,
    finalGrowths: 0,
    provisionalReplacements: 0,
    sessionResets: 0
  }
  let segments: TranscriptSegment[] = []
  const seenIds = new Set<string>()
  const committed = new Map<string, Map<Lang, CommittedTranslation>>()
  let prevNoteStamp: string | null = null
  let prevListening = false

  const find = (id: string): TranscriptSegment | undefined =>
    segments.find((segment) => segment.id === id)

  for (const entry of entries) {
    stats.events += 1

    if (entry.channel === IPC.M2R.STATUS) {
      const status = entry.payload as Partial<AppStatus>
      if (typeof status?.listening !== 'boolean') continue
      // S72-5: ノート境界はnote.stampの変化。noteを持たない旧journalだけ旧規則(false→true)で読む
      const nextNoteStamp: string | null = Object.hasOwn(status, 'note')
        ? status.note?.stamp ?? null
        : !prevListening && status.listening ? `listening-edge-${stats.events}` : prevNoteStamp
      const next = transcriptAfterNoteChange(segments, prevNoteStamp, nextNoteStamp)
      if (next !== segments && next.length === 0 && segments.length > 0) {
        stats.sessionResets += 1
        committed.clear()
      }
      segments = next
      prevNoteStamp = nextNoteStamp
      prevListening = status.listening
      continue
    }

    if (entry.channel === IPC.M2R.TRANSCRIPT_REMOVE) {
      const { id } = entry.payload as { id: string }
      stats.removes += 1
      const removed = find(id)
      if (removed?.isFinal) {
        issues.push({
          severity: 'notice',
          kind: 'final_removed',
          seq: entry.seq,
          segmentId: id,
          detail: `確定行を削除(S19エコー抑制等): "${removed.text}"`
        })
      }
      segments = segments.filter((segment) => segment.id !== id)
      committed.delete(id)
      continue
    }

    if (entry.channel === IPC.M2R.TRANSCRIPT) {
      stats.transcriptEvents += 1
      const incoming = entry.payload as TranscriptSegment
      const prevSeg = find(incoming.id)
      if (!seenIds.has(incoming.id)) {
        seenIds.add(incoming.id)
        stats.segmentsSeen += 1
      }
      if (incoming.isFinal && !prevSeg?.isFinal) stats.finalsSeen += 1

      if (prevSeg) {
        const textChanged = incoming.text !== prevSeg.text
        if (prevSeg.isFinal && !incoming.isFinal) {
          issues.push({
            severity: 'notice',
            kind: 'final_downgrade_attempt',
            seq: entry.seq,
            segmentId: incoming.id,
            detail: 'final確定後にpartialを送信(rendererは無視するが送信側の規律違反)'
          })
        } else if (prevSeg.isFinal && incoming.isFinal && textChanged) {
          if (incoming.text.includes(prevSeg.text)) {
            stats.finalGrowths += 1
          } else if (prevSeg.speaker === 'me' || incoming.speaker === 'me') {
            issues.push({
              severity: 'notice',
              kind: 'final_rewritten_me',
              seq: entry.seq,
              segmentId: incoming.id,
              detail: `me確定行の書き換え(S4-6送達補正なら正当): "${prevSeg.text}" → "${incoming.text}"`
            })
          } else {
            issues.push({
              severity: 'notice',
              kind: 'final_source_corrected',
              seq: entry.seq,
              segmentId: incoming.id,
              detail: `同一IDの原文訂正(S1-13): "${prevSeg.text}" → "${incoming.text}"`
            })
          }
        } else if (!prevSeg.isFinal && !incoming.isFinal && textChanged) {
          stats.partialUpdates += 1
          if (incoming.text.length < prevSeg.text.length) stats.partialShrinks += 1
        }
      }

      segments = upsertTranscriptSegment(segments, incoming)
      const nextSeg = find(incoming.id)

      // 確定済み訳の消失判定(AP-33類)。原文が変わる結合の意図的クリアだけ許す(S42-1)
      const committedLangs = committed.get(incoming.id)
      if (committedLangs && nextSeg) {
        for (const [lang, record] of [...committedLangs]) {
          if (translationTextOf(nextSeg, lang) !== undefined) continue
          const sourceChanged = nextSeg.text !== record.sourceText
          issues.push({
            severity: sourceChanged ? 'notice' : 'violation',
            kind: sourceChanged ? 'translation_cleared_on_merge' : 'translation_lost',
            seq: entry.seq,
            segmentId: incoming.id,
            detail: sourceChanged
              ? `結合に伴う訳クリア(${lang}。再訳を待つ): "${record.text}"`
              : `原文不変のまま確定訳(${lang})が消えた: "${record.text}"`
          })
          committedLangs.delete(lang)
        }
      }
      continue
    }

    if (entry.channel === IPC.M2R.TRANSLATION) {
      stats.translationEvents += 1
      const update = entry.payload as TranslationUpdate
      const prevSeg = find(update.segmentId)
      if (!prevSeg) {
        issues.push({
          severity: 'notice',
          kind: 'translation_for_unknown_segment',
          seq: entry.seq,
          segmentId: update.segmentId,
          detail: `未表示セグメントへの訳イベント(順序逆転の可能性): lang=${update.lang}`
        })
        continue
      }
      const newState = update.state ?? (update.done ? 'done' : 'running')
      const prevText = translationTextOf(prevSeg, update.lang)
      const record = committed.get(update.segmentId)?.get(update.lang)

      if (record) {
        if (newState === 'done') {
          if (update.text && update.text !== record.text) {
            issues.push({
              severity: 'notice',
              kind: 'translation_replaced',
              seq: entry.seq,
              segmentId: update.segmentId,
              detail: `確定訳(${update.lang})の差し替え: "${record.text}" → "${update.text}"`
            })
            record.text = update.text
            record.sourceText = prevSeg.text
          }
        } else {
          const sourceChanged = prevSeg.text !== record.sourceText
          issues.push({
            severity: sourceChanged ? 'notice' : 'violation',
            kind: sourceChanged ? 'translation_requeued_after_merge' : 'translation_state_regressed',
            seq: entry.seq,
            segmentId: update.segmentId,
            detail: `done後に${newState}へ逆行(${update.lang})${sourceChanged ? '(原文変更あり=再訳)' : ''}`
          })
          committed.get(update.segmentId)?.delete(update.lang)
        }
      } else {
        if (newState === 'running' && prevText !== undefined && update.text && update.text !== prevText) {
          stats.provisionalReplacements += 1 // S44-1: 速報訳の置換(仕様内)
        }
        if (newState === 'done' && update.text) {
          let langs = committed.get(update.segmentId)
          if (!langs) {
            langs = new Map()
            committed.set(update.segmentId, langs)
          }
          langs.set(update.lang, { text: update.text, sourceText: prevSeg.text })
        }
      }

      segments = applyTranslationUpdate(segments, update)
      continue
    }
  }

  return { issues, stats }
}
