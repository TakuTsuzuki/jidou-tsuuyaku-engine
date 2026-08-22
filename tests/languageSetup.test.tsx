import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { createFreshLanguageDraft, type LanguageProfileV1 } from '../src/shared/languageProfile'
import { LanguageSetupRoute } from '../src/renderer/src/components/language/LanguageSetupRoute'
import { HeaderLanguageControls } from '../src/renderer/src/components/language/HeaderLanguageControls'
import { SettingsLanguageSection } from '../src/renderer/src/components/language/SettingsLanguageSection'
import { CapabilityMatrix } from '../src/renderer/src/components/language/CapabilityMatrix'
import { LanguageHydrationRoute } from '../src/renderer/src/components/language/LanguageHydrationRoute'
import { catalogFixture } from './fixtures/languageCatalog'

describe('T104 Phase C: shared language UI', () => {
  it('renders setup as an in-window main route, never a modal dialog', () => {
    render(
      <LanguageSetupRoute
        catalog={catalogFixture}
        initialDraft={createFreshLanguageDraft('ja-JP', catalogFixture)}
        onComplete={vi.fn()}
      />
    )
    expect(screen.getByRole('main', { name: '言語設定' })).toBeTruthy()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.querySelector('[aria-modal], [inert], .backdrop')).toBeNull()
    expect(screen.getByRole('heading', { name: '主に話す言語を選んでください' })).toBe(document.activeElement)
  })

  it('completes all three steps by keyboard and keeps the draft when going back', async () => {
    const user = userEvent.setup()
    const complete = vi.fn<(profile: LanguageProfileV1) => Promise<void>>().mockResolvedValue()
    render(
      <LanguageSetupRoute
        catalog={catalogFixture}
        initialDraft={createFreshLanguageDraft('ja-JP', catalogFixture)}
        onComplete={complete}
      />
    )
    await user.click(screen.getByRole('button', { name: '次へ' }))
    expect(screen.getByRole('checkbox', { name: /韓国語/ })).toBeChecked()
    await user.click(screen.getByRole('button', { name: '次へ' }))
    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ko')
    await user.selectOptions(screen.getByLabelText('会議開始時の機能'), 'simultaneous')
    await user.click(screen.getByRole('button', { name: '戻る' }))
    expect(screen.getByRole('checkbox', { name: /韓国語/ })).toBeChecked()
    await user.click(screen.getByRole('button', { name: '次へ' }))
    await user.click(screen.getByRole('button', { name: '設定を完了' }))
    expect(complete).toHaveBeenCalledTimes(1)
    expect(complete.mock.calls[0]?.[0]).toMatchObject({ primaryLanguage: 'ja', defaultMeetingLanguage: 'ko', preferredMode: 'simultaneous' })
  })

  it('starts Japanese fresh setup with four recommendations and supports Step 2 search, empty copy, and capability details', async () => {
    const user = userEvent.setup()
    render(
      <LanguageSetupRoute
        catalog={catalogFixture}
        initialDraft={createFreshLanguageDraft('ja-JP', catalogFixture)}
        onComplete={vi.fn()}
      />
    )
    await user.click(screen.getByRole('button', { name: '次へ' }))
    for (const name of [/日本語/, /英語/, /中国語/, /韓国語/]) {
      expect(screen.getByRole('checkbox', { name })).toBeChecked()
    }
    const search = screen.getByRole('searchbox', { name: '仕事や会話で使う言語を検索' })
    await user.type(search, 'Tagalog')
    expect(screen.getByText(/フィリピノ語/)).toBeTruthy()
    await user.clear(search)
    await user.type(search, 'not-a-language')
    expect(screen.getByText(/一致する言語はありません/)).toBeTruthy()
    await user.clear(search)
    const details = screen.getByRole('button', { name: /韓国語の利用可能な処理を表示/ })
    await user.click(details)
    expect(screen.getByRole('table', { name: '日本語と韓国語の利用可能な処理' })).toBeTruthy()
  })

  it('prevents completion when the selected pair and mode have no runnable path', () => {
    const unavailable = {
      ...catalogFixture,
      capabilities: catalogFixture.capabilities.filter(
        (row) => !(row.mode === 'simultaneous' && new Set([row.source, row.target]).has('en') && new Set([row.source, row.target]).has('ja'))
      )
    }
    const draft = {
      ...createFreshLanguageDraft('ja-JP', unavailable),
      defaultMeetingLanguage: 'en' as const,
      preferredMode: 'simultaneous' as const,
      confirmedThroughStep: 2 as const
    }
    render(<LanguageSetupRoute catalog={unavailable} initialDraft={draft} onComplete={vi.fn()} />)
    expect(screen.getByText('この言語と機能は現在利用できません。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '設定を完了' })).toBeDisabled()
  })

  it('shows validation, focuses the error summary, and prevents a duplicate pending save', async () => {
    const user = userEvent.setup()
    let resolveSave: (() => void) | undefined
    const complete = vi.fn(() => new Promise<void>((resolve) => { resolveSave = resolve }))
    render(<LanguageSetupRoute catalog={catalogFixture} initialDraft={createFreshLanguageDraft('ja-JP', catalogFixture)} onComplete={complete} />)
    await user.click(screen.getByRole('button', { name: '次へ' }))
    await user.click(screen.getByRole('button', { name: '次へ' }))
    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ja')
    await user.click(screen.getByRole('button', { name: '設定を完了' }))
    expect(screen.getByRole('alert')).toHaveFocus()
    expect(screen.getByLabelText('相手の言語')).toHaveAttribute('aria-describedby')
    await user.selectOptions(screen.getByLabelText('相手の言語'), 'en')
    await user.selectOptions(screen.getByLabelText('会議開始時の機能'), 'listen')
    await user.click(screen.getByRole('button', { name: '設定を完了' }))
    await user.click(screen.getByRole('button', { name: '保存中…' }))
    expect(complete).toHaveBeenCalledTimes(1)
    resolveSave?.()
  })

  it('shows meeting then my language and rolls back after a stale atomic change', async () => {
    const user = userEvent.setup()
    const apply = vi.fn().mockRejectedValue(new Error('stale_snapshot'))
    render(
      <HeaderLanguageControls
        catalog={catalogFixture}
        profile={{ schemaVersion: 1, status: 'complete', ...catalogFixture.identity, primaryLanguage: 'ja', enabledLanguages: ['zh-Hans', 'en', 'ja', 'ko'], defaultMeetingLanguage: 'en', preferredMode: 'listen' }}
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
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.selectOptions(screen.getByLabelText('相手の言語'), 'ko')
    expect(apply).toHaveBeenCalledWith({ myLanguage: 'ja', meetingLanguage: 'ko', mode: 'listen', expectedSnapshotRevision: 4 })
    expect(screen.getByRole('alert')).toHaveTextContent('元の言語設定に戻しました')
    expect(screen.getByLabelText('相手の言語')).toHaveValue('en')
  })

  it('prevents same-language header selections without opening a dialog', () => {
    const apply = vi.fn()
    const profile = { schemaVersion: 1 as const, status: 'complete' as const, ...catalogFixture.identity, primaryLanguage: 'ja', enabledLanguages: ['zh-Hans', 'en', 'ja', 'ko'], defaultMeetingLanguage: 'en', preferredMode: 'listen' as const }
    render(<HeaderLanguageControls catalog={catalogFixture} profile={profile} current={{ myLanguage: 'ja', meetingLanguage: 'en', mode: 'listen' }} pending={null} expectedSnapshotRevision={0} onApply={apply} />)
    expect(within(screen.getByLabelText('相手の言語')).getByRole('option', { name: '日本語' })).toBeDisabled()
    expect(within(screen.getByLabelText('自分の言語')).getByRole('option', { name: '英語' })).toBeDisabled()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(apply).not.toHaveBeenCalled()
  })

  it('provides searchable Settings fields without select-all and pair-relative truthful badges', async () => {
    const user = userEvent.setup()
    render(<SettingsLanguageSection catalog={catalogFixture} value={createFreshLanguageDraft('ja-JP', catalogFixture)} onChange={vi.fn()} />)
    expect(screen.queryByRole('button', { name: /すべて選択/ })).toBeNull()
    await user.type(screen.getByRole('searchbox', { name: '言語を検索' }), 'Tagalog')
    expect(screen.getAllByText(/フィリピノ語/).length).toBeGreaterThan(0)
    expect(screen.getByText('現在利用できません')).toBeTruthy()
  })

  it('gives capability matrices complete table semantics without focusable status cells', () => {
    render(<CapabilityMatrix source="ja" target="ko" catalog={catalogFixture} />)
    const table = screen.getByRole('table', { name: '日本語と韓国語の利用可能な処理' })
    expect(within(table).getByText('機能')).toHaveAttribute('scope', 'col')
    expect(within(table).getAllByRole('rowheader').length).toBeGreaterThan(0)
    expect(within(table).queryAllByRole('cell').every((cell) => cell.tabIndex === -1)).toBe(true)
    expect(within(table).getAllByText('✓ ビジネス品質確認済み').length).toBeGreaterThan(0)
  })

  it('renders identical shared roots for Personal and Commercial fixtures', () => {
    const props = { catalog: catalogFixture, initialDraft: createFreshLanguageDraft('ja-JP', catalogFixture), onComplete: vi.fn() }
    const personal = render(<div data-edition="personal"><LanguageSetupRoute {...props} /></div>)
    const personalRoot = personal.container.querySelector('[data-language-shared-root]')?.outerHTML
    personal.unmount()
    const commercial = render(<div data-edition="commercial"><LanguageSetupRoute {...props} /></div>)
    expect(commercial.container.querySelector('[data-language-shared-root]')?.outerHTML).toBe(personalRoot)
  })

  it('blocks Start while hydrating and offers a single retry action on read error', async () => {
    const user = userEvent.setup()
    const retry = vi.fn()
    const view = render(<LanguageHydrationRoute state={{ kind: 'loading' }} onRetry={retry} onUpdate={vi.fn()} onReset={vi.fn()} onExit={vi.fn()} />)
    expect(screen.getByRole('main')).toHaveAttribute('aria-busy', 'true')
    expect(screen.getByText('言語設定を読み込んでいます。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /開始/ })).toBeNull()
    view.rerender(<LanguageHydrationRoute state={{ kind: 'read_error' }} onRetry={retry} onUpdate={vi.fn()} onReset={vi.fn()} onExit={vi.fn()} />)
    expect(screen.getByRole('heading')).toHaveFocus()
    await user.click(screen.getByRole('button', { name: '再試行' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  it('separates corrupt reset from future-version update and never displays raw values', () => {
    const props = { onRetry: vi.fn(), onUpdate: vi.fn(), onReset: vi.fn(), onExit: vi.fn() }
    const view = render(<LanguageHydrationRoute state={{ kind: 'setup_progress_corrupt' }} {...props} />)
    expect(screen.getByText('未完了の言語設定を復元できませんでした。')).toBeTruthy()
    expect(screen.getByRole('button', { name: '最初から設定' })).toBeTruthy()
    expect(view.container.textContent).not.toContain('sha256')
    view.rerender(<LanguageHydrationRoute state={{ kind: 'setup_progress_future_version' }} {...props} />)
    expect(screen.getByText('この未完了の言語設定は新しいバージョンで作成されています。アプリを更新してください。')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'アプリを更新' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '最初から設定' })).toBeNull()
  })

  it('reports a typed unavailable updater without reloading or claiming success', async () => {
    const user = userEvent.setup()
    const update = vi.fn().mockResolvedValue({ kind: 'unavailable', reason: 'updater_not_configured' })
    render(
      <LanguageHydrationRoute
        state={{ kind: 'future_version' }}
        onRetry={vi.fn()}
        onUpdate={update}
        onReset={vi.fn()}
        onExit={vi.fn()}
      />
    )
    await user.click(screen.getByRole('button', { name: 'アプリを更新' }))
    expect(update).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('alert')).toHaveTextContent('自動更新はこのアプリでは利用できません')
    expect(screen.queryByText(/更新しました/)).toBeNull()
  })

  it('keeps the setup route open and focuses a main-owned checkpoint save error', () => {
    render(<LanguageSetupRoute catalog={catalogFixture} initialDraft={createFreshLanguageDraft('ja-JP', catalogFixture)} externalError="言語設定を保存できませんでした。入力内容は保持されています。もう一度お試しください。" onComplete={vi.fn()} />)
    expect(screen.getByRole('alert')).toHaveFocus()
    expect(screen.getByRole('main')).toBeTruthy()
  })
})
