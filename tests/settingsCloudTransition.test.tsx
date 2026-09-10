import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings } from '@shared/types'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => <div>言語設定本体</div>
}))

vi.mock('@edition/renderer', () => ({
  EditionCredentialSettings: () => <div>アカウント設定本体</div>
}))

import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

function safe(processingMode: 'cloud' | 'local' = 'local'): SafeSettings {
  const { openaiApiKey: _secret, ...rest } = DEFAULT_SETTINGS
  return { ...rest, processingMode, hasOpenaiKey: false }
}

function renderSettings(saveSettings = vi.fn(async (patch) => ({ ...safe(), ...patch }))) {
  Object.defineProperty(window, 'cockpit', {
    configurable: true,
    value: {
      getSettings: vi.fn().mockResolvedValue(safe()),
      saveSettings,
      chooseMinutesFolder: vi.fn(),
      openPrivacySettings: vi.fn()
    }
  })
  render(
    <SettingsModal
      deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
      onClose={() => undefined}
      onOpenBilling={() => undefined}
    />
  )
  return saveSettings
}

describe('再設計した設定画面', () => {
  it('Settingsを永続設定に限定し、会議ごとの処理モード説明を置かない', async () => {
    renderSettings()

    expect(await screen.findByRole('heading', { name: '設定' })).toBeVisible()
    expect(screen.queryByRole('radio')).toBeNull()
    expect(screen.queryByText(/日常の会議は端末内/u)).toBeNull()
    expect(screen.queryByText(/ヘッダーで明示的にオン/u)).toBeNull()
    expect(screen.queryByText(/クラウド利用枠を使いません/u)).toBeNull()
    expect(screen.queryByText(/契約の込み枠またはプリペイド/u)).toBeNull()
    expect(screen.queryByText(/初回に音声認識データを自動準備/u)).toBeNull()
    expect(screen.getByRole('combobox', { name: 'アプリの表示言語' })).toBeVisible()
    const confirmation = screen.getByRole('checkbox', { name: /クラウド利用前に確認/u })
    expect(confirmation).toBeChecked()
    expect(screen.queryByText('自動保存')).toBeNull()
    expect(screen.queryByText(/正式版|ベータ|フォールバック/u)).toBeNull()
  })

  it("クラウド確認を省略しても設定から戻せる", async () => {
    const user = userEvent.setup()
    const saveSettings = renderSettings()

    const confirmation = await screen.findByRole('checkbox', { name: /クラウド利用前に確認/u })
    await user.click(confirmation)
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ confirmBeforeBoost: false }))
  })

  it('安定したカテゴリで整理し、言語やアカウントを一画面の長い列にしない', async () => {
    const user = userEvent.setup()
    renderSettings()

    await screen.findByRole('heading', { name: '設定' })
    for (const name of ['一般', '言語', '会議', 'ショートカット', '音声', '保存とプライバシー', 'アカウント']) {
      expect(screen.getByRole('button', { name })).toBeVisible()
    }
    expect(screen.queryByText('言語設定本体')).toBeNull()
    await user.click(screen.getByRole('button', { name: '言語' }))
    expect(screen.getByText('言語設定本体')).toBeVisible()
    expect(screen.queryByText('アカウント設定本体')).toBeNull()
  })

  it('変更を自動保存し、誤解を招く全体保存ボタンを置かない', async () => {
    const user = userEvent.setup()
    const saveSettings = renderSettings()

    await user.click(await screen.findByRole('checkbox', { name: /クラウド利用前に確認/u }))
    await waitFor(() => expect(saveSettings).toHaveBeenCalledWith({ confirmBeforeBoost: false }))
    expect(screen.queryByRole('button', { name: '保存', exact: true })).toBeNull()
    expect(await screen.findByText('保存済み')).toBeVisible()
  })

  it('ショートカットを独立して登録し、他アプリの割り当てを自動変更しない', async () => {
    const user = userEvent.setup()
    const save = renderSettings()
    const inspect = vi.fn()
    const snapshot = { bindings: { meeting: null, speak: null, cancel: null, captions: null }, availability: { meeting: 'disabled', speak: 'disabled', cancel: 'disabled', captions: 'disabled' }, launchAtLogin: false }
    const setShortcut = vi.fn().mockResolvedValue({ ok: true, snapshot })
    Object.assign(window.cockpit!, { inspectHotkeys: inspect, getShortcuts: async () => snapshot, setShortcut,
      beginShortcutCapture: async () => ({ token: 'settings' }), endShortcutCapture: async () => {}, on: () => () => {} })
    await user.click(await screen.findByRole('button', { name: '音声' }))
    expect(screen.queryByRole('combobox', { name: /通訳キー/u })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'ショートカット' }))
    await user.click(await screen.findByRole('button', { name: '会議の開始・停止を変更' }))
    await screen.findByText('キーを押してください。Escで中止します。')
    fireEvent.keyDown(window, { code: 'KeyK', key: 'k', metaKey: true })
    fireEvent.keyUp(window, { code: 'KeyK', key: 'k' })
    await user.click(await screen.findByRole('button', { name: '保存', exact: true }))
    await waitFor(() => expect(setShortcut).toHaveBeenCalledWith('meeting', { kind: 'key', code: 'KeyK', modifiers: ['command'] }))
    expect(inspect).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('初期フォーカスとEscape終了を備える', async () => {
    const onClose = vi.fn()
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: { getSettings: vi.fn().mockResolvedValue(safe()), saveSettings: vi.fn() }
    })
    const user = userEvent.setup()
    render(
      <SettingsModal
        deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
        onClose={onClose}
        onOpenBilling={() => undefined}
      />
    )

    const heading = await screen.findByRole('heading', { name: '設定' })
    await waitFor(() => expect(heading).toHaveFocus())
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('プログラムでフォーカスした見出しからもTabを設定内へ閉じ込める', async () => {
    const user = userEvent.setup()
    renderSettings()

    const heading = await screen.findByRole('heading', { name: '設定' })
    await waitFor(() => expect(heading).toHaveFocus())
    await user.tab({ shift: true })
    expect(screen.getByRole('checkbox', { name: /クラウド利用前に確認/u })).toHaveFocus()

    heading.focus()
    await user.tab()
    expect(screen.getByRole('button', { name: '設定を閉じる' })).toHaveFocus()
  })

  it('画面キャプチャ除外を保証と言わず、共有前確認を促す', async () => {
    const user = userEvent.setup()
    renderSettings()

    await user.click(await screen.findByRole('button', { name: '保存とプライバシー' }))
    expect(screen.getByText(/共有方法やアプリによっては映る場合/u)).toBeVisible()
    expect(screen.getByText(/共有開始前にプレビューで確認/u)).toBeVisible()
    expect(screen.queryByText(/ZoomやMeetの画面共有・録画からコクピットを保護/u)).toBeNull()
  })

  it('診断画面へ移る前に保留中の入力を保存する', async () => {
    const user = userEvent.setup()
    const onOpenGuide = vi.fn()
    const saveSettings = vi.fn(async (patch) => ({ ...safe(), ...patch }))
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: {
        getSettings: vi.fn().mockResolvedValue(safe()),
        saveSettings,
        chooseMinutesFolder: vi.fn(),
        openPrivacySettings: vi.fn()
      }
    })
    render(
      <SettingsModal
        deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
        onClose={() => undefined}
        onOpenGuide={onOpenGuide}
        onOpenBilling={() => undefined}
      />
    )

    await user.click(await screen.findByRole('button', { name: '会議' }))
    await user.type(screen.getByRole('textbox', { name: /議題/u }), '重要商談')
    await user.click(screen.getByRole('button', { name: '音声' }))
    await user.click(screen.getByRole('button', { name: '音声セットアップを診断…' }))

    await waitFor(() => expect(saveSettings).toHaveBeenCalled())
    expect(onOpenGuide).toHaveBeenCalledOnce()
    expect(saveSettings.mock.invocationCallOrder[0]).toBeLessThan(onOpenGuide.mock.invocationCallOrder[0])
  })

  it('自動保存失敗をその場で再試行でき、保存後に閉じられる', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const saveSettings = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementation(async (patch) => ({ ...safe(), ...patch }))
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: { getSettings: vi.fn().mockResolvedValue(safe()), saveSettings }
    })
    render(
      <SettingsModal
        deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
        onClose={onClose}
        onOpenBilling={() => undefined}
      />
    )

    await user.click(await screen.findByRole('checkbox', { name: /クラウド利用前に確認/u }))
    expect(await screen.findByText(/保存できませんでした/u)).toBeVisible()
    await user.click(screen.getByRole('button', { name: '保存を再試行' }))
    expect(await screen.findByText('保存済み')).toBeVisible()
    expect(saveSettings.mock.calls[1][0]).toEqual({ confirmBeforeBoost: false })
    await user.click(screen.getByRole('button', { name: '設定を閉じる' }))

    await waitFor(() => expect(saveSettings).toHaveBeenCalledTimes(2))
    expect(onClose).toHaveBeenCalledOnce()
  })
})
