import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SttRecoveryBanner } from '../src/renderer/src/components/SttRecoveryBanner'
import { whisperModelPresentation } from '../src/shared/whisperModelStatus'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import { LanguagePreferencesProvider } from '../src/renderer/src/language/LanguagePreferencesProvider'

describe('OD-4 whisper model recovery presentation', () => {
  it('uses the fixed preparing copy during automatic download and exposes no manual action yet', () => {
    const presentation = whisperModelPresentation({ kind: 'downloading', resumedBytes: 0 })
    expect(presentation).toEqual({
      message: '音声認識の準備中です。録音は開始できます。',
      recovery: null
    })
  })

  it('exposes model_missing and a manual acquisition action only after automatic failure', async () => {
    const retry = vi.fn().mockResolvedValue(undefined)
    const presentation = whisperModelPresentation({ kind: 'failed', reason: 'http_error' })
    render(<SttRecoveryBanner presentation={presentation} onRetry={retry} />)

    expect(screen.getByRole('alert')).toHaveTextContent('音声認識モデルを自動取得できませんでした')
    expect(screen.getByRole('alert')).toHaveAttribute('data-reason', 'model_missing')
    await userEvent.click(screen.getByRole('button', { name: 'モデル取得を再試行' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('does not render a failure action for ready or initial idle state', () => {
    const retry = vi.fn()
    const view = render(
      <SttRecoveryBanner presentation={whisperModelPresentation({ kind: 'ready' })} onRetry={retry} />
    )
    expect(screen.queryByRole('button')).toBeNull()
    view.rerender(
      <SttRecoveryBanner presentation={whisperModelPresentation({ kind: 'idle' })} onRetry={retry} />
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('keeps download preparation visible when unrelated status messages arrive later', () => {
    window.cockpit = {
      on: vi.fn(() => () => {}),
      languagePreferencesSnapshot: vi.fn().mockResolvedValue({
        ok: true,
        snapshot: {
          hydration: 'ready',
          preferences: {
            schemaVersion: 2,
            revision: 1,
            selfLanguage: 'ja',
            otherLanguage: 'en',
            selfLanguageSource: 'system',
            v1MtimeAtMigration: null
          },
          selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
          pending: false,
          issue: 'none'
        }
      }),
      languagePreferencesCommand: vi.fn()
    } as never
    render(
      <LanguagePreferencesProvider>
        <HeaderBar
          status={{
            listening: false,
            sttEngine: '-',
            sttReady: false,
            translatorReady: false,
            processingMode: 'local',
            message: '翻訳エンジンを切替中…',
            whisperModelState: { kind: 'downloading', resumedBytes: 123 }
          }}
          speakPhase="idle"
          sidebarVisible
          rightVisible
          onToggleSidebar={vi.fn()}
          onToggleRight={vi.fn()}
          onOpenMenu={vi.fn()}
          onToggleListen={vi.fn()}
          onToggleLive={vi.fn()}
          onOpenSettings={vi.fn()}
          onOpenApiSettings={vi.fn()}
          onOpenBilling={vi.fn()}
          onRetryWhisperModel={vi.fn()}
          billingBadge={{ label: '料金と利用状況', accessibleName: '料金と利用状況', tone: 'neutral' }}
        />
      </LanguagePreferencesProvider>
    )
    expect(screen.getByRole('status')).toHaveTextContent('音声認識の準備中')
    expect(screen.queryByText('翻訳エンジンを切替中…')).toBeNull()
  })
})
