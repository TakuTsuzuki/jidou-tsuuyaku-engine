import { app, type BrowserWindow } from 'electron'
import { IPC } from '@shared/ipc'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import type { Lang, MeetingBrief } from '@shared/types'
import { sendToWindow } from './ipcSend'
import {
  autoTitleMigrationDone,
  captureHistoryArtifactOwner,
  markAutoTitleMigrationDone,
  setAutoTitle,
  transcriptOf,
  untitledStamps
} from './history'
import { getLlm } from './pipeline/llm'
import { generateMeetingTitle } from './pipeline/minutes/TitleGenerator'
import { loadPersistedLanguagePreferencesV2 } from './language/LanguagePreferencesStore'

/** S11-5のhydrate未完了時と同じユーザー言語fallback。 */
const HYDRATION_FALLBACK_LANGUAGE: Lang = 'en'

async function loadAutoTitleLanguage(): Promise<Lang> {
  const preferences = await loadPersistedLanguagePreferencesV2(app.getPath('userData'))
  return preferences
    ? toWireV1(preferences.selfLanguage)
    : HYDRATION_FALLBACK_LANGUAGE
}

/**
 * S31-4: **一度きりの移行処理**。日時タイトルのまま溜まっている過去会議に、
 * 保存済みの文字起こしから名前を付ける。
 *
 * 恒常機能にはしない(以後の会議は議事録生成と同時に命名される)。完了印を
 * history-meta へ書き、失敗が残っていても再走させない: 起動のたびに全履歴へ
 * LLMを投げる常設バッチは、ユーザーが求めたものではないしコストも読めない。
 *
 * 逐次実行かつ低優先。会議中(Listen中)は走らせない
 */
export async function migrateMeetingTitles(
  win: () => BrowserWindow | null,
  meetingBrief: MeetingBrief
): Promise<void> {
  if (autoTitleMigrationDone()) return
  const stamps = untitledStamps()
  if (stamps.length === 0) {
    markAutoTitleMigrationDone(new Date().toISOString())
    return
  }

  const llm = await getLlm('minutes')
  // LLMが無い間は印を付けない(キー設定後の次回起動で実行できるようにする)
  if (!llm) return

  const myLang = await loadAutoTitleLanguage()
  let named = 0
  for (const stamp of stamps) {
    try {
      const canSave = captureHistoryArtifactOwner(stamp)
      if (!canSave()) continue
      const segments = transcriptOf(stamp)
      if (!segments || segments.length === 0) continue
      // 過去会議に現在の議題を流用しない(brief.agendaはいまの会議のもの)
      const title = await generateMeetingTitle(
        llm,
        segments,
        { ...meetingBrief, agenda: '' },
        myLang
      )
      if (title && canSave() && setAutoTitle(stamp, title)) named += 1
    } catch (err) {
      console.warn(`[history] ${stamp} の自動命名に失敗: ${(err as Error).message}`)
    }
  }
  // 全滅は「この会議たちが命名不能」ではなく設定・実装側の異常。
  // 完了印を付けてしまうと一度きりの機会をバグで潰すので、次回起動に賭ける
  if (named === 0) {
    console.warn(`[history] 過去会議の自動命名が全件失敗(${stamps.length}件)。完了印は付けない`)
    return
  }
  markAutoTitleMigrationDone(new Date().toISOString())
  sendToWindow(win(), IPC.M2R.HISTORY_CHANGED, { migrated: named })
  console.log(`[history] 過去会議の自動命名を完了: ${named}/${stamps.length}件`)
}
