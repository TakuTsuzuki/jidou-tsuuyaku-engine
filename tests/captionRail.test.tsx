import { localProcessing } from '../src/shared/processingState'
import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CaptionRail } from '../src/renderer/src/components/CaptionRail'
import { IPC } from '../src/shared/ipc'
import type { AppStatus, TranscriptSegment } from '../src/shared/types'

const active: AppStatus = {
  listening: true,
  recordingEnabled: false,
  sttEngine: 'test',
  sttReady: true,
  translatorReady: true,
  processingState: localProcessing({ kind: 'checking' })
}

const remote: TranscriptSegment = {
  id: 'remote-1',
  speaker: 'S1',
  lang: 'en',
  text: 'The decision is final.',
  translations: { ja: '決定は確定です。' },
  isFinal: true,
  startMs: 1
}

describe('S60 caption rail renderer', () => {
  beforeEach(() => {
    window.captionRail = undefined
  })

  it('相手の訳を主、原文を従に表示し、surface操作だけを呼ぶ', async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>()
    const captionClose = vi.fn().mockResolvedValue(undefined)
    const captionOpenMain = vi.fn().mockResolvedValue(undefined)
    window.captionRail = {
      getStatus: vi.fn().mockResolvedValue(active),
      getTranscript: vi.fn().mockResolvedValue([
        remote,
        { ...remote, id: 'me-1', speaker: 'me', text: 'private self lane' }
      ]),
      languagePreferencesSnapshot: vi.fn().mockResolvedValue({
        ok: true,
        snapshot: {
          hydration: 'ready',
          preferences: {
            schemaVersion: 2,
            revision: 1,
            selfLanguage: 'ja',
            otherLanguage: 'en',
            selfLanguageSource: 'user',
            v1MtimeAtMigration: null
          },
          selectableLanguages: ['ja', 'en'],
          pending: false,
          issue: 'none'
        }
      }),
      captionClose,
      captionOpenMain,
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      })
    } as never

    render(<CaptionRail />)
    expect(await screen.findByText('決定は確定です。')).toHaveClass('caption-turn-primary')
    expect(screen.getByText('決定は確定です。')).toHaveAttribute('lang', 'ja')
    expect(screen.getByText('The decision is final.')).toHaveClass('caption-turn-original')
    expect(screen.getByText('The decision is final.')).toHaveAttribute('lang', 'en')
    expect(screen.queryByText('private self lane')).toBeNull()
    expect(await screen.findByText('聞き取り中')).toBeVisible()

    await act(async () => screen.getByRole('button', { name: '本体' }).click())
    await act(async () => screen.getByRole('button', { name: '字幕ウィンドウを閉じる' }).click())
    expect(captionOpenMain).toHaveBeenCalledTimes(1)
    expect(captionClose).toHaveBeenCalledTimes(1)

    act(() => listeners.get(IPC.M2R.STATUS)?.({ ...active, listening: false }))
    expect(await screen.findByText('待機中')).toBeVisible()
  })

  it('購読後に届いた新しいstatusを遅い初期pullで巻き戻さない', async () => {
    const listeners = new Map<string, (...args: unknown[]) => void>()
    let resolveStatus!: (value: AppStatus) => void
    window.captionRail = {
      getStatus: vi.fn(() => new Promise<AppStatus>((resolve) => { resolveStatus = resolve })),
      getTranscript: vi.fn().mockResolvedValue([]),
      languagePreferencesSnapshot: vi.fn().mockResolvedValue({ ok: false, reason: 'deadline_exceeded' }),
      captionClose: vi.fn().mockResolvedValue(undefined),
      captionOpenMain: vi.fn().mockResolvedValue(undefined),
      on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
        listeners.set(channel, listener)
        return () => listeners.delete(channel)
      })
    } as never

    render(<CaptionRail />)
    act(() => listeners.get(IPC.M2R.STATUS)?.(active))
    expect(await screen.findByText('聞き取り中')).toBeVisible()

    await act(async () => resolveStatus({ ...active, listening: false }))
    expect(screen.getByText('聞き取り中')).toBeVisible()
    expect(screen.queryByText('待機中')).toBeNull()
  })
})
