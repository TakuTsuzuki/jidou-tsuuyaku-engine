import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type SafeSettings } from '@shared/types'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => null
}))

import { SettingsModal } from '../src/renderer/src/components/SettingsModal'

function safe(processingMode: 'cloud' | 'local', hasOpenaiKey: boolean): SafeSettings {
  const { openaiApiKey: _secret, ...rest } = DEFAULT_SETTINGS
  return { ...rest, processingMode, hasOpenaiKey }
}

describe('設定画面のクラウド切替応答順', () => {
  it('古いローカル保存応答が後着しても、APIキー保存後のクラウド表示を巻き戻さない', async () => {
    let resolveLocal!: (value: SafeSettings) => void
    const localSave = new Promise<SafeSettings>((resolve) => { resolveLocal = resolve })
    const saveSettings = vi
      .fn()
      .mockReturnValueOnce(localSave)
      .mockResolvedValueOnce(safe('cloud', true))
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: {
        getSettings: vi.fn().mockResolvedValue(safe('cloud', false)),
        saveSettings
      }
    })
    const user = userEvent.setup()
    render(
      <SettingsModal
        deviceInfo={{ activeMicLabel: null, systemMicLabel: null, virtualMicLabel: null }}
        onClose={() => undefined}
        onOpenBilling={() => undefined}
      />
    )

    await user.click(await screen.findByRole('radio', { name: /^ローカル/u }))
    await user.type(screen.getByLabelText(/OpenAI/u), 'sk-test')
    await user.click(screen.getByRole('button', { name: '保存', exact: true }))
    expect(await screen.findByRole('radio', { name: /^クラウド/u })).toBeChecked()

    await act(async () => {
      resolveLocal(safe('local', false))
      await localSave
    })

    expect(screen.getByRole('radio', { name: /^クラウド/u })).toBeChecked()
    expect(saveSettings).toHaveBeenNthCalledWith(2, { openaiApiKey: 'sk-test' })
  })
})
