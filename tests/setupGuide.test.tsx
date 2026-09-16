import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SetupGuideModal } from '../src/renderer/src/components/SetupGuideModal'
import type { AppStatus } from '../src/shared/types'
import {
  localProcessing,
  meetingScope
} from '../src/shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  readyBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const boostEntry = {
  kind: 'ready' as const,
  proofRevision: 'entry-1',
  checkedAt: '2026-09-04T00:00:00.000Z'
}

const cloudStatus: AppStatus = {
  listening: false,
  sttEngine: 'local whisper.cpp (large-v3-turbo, Metal)',
  sttReady: false,
  translatorReady: true,
  processingState: activateBoost(startBoost(
    readyBoost(beginBoostAdmission(localProcessing(boostEntry), 'checking', 'intent-1'), proof),
    proof,
    meetingScope(1, 'meeting-1')
  )),
  virtualMicLabel: 'NinjaMic 16ch'
}

describe('S6-7 / S32 音声セットアップ表示', () => {
  it('クラウド待機中はOpenAI Realtimeを主経路と表示し、Whisperをフォールバックと説明する', () => {
    render(<SetupGuideModal status={cloudStatus} onClose={vi.fn()} />)

    expect(screen.getByText(/Apple SpeechAnalyzer/)).toBeVisible()
    expect(screen.queryByText(/Whisper/)).toBeNull()
    expect(screen.queryByText(/Whisper\(音声認識\)/)).toBeNull()
  })

  it('長い説明だけをスクロールし、診断と閉じる操作を固定フッターに保つ', () => {
    const { container } = render(<SetupGuideModal status={cloudStatus} onClose={vi.fn()} />)
    const modal = container.querySelector('.modal')
    const scroll = container.querySelector('.modal-scroll-content')
    const actions = container.querySelector('.modal-actions')

    expect(modal).toBeTruthy()
    expect(scroll).toBeTruthy()
    expect(actions).toBeTruthy()
    expect(modal?.children[1]).toBe(scroll)
    expect(modal?.lastElementChild).toBe(actions)
    expect(scroll?.contains(screen.getByRole('button', { name: '閉じる' }))).toBe(false)
    expect(actions).toContainElement(screen.getByRole('button', { name: '閉じる' }))
    expect(actions).toContainElement(screen.getByRole('button', { name: 'AI音声経路を自己診断' }))
  })

  it('モーダルとしてフォーカスを受け、Escapeで閉じる', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<SetupGuideModal status={cloudStatus} onClose={onClose} />)

    const dialog = screen.getByRole('dialog', { name: '音声セットアップ' })
    const title = screen.getByRole('heading', { name: '音声セットアップ' })
    expect(dialog).toBeVisible()
    expect(title).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('見出しからのTabとShift+Tabをダイアログ内へ閉じ込める', async () => {
    const user = userEvent.setup()
    render(<SetupGuideModal status={cloudStatus} onClose={vi.fn()} />)

    const title = screen.getByRole('heading', { name: '音声セットアップ' })
    expect(title).toHaveFocus()
    await user.tab({ shift: true })
    expect(screen.getByRole('button', { name: '再チェック' })).toHaveFocus()

    title.focus()
    await user.tab()
    expect(screen.getByRole('button', { name: '閉じる' })).toHaveFocus()
  })

  it('ローカル音声認識の初回データ準備を隠さない', () => {
    render(<SetupGuideModal status={cloudStatus} onClose={vi.fn()} />)
    expect(screen.getByText(/音声認識データは初回に自動準備/u)).toBeVisible()
    expect(screen.queryByText(/追加ダウンロード不要/u)).toBeNull()
  })
})
