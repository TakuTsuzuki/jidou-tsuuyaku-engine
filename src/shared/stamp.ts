/** 会議セッションstamp・時刻整形の一本化(旧: index.ts / recorder.ts / listen.ts に3実装) */

export const pad2 = (n: number): string => String(n).padStart(2, '0')

/** S12: 録音・文字起こし・議事録で共用する会議開始時stamp(例: meeting-20260807-0930) */
export function meetingStamp(now: Date): string {
  return `meeting-${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`
}
