import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import type { AppStatus } from '@shared/types'
import type { InterpreterPathView } from '@shared/interpreterPath'
import { localProcessing, meetingScope } from '@shared/processingState'
import { activateBoost, beginBoostAdmission, readyBoost, startBoost } from './helpers/legacyProcessingTransitions'

vi.mock('../src/renderer/src/components/language/HeaderLanguageControls', () => ({
  HeaderLanguageControls: () => <div>languages</div>
}))
vi.mock('@edition/renderer', () => ({
  EditionHeaderStatus: () => null,
  SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE: false,
  SHOW_SHARED_BILLING_BADGE: false
}))

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const entry = { kind: 'ready' as const, proofRevision: 'entry-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const liveStatus = (): AppStatus => ({
  listening: true,
  sttEngine: 'test',
  sttReady: true,
  translatorReady: true,
  processingState: activateBoost(startBoost(
    readyBoost(beginBoostAdmission(localProcessing(entry), 'checking', 'intent-1'), proof), proof, meetingScope(1, 'meeting-1')
  ))
})

const props = {
  ticketLabel: null,
  sidebarVisible: true,
  rightVisible: true,
  onToggleSidebar: vi.fn(),
  onToggleRight: vi.fn(),
  onOpenMenu: vi.fn(),
  onToggleListen: vi.fn(),
  onNewNote: vi.fn(),
  onTogglePerformance: vi.fn(),
  onToggleSimultaneous: vi.fn(),
  onOpenIssue: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenBilling: vi.fn(),
  billingBadge: { label: '料金', accessibleName: '料金', tone: 'neutral' as const }
}

const renderLive = (interpreterPath?: InterpreterPathView) =>
  render(<HeaderBar {...props} status={liveStatus()} speakPhase="live" interpreterPath={interpreterPath} />)

describe('S6-14(v3)/AP-125 同時通訳スイッチは相手に届いているものを隠さない', () => {
  it('会議アプリが実マイクを読んでいる間は、ON のスイッチを赤にして、アプリ名と1操作を常に示す', () => {
    renderLive({ state: 'raw_mic', apps: ['Microsoft Teams'] })
    const toggle = screen.getByRole('switch', { name: '同時通訳' })
    expect(toggle).toBeChecked()
    expect(toggle.closest('label')).toHaveClass('is-leaking')
    expect(toggle.closest('label')).not.toHaveClass('is-active')
    const reason = screen.getByRole('alert', { name: '相手に届いているもの' })
    expect(reason).toHaveTextContent('「Microsoft Teams」が実マイクを直接読んでいます')
    expect(reason).toHaveTextContent('システムと同一')
  })

  it('誰も仮想マイクを読んでいない間は注意色にして、AI 訳が届かないことを示す', () => {
    renderLive({ state: 'no_reader', apps: [] })
    expect(screen.getByRole('switch', { name: '同時通訳' }).closest('label')).toHaveClass('is-unheard')
    expect(screen.getByRole('alert', { name: '相手に届いているもの' })).toHaveTextContent('仮想マイクを読んでいません')
  })

  it('確認できたときだけ緑(is-active)にし、理由は出さない', () => {
    renderLive({ state: 'ok', apps: ['Zoom'] })
    expect(screen.getByRole('switch', { name: '同時通訳' }).closest('label')).toHaveClass('is-active')
    expect(screen.queryByRole('alert', { name: '相手に届いているもの' })).toBeNull()
  })

  it('観測前(path 無し)は従来どおりの ON 表示で、理由は出さない', () => {
    renderLive(undefined)
    expect(screen.getByRole('switch', { name: '同時通訳' }).closest('label')).toHaveClass('is-active')
    expect(screen.queryByRole('alert', { name: '相手に届いているもの' })).toBeNull()
  })
})
