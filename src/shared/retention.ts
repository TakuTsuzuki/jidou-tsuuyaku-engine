/**
 * S35-9: 保持ポリシーの純ロジック。
 * 音声合計が上限を超えたら**古い会議の音声だけ**を自動削除する(文字・議事録は永久保存)。
 * `audioProtected`(S35-2のmetaイベント)付きの会議は、それだけで上限を超えていても
 * **絶対に選ばない**(ユーザーの明示マークは上限より強い)。
 */

export interface MeetingAudioUsage {
  stamp: string
  audioBytes: number
  startedAtMs: number
  audioProtected: boolean
}

/** 合計が上限に収まるまで、保護されていない古い会議のstampを順に返す */
export function selectAudioPrunableMeetings(
  meetings: MeetingAudioUsage[],
  maxTotalBytes: number
): string[] {
  const sorted = [...meetings].sort((a, b) => a.startedAtMs - b.startedAtMs)
  let total = sorted.reduce((sum, m) => sum + m.audioBytes, 0)
  const prune: string[] = []
  for (const m of sorted) {
    if (total <= maxTotalBytes) break
    if (m.audioProtected || m.audioBytes === 0) continue
    prune.push(m.stamp)
    total -= m.audioBytes
  }
  return prune
}

/** 一覧のサイズ表示(音声容量)。0は空文字(バッジを出さない) */
export function formatAudioBytes(bytes: number): string {
  if (bytes <= 0) return ''
  const mb = bytes / (1024 * 1024)
  if (mb >= 1024) {
    const gb = mb / 1024
    return `${gb >= 10 ? Math.round(gb) : Math.round(gb * 10) / 10}GB`
  }
  if (mb >= 1) return `${mb >= 10 ? Math.round(mb) : Math.round(mb * 10) / 10}MB`
  return `${Math.round(mb * 10) / 10}MB`
}
