import { render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import {
  AUDIO_RETENTION_MAX_TOTAL_BYTES,
  localMeetingRetentionDisclosure,
  formatAudioBytes
} from '../src/shared/retention'
import { localProcessing } from '../src/shared/processingState'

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
      processingState: localProcessing({ kind: 'checking' })
    }}
    speakPhase="idle"
    sidebarVisible
    rightVisible
    onToggleSidebar={noop}
    onToggleRight={noop}
    onOpenMenu={noop}
    onToggleListen={noop}
    onTogglePerformance={noop}
    onNewNote={noop}
    onToggleSimultaneous={noop}
    onOpenIssue={noop}
    ticketLabel={null}
    onOpenSettings={noop}
    onOpenBilling={noop}
    billingBadge={{ label: '残高', accessibleName: '残高', tone: 'neutral' }}
  />)
}

describe('S2 local retention disclosure', () => {
  it('8GBをmachine ownerから導き、値が漂流したらREDになる', () => {
    expect(AUDIO_RETENTION_MAX_TOTAL_BYTES).toBe(8 * 1024 * 1024 * 1024)
    expect(formatAudioBytes(AUDIO_RETENTION_MAX_TOTAL_BYTES)).toBe('8GB')
    expect(localMeetingRetentionDisclosure('ja')).toContain('8GB')
  })

  it.each([false, true])('録音=%sでも常設switchを増やさず、overflow状態だけを正確に示す', (recordingEnabled) => {
    renderHeader(recordingEnabled)
    expect(screen.queryByRole('switch')).toBeNull()
    expect(screen.getByRole('button', { name: /その他の操作/u })).toHaveAttribute(
      'title',
      recordingEnabled ? 'その他の操作（音声保存中）' : 'その他の操作'
    )
    expect(screen.getByRole('button', { name: '設定' }).querySelector('svg')).not.toBeNull()
  })

  it('overflowから録音を有効化する直前に、相手の許可と保持条件を明示確認する', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const menu = readFileSync(join(__dirname, '../src/main/headerMenu.ts'), 'utf8')
    expect(menu).toContain("'会議音声を保存…'")
    expect(app).toContain('全参加者の同意がある会議だけ音声を保存してください。')
    expect(app).toContain('localMeetingRetentionDisclosure(uiLanguage.language)')
  })
})
