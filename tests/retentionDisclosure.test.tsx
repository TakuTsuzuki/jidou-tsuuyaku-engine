import { render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import {
  AUDIO_RETENTION_MAX_TOTAL_BYTES,
  LOCAL_MEETING_RETENTION_DISCLOSURE_JA,
  formatAudioBytes
} from '../src/shared/retention'

vi.mock('../src/renderer/src/components/language/HeaderLanguageControls', () => ({
  HeaderLanguageControls: () => null
}))

const noop = vi.fn()

function renderHeader(recordingEnabled: boolean): void {
  render(<HeaderBar
    status={{
      listening: true,
      recordingEnabled,
      sttEngine: 'test',
      sttReady: true,
      translatorReady: true,
      processingMode: 'local'
    }}
    speakPhase="idle"
    sidebarVisible
    rightVisible
    onToggleSidebar={noop}
    onToggleRight={noop}
    onOpenMenu={noop}
    onToggleListen={noop}
    onToggleRecording={noop}
    onToggleLive={noop}
    onOpenSettings={noop}
    onOpenBilling={noop}
    billingBadge={{ label: '残高', accessibleName: '残高', tone: 'neutral' }}
  />)
}

describe('S2 local retention disclosure', () => {
  it('8GBをmachine ownerから導き、値が漂流したらREDになる', () => {
    expect(AUDIO_RETENTION_MAX_TOTAL_BYTES).toBe(8 * 1024 * 1024 * 1024)
    expect(formatAudioBytes(AUDIO_RETENTION_MAX_TOTAL_BYTES)).toBe('8GB')
    expect(LOCAL_MEETING_RETENTION_DISCLOSURE_JA).toContain('8GB')
  })

  it.each([false, true])('録音=%sのactive copyが音声自動削除と文字保持を正確に示す', (recordingEnabled) => {
    renderHeader(recordingEnabled)
    const recording = screen.getByRole('switch', { name: '音声を保存' })
    const title = recording.getAttribute('title') ?? ''
    expect(title).toContain(LOCAL_MEETING_RETENTION_DISCLOSURE_JA)
    expect(title).toContain('古い未保護のWAV')
    expect(title).toContain('完全に削除')
    expect(title).toContain('会議を削除するまで保持')
    expect(within(recording).getByText('音声を保存')).toBeVisible()
    expect(within(recording).queryByText(/^(?:ON|OFF)$/u)).toBeNull()

    const simultaneous = screen.getByRole('switch', { name: '同時通訳' })
    expect(within(simultaneous).queryByText(/^(?:ON|OFF)$/u)).toBeNull()
    expect(screen.getByRole('button', { name: '設定' }).querySelector('svg')).not.toBeNull()
  })
})
