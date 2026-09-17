import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import type { AppStatus } from '@shared/types'
import {
  localProcessing,
  meetingScope,
  type MeetingProcessingState
} from '@shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  degradeBoost,
  readyBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'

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
  onNewNote: vi.fn(),
  onToggleSimultaneous: vi.fn(),
  onOpenIssue: vi.fn(),
  onOpenSettings: vi.fn(),
  onOpenBilling: vi.fn(),
  billingBadge: { label: '料金', accessibleName: '料金', tone: 'neutral' as const }
}

describe('ヘッダーの高性能モード', () => {
  it('初回確認は自動で進み、判定後はクリック前に必要な操作を示す', () => {
    const onTogglePerformance = vi.fn()
    const { rerender } = render(<HeaderBar {...props}
      status={status(localProcessing({ kind: 'checking' }))} onTogglePerformance={onTogglePerformance} />)
    expect(screen.getByRole('button', { name: 'クラウド' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '● 開始' })).toBeEnabled()
    expect(screen.queryByText(/押したとき/)).toBeNull()
    rerender(<HeaderBar {...props} status={status(localProcessing({
      kind: 'action_required', action: 'configure_provider'
    }))} onTogglePerformance={onTogglePerformance} />)
    expect(screen.getByRole('status', { name: "クラウドを使えない理由" })).toHaveTextContent('APIキーが未設定です')
    expect(screen.getByRole('button', { name: '設定を開く' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'クラウド' })).toHaveTextContent('同時通訳も')
    expect(onTogglePerformance).not.toHaveBeenCalled()
  })

  it('開始操作の近くから直接、会議単位で切り替えられる', async () => {
    const onTogglePerformance = vi.fn()
    const user = userEvent.setup()
    render(<HeaderBar {...props} status={status(localProcessing(boostEntry))} onTogglePerformance={onTogglePerformance} />)

    const button = screen.getByRole('button', { name: 'クラウド' })
    expect(button).toHaveAttribute('aria-pressed', 'false')
    expect(button).toHaveTextContent('同時通訳も')
    await user.click(button)
    expect(onTogglePerformance).toHaveBeenCalledOnce()
  })

  it('AP-97: 縮退中の理由ボタンはラベルの action(再接続)を渡し、Boost OFF の分岐へ落ちない', async () => {
    const onTogglePerformance = vi.fn()
    const onBoostReasonAction = vi.fn()
    const user = userEvent.setup()
    const degraded = {
      kind: 'boost_degraded', scope: { generation: 1, meetingId: 'm' }, meeting: 'active',
      reason: 'provider_unavailable', recovery: 'after_user_action', intentId: 'i', simultaneous: 'off',
      lanes: { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' }
    } as unknown as ReturnType<typeof localProcessing>
    render(<HeaderBar {...props} status={status(degraded)} onTogglePerformance={onTogglePerformance} onBoostReasonAction={onBoostReasonAction} />)
    expect(screen.getByRole('status', { name: 'クラウドを使えない理由' })).toHaveTextContent('クラウド処理を利用できません')
    await user.click(screen.getByRole('button', { name: '再接続' }))
    expect(onBoostReasonAction).toHaveBeenCalledWith('retry')
    expect(onTogglePerformance).not.toHaveBeenCalled()
  })

  it('使用中は利用枠を消費している状態を明示する', () => {
    render(<HeaderBar {...props} status={status(boostActiveState())} onTogglePerformance={vi.fn()} />)

    const button = screen.getByRole('button', { name: 'クラウド' })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveTextContent('クラウド')
    expect(button).toHaveTextContent('利用枠を使用中')
  })

  it("回線断でも選択済みCloudをOFFに見せず解除操作を保つ", () => {
    const degraded = degradeBoost(boostActiveState(), 'connection_failed')
    render(<HeaderBar
      {...props}
      status={status(degraded)}
      onTogglePerformance={vi.fn()}
    />)
    const button = screen.getByRole('button', { name: 'クラウド' })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('status', { name: "クラウドを使えない理由" })).toHaveTextContent('接続を確認しています')
    expect(screen.getByText("クラウド一時停止・クラウド処理停止・ローカルで継続中")).toBeVisible()
    expect(screen.getByRole('switch', { name: '同時通訳' })).toBeDisabled()
  })

  it("クラウド中だけ同時通訳を独立した送出トグルとして表示する", async () => {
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

describe("S66-1 Cloud不可理由はCloudの隣に常時、一文+一actionで出る", () => {
  const blocked = (entry: Parameters<typeof localProcessing>[0]): MeetingProcessingState => localProcessing(entry)

  it("APIキー未設定は理由と「設定を開く」を出し、actionはCloud押下と同じ経路へ流れる", async () => {
    const onTogglePerformance = vi.fn()
    const user = userEvent.setup()
    render(<HeaderBar
      {...props}
      status={status(blocked({ kind: 'action_required', action: 'configure_provider' }))}
      onTogglePerformance={onTogglePerformance}
    />)
    const reason = screen.getByRole('status', { name: "クラウドを使えない理由" })
    expect(reason).toHaveTextContent('APIキーが未設定です')
    expect(reason).toHaveAttribute('data-boost-blocker', 'entry:provider_credential_missing')
    await user.click(within(reason).getByRole('button', { name: '設定を開く' }))
    expect(onTogglePerformance).toHaveBeenCalledOnce()
  })

  it('未ログイン・利用枠なし・オフラインはそれぞれ別の理由とactionになる', () => {
    const cases: Array<[Parameters<typeof localProcessing>[0], string, string]> = [
      [{ kind: 'action_required', action: 'login' }, 'entry:signed_out', 'ログイン'],
      [{ kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }, 'entry:no_allowance', '利用時間を追加'],
      [{ kind: 'unavailable', reason: 'offline', retry: 'bounded' }, 'entry:offline', '再確認']
    ]
    for (const [entry, blocker, actionLabel] of cases) {
      const { unmount } = render(<HeaderBar {...props} status={status(blocked(entry))} onTogglePerformance={vi.fn()} />)
      const reason = screen.getByRole('status', { name: "クラウドを使えない理由" })
      expect(reason).toHaveAttribute('data-boost-blocker', blocker)
      expect(within(reason).getByRole('button', { name: actionLabel })).toBeVisible()
      unmount()
    }
  })

  it('入場後の縮退も同じ場所へ理由を出す(STT縮退はこの会議中は再入場不可)', () => {
    const degraded = degradeBoost(boostActiveState(), 'stt_forced_local')
    render(<HeaderBar {...props} status={status(degraded)} onTogglePerformance={vi.fn()} />)
    const reason = screen.getByRole('status', { name: "クラウドを使えない理由" })
    expect(reason).toHaveAttribute('data-boost-blocker', 'degraded:stt_forced_local')
    expect(reason).toHaveTextContent('クラウド文字起こしをこの会議では停止しました')
  })

  it('利用可能・準備済み・稼働中では理由を出さない', () => {
    for (const state of [localProcessing(boostEntry), boostReadyState(), boostActiveState()]) {
      const { unmount } = render(<HeaderBar {...props} status={status(state)} onTogglePerformance={vi.fn()} />)
      expect(screen.queryByRole('status', { name: "クラウドを使えない理由" })).toBeNull()
      unmount()
    }
  })
})

describe('S72-6: ノートの再開と「新しいノート」', () => {
  const note = { stamp: 'meeting-20260915-130613', meetingId: 'note-1', startedAtMs: 0, runs: 1 }
  it('停止中に開いているノートがあれば「再開」と「新しいノート」を出し、ノートが無ければ「開始」だけを出す', async () => {
    const onNewNote = vi.fn()
    const { rerender } = render(<HeaderBar {...props} status={{ ...status(localProcessing(boostEntry)), note: null }} onNewNote={onNewNote} onTogglePerformance={vi.fn()} />)
    expect(screen.getByRole('button', { name: '● 開始' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新しいノート' })).toBeNull()

    rerender(<HeaderBar {...props} status={{ ...status(localProcessing(boostEntry)), note }} onNewNote={onNewNote} onTogglePerformance={vi.fn()} />)
    expect(screen.getByRole('button', { name: '● 再開' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '新しいノート' }))
    expect(onNewNote).toHaveBeenCalledOnce()

    // Listen中は「停止」だけ(新しいノートは…メニューとサイドバー)
    rerender(<HeaderBar {...props} status={{ ...status(localProcessing(boostEntry)), listening: true, note }} onNewNote={onNewNote} onTogglePerformance={vi.fn()} />)
    expect(screen.getByRole('button', { name: '■ 停止' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新しいノート' })).toBeNull()
  })
})
