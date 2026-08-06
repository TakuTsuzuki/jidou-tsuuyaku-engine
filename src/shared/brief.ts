import type { MeetingBrief } from './types'

/**
 * R12: 会議ブリーフ(議題・参加者・用語集)の純ロジック。
 * 設定UIの用語集テキストエリア(「原語 = 訳語」の行形式)とMeetingBrief.glossaryを相互変換する。
 */

export const EMPTY_BRIEF: MeetingBrief = { agenda: '', participants: '', myRole: '', glossary: [] }

/** 「原語 = 訳語」形式の行をパースする。`=`が無い行・片側が空の行・空行は無視する */
export function parseGlossary(text: string): MeetingBrief['glossary'] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const i = line.indexOf('=')
      if (i <= 0) return []
      const term = line.slice(0, i).trim()
      const translation = line.slice(i + 1).trim()
      return term && translation ? [{ term, translation }] : []
    })
}

export function formatGlossary(glossary: MeetingBrief['glossary']): string {
  return glossary.map((g) => `${g.term} = ${g.translation}`).join('\n')
}
