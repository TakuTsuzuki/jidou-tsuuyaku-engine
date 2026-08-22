import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { HeaderLanguageControls } from '../src/renderer/src/components/language/HeaderLanguageControls'
import { catalogFixture } from './fixtures/languageCatalog'

const profile = {
  schemaVersion: 1 as const,
  status: 'complete' as const,
  ...catalogFixture.identity,
  primaryLanguage: 'ja' as const,
  enabledLanguages: ['zh-Hans', 'en', 'ja', 'ko'] as const,
  defaultMeetingLanguage: 'en' as const,
  preferredMode: 'listen' as const
}

describe('Header language pair controls', () => {
  it('shows meeting then my language and sends one atomic command with the current mode', async () => {
    const user = userEvent.setup()
    const apply = vi.fn().mockResolvedValue(undefined)
    render(
      <HeaderLanguageControls
        catalog={catalogFixture}
        profile={profile}
        current={{ myLanguage: 'ja', meetingLanguage: 'en', mode: 'listen' }}
        pending={null}
        expectedSnapshotRevision={4}
        onApply={apply}
      />
    )

    expect(screen.getAllByRole('combobox')).toEqual([
      screen.getByLabelText('相手の言語'),
      screen.getByLabelText('自分の言語')
    ])
    expect(screen.queryByRole('button', { name: /日本語.*英語/u })).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText('聞く')).toBeNull()
    expect(screen.queryByText(/使い方/u)).toBeNull()

    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ko')
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1))
    expect(apply).toHaveBeenCalledWith({
      myLanguage: 'ja',
      meetingLanguage: 'ko',
      mode: 'listen',
      expectedSnapshotRevision: 4
    })
  })

  it('disables same-language options and displays the disabled pending pair', () => {
    const apply = vi.fn()
    const view = render(
      <HeaderLanguageControls
        catalog={catalogFixture}
        profile={profile}
        current={{ myLanguage: 'ja', meetingLanguage: 'en', mode: 'listen' }}
        pending={null}
        expectedSnapshotRevision={0}
        onApply={apply}
      />
    )
    expect(within(screen.getByLabelText('相手の言語')).getByRole('option', { name: '日本語' })).toBeDisabled()
    expect(within(screen.getByLabelText('自分の言語')).getByRole('option', { name: '英語' })).toBeDisabled()

    view.rerender(
      <HeaderLanguageControls
        catalog={catalogFixture}
        profile={profile}
        current={{ myLanguage: 'ja', meetingLanguage: 'en', mode: 'listen' }}
        pending={{ myLanguage: 'ja', meetingLanguage: 'ko', mode: 'listen' }}
        statusMessage="言語と機能を切り替えています。"
        expectedSnapshotRevision={0}
        onApply={apply}
      />
    )
    expect(screen.getByLabelText('相手の言語')).toHaveValue('ko')
    expect(screen.getByLabelText('自分の言語')).toHaveValue('ja')
    expect(screen.getByLabelText('相手の言語')).toBeDisabled()
    expect(screen.getByLabelText('自分の言語')).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('言語と機能を切り替えています。')
    expect(apply).not.toHaveBeenCalled()
  })

  it('rolls values back after failure and permits an immediate retry', async () => {
    const user = userEvent.setup()
    const apply = vi.fn()
      .mockRejectedValueOnce(new Error('stale_snapshot'))
      .mockResolvedValueOnce(undefined)
    render(
      <HeaderLanguageControls
        catalog={catalogFixture}
        profile={profile}
        current={{ myLanguage: 'ja', meetingLanguage: 'en', mode: 'listen' }}
        pending={null}
        expectedSnapshotRevision={7}
        onApply={apply}
      />
    )

    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ko')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('元の言語設定に戻しました'))
    expect(screen.getByLabelText('相手の言語')).toHaveValue('en')
    expect(screen.getByLabelText('自分の言語')).toHaveValue('ja')
    expect(screen.getByLabelText('相手の言語')).not.toBeDisabled()

    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ko')
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2))
  })
})
