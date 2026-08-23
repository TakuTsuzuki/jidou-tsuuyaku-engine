import { describe, expect, it, vi } from 'vitest'
import {
  AUDIO_JOURNAL_DISK_WARNING_BYTES,
  inspectAudioJournalDiskSpace
} from '../src/main/audio/audioJournalDiskSpace'

describe('P10-9 AudioJournal disk warning', () => {
  it('warns below 500MB without turning the condition into a Start gate', () => {
    const statfs = vi.fn(() => ({ bavail: 499, bsize: 1024 * 1024 }))
    expect(inspectAudioJournalDiskSpace('/sessions', statfs)).toEqual({
      kind: 'warning',
      availableBytes: 499 * 1024 * 1024,
      thresholdBytes: AUDIO_JOURNAL_DISK_WARNING_BYTES
    })
  })

  it('keeps exactly 500MB and larger in the normal state', () => {
    const statfs = vi.fn(() => ({ bavail: 500, bsize: 1024 * 1024 }))
    expect(inspectAudioJournalDiskSpace('/sessions', statfs)).toEqual({
      kind: 'ok',
      availableBytes: 500 * 1024 * 1024,
      thresholdBytes: AUDIO_JOURNAL_DISK_WARNING_BYTES
    })
  })

  it('treats an unavailable disk measurement as unknown, never as a Start failure', () => {
    const statfs = vi.fn(() => { throw new Error('statfs unavailable') })
    expect(inspectAudioJournalDiskSpace('/sessions', statfs)).toEqual({ kind: 'unknown' })
  })
})
