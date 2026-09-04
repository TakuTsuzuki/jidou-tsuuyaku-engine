import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import type { AppStatus } from '@shared/types'
import {
  activateBoost,
  beginBoostAdmission,
  degradeBoost,
  localProcessing,
  meetingScope,
  readyBoost,
  startBoost,
  type MeetingProcessingState
} from '@shared/processingState'

vi.mock('../src/renderer/src/components/language/HeaderLanguageControls', () => ({
  HeaderLanguageControls: () => <div>languages</div>
}))
vi.mock('@edition/renderer', () => ({
  EditionHeaderStatus: () => null,
  SHOW_GENERIC_CLOUD_DIAGNOSTIC_BADGE: false,
  SHOW_SHARED_BILLING_BADGE: false
}))

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const boostEntry = {
  kind: 'ready' as const,
  proofRevision: 'entry-1',
  checkedAt: '2026-09-04T00:00:00.000Z'
}
const boostReadyState = (): MeetingProcessingState => readyBoost(
  beginBoostAdmission(localProcessing(boostEntry), 'checking', 'intent-1'),
  proof
)
const boostActiveState = (): MeetingProcessingState => activateBoost(
  startBoost(boostReadyState(), proof, meetingScope(1, 'meeting-1'))
)

const status = (processingState: MeetingProcessingState): AppStatus => ({
  listening: false,
  sttEngine: 'test',
  sttReady: true,
  translatorReady: true,
  processingState
})

const props = {
  speakPhase: 'idle' as const,
  sidebarVisible: true,
  rightVisible: true,
  onToggleSidebar: vi.fn(),
  onToggleRight: vi.fn(),
  onOpenMenu: vi.fn(),
  onToggleListen: vi.fn(),
  onToggleSimultaneous: vi.fn(),
  onOpenIssue: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenBilling: vi.fn(),
  billingBadge: { label: '料金', accessibleName: '料金', tone: 'neutral' as const }
}

describe('ヘッダーの高性能モード', () => {
  it('開始操作の近くから直接、会議単位で切り替えられる', async () => {
    const onTogglePerformance = vi.fn()
    const user = userEvent.setup()
    render(<HeaderBar {...props} status={status(localProcessing(boostEntry))} onTogglePerformance={onTogglePerformance} />)

    const button = screen.getByRole('button', { name: 'ブーストの利用可否を確認する' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(button).toHaveTextContent('この会議だけ高性能クラウドを利用')
    await user.click(button)
    expect(onTogglePerformance).toHaveBeenCalledOnce()
  })

  it('使用中は利用枠を消費している状態を明示する', () => {
    render(<HeaderBar {...props} status={status(boostActiveState())} onTogglePerformance={vi.fn()} />)

    const button = screen.getByRole('button', { name: 'ブーストを解除して端末内処理へ戻す' })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveTextContent('ブースト')
    expect(button).toHaveTextContent('利用枠を使用中')
  })

  it('回線断でも選択済みBoostをOFFに見せず解除操作を保つ', () => {
    const degraded = degradeBoost(boostActiveState(), 'connection_failed')
    render(<HeaderBar
      {...props}
      status={status(degraded)}
      onTogglePerformance={vi.fn()}
    />)
    const button = screen.getByRole('button', { name: 'ブーストを解除して端末内処理へ戻す' })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveTextContent('接続を確認しています')
    expect(screen.getByText('ブースト一時停止・クラウド処理停止・ローカルで継続中')).toBeVisible()
    expect(screen.getByRole('switch', { name: '同時通訳' })).toBeDisabled()
  })

  it('ブースト中だけ同時通訳を独立した送出トグルとして表示する', async () => {
    const onToggleSimultaneous = vi.fn()
    const user = userEvent.setup()
    const { rerender } = render(
      <HeaderBar {...props} status={status(localProcessing(boostEntry))} onTogglePerformance={vi.fn()} onToggleSimultaneous={onToggleSimultaneous} />
    )

    expect(screen.queryByRole('switch', { name: '同時通訳' })).toBeNull()
    rerender(
      <HeaderBar
        {...props}
        status={{ ...status(boostActiveState()), listening: true }}
        onTogglePerformance={vi.fn()}
        onToggleSimultaneous={onToggleSimultaneous}
      />
    )
    const control = screen.getByRole('switch', { name: '同時通訳' })
    expect(control).not.toBeChecked()
    await user.click(control)
    expect(onToggleSimultaneous).toHaveBeenCalledOnce()

    rerender(
      <HeaderBar
        {...props}
        status={{ ...status(boostActiveState()), listening: true }}
        speakPhase="live"
        onTogglePerformance={vi.fn()}
        onToggleSimultaneous={onToggleSimultaneous}
      />
    )
    expect(screen.getByRole('switch', { name: '同時通訳' })).toBeChecked()
  })

  it('raw commandや絶対pathをHeaderへ出さず、短い問題入口だけを置く', async () => {
    const onOpenIssue = vi.fn()
    const user = userEvent.setup()
    render(<HeaderBar
      {...props}
      status={{
        ...status(localProcessing(boostEntry)),
        message: 'セットアップ未完了: NinjaMic diagnostics ABIを確認できません: Command failed: /Users/example/private/tool --secret',
        systemIssue: {
          code: 'audio-output-setup',
          messageId: 'audio-output-setup-failed'
        }
      }}
      onTogglePerformance={vi.fn()}
      onOpenIssue={onOpenIssue}
    />)

    expect(screen.queryByText(/Command failed|\/Users\/example|diagnostics ABI/u)).toBeNull()
    const issue = screen.getByRole('button', { name: '一部機能に問題があります。詳細を確認' })
    expect(issue).toHaveTextContent('問題があります')
    await user.click(issue)
    expect(onOpenIssue).toHaveBeenCalledOnce()
  })
})
