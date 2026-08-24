import { statfsSync } from 'node:fs'

export const AUDIO_JOURNAL_DISK_WARNING_BYTES = 500 * 1024 * 1024

export type AudioJournalDiskSpace =
  | {
      readonly kind: 'ok' | 'warning'
      readonly availableBytes: number
      readonly thresholdBytes: typeof AUDIO_JOURNAL_DISK_WARNING_BYTES
    }
  | { readonly kind: 'unknown' }

type Statfs = (path: string) => { readonly bavail: number | bigint; readonly bsize: number | bigint }

/** P10-9: measurement is advisory only and must never become a recording Start gate. */
export function inspectAudioJournalDiskSpace(
  path: string,
  statfs: Statfs = statfsSync
): AudioJournalDiskSpace {
  try {
    const result = statfs(path)
    const availableBytes = Number(result.bavail) * Number(result.bsize)
    if (!Number.isSafeInteger(availableBytes) || availableBytes < 0) return { kind: 'unknown' }
    return {
      kind: availableBytes < AUDIO_JOURNAL_DISK_WARNING_BYTES ? 'warning' : 'ok',
      availableBytes,
      thresholdBytes: AUDIO_JOURNAL_DISK_WARNING_BYTES
    }
  } catch {
    return { kind: 'unknown' }
  }
}
