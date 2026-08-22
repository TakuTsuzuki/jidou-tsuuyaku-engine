import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SetupGuideModal } from '../src/renderer/src/components/SetupGuideModal'
import type { AppStatus } from '../src/shared/types'

const cloudStatus: AppStatus = {
  listening: false,
  sttEngine: 'local whisper.cpp (large-v3-turbo, Metal)',
  sttReady: false,
  translatorReady: true,
  processingMode: 'cloud',
  cloudActive: true,
  virtualMicLabel: 'NinjaMic 16ch'
}

describe('S6-7 / S32 音声セットアップ表示', () => {
  it('クラウド待機中はOpenAI Realtimeを主経路と表示し、Whisperをフォールバックと説明する', () => {
    render(<SetupGuideModal status={cloudStatus} onClose={vi.fn()} />)

    expect(screen.getByText(/OpenAI Realtime transcription/)).toBeVisible()
    expect(screen.getByText(/接続できない場合のみローカルWhisper/)).toBeVisible()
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
})
