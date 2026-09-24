import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  LanguagePreferencesCommand,
  LanguagePreferencesCommandResult,
  LanguagePreferencesSnapshot
} from '../src/shared/languagePreferences'
import {
  LanguagePreferencesProvider,
  useLanguagePreferences
} from '../src/renderer/src/language/LanguagePreferencesProvider'
import { localProcessing } from '@shared/processingState'
import { HeaderBar } from '../src/renderer/src/components/HeaderBar'
import { HeaderLanguageControls } from '../src/renderer/src/components/language/HeaderLanguageControls'
import { SettingsLanguageEditor } from '../src/renderer/src/components/language/SettingsLanguageEditor'
import { LanguagePreferenceNotices } from '../src/renderer/src/components/language/LanguagePreferenceNotices'
import { CORE_LANGUAGE_IDS, CORE_LANGUAGE_METADATA } from '../src/shared/coreLanguages'
import { LANGUAGE_CAPABILITIES } from '../src/shared/generated/languageCapabilities'
import { REVIEWED_CORE_LANGUAGE_PRESENTATION } from './fixtures/coreLanguagePresentation'

function snapshot(
  overrides: Partial<LanguagePreferencesSnapshot> = {}
): LanguagePreferencesSnapshot {
  return {
    hydration: 'ready',
    preferences: {
      schemaVersion: 2,
      revision: 4,
      selfLanguage: 'ja',
      otherLanguage: 'en',
      selfLanguageSource: 'user',
      v1MtimeAtMigration: null
    },
    selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
    pending: false,
    issue: 'none',
    ...overrides
  }
}

function installCockpit(initial: LanguagePreferencesSnapshot, execute = vi.fn()): {
  execute: typeof execute
  push(next: LanguagePreferencesSnapshot): void
} {
  let listener: ((value: unknown) => void) | undefined
  Object.defineProperty(window, 'cockpit', {
    configurable: true,
    value: {
      languagePreferencesSnapshot: vi.fn().mockResolvedValue({ ok: true, snapshot: initial }),
      languagePreferencesCommand: execute,
      localTranslationReadiness: vi.fn().mockResolvedValue({
        ok: true,
        pair: { source: initial.preferences.selfLanguage, target: initial.preferences.otherLanguage ?? 'en' },
        readiness: 'installed'
      }),
      prepareLocalTranslation: vi.fn().mockResolvedValue({
        ok: true,
        pair: { source: initial.preferences.selfLanguage, target: initial.preferences.otherLanguage ?? 'en' },
        readiness: 'installed'
      }),
      on: vi.fn((channel: string, callback: (value: unknown) => void) => {
        if (channel === 'language:preferences:snapshot') listener = callback
        return () => { listener = undefined }
      })
    }
  })
  return { execute, push: (next) => listener?.(next) }
}

function Consumer(): React.JSX.Element {
  const language = useLanguagePreferences()
  return <span>{`${language.snapshot.hydration}:${language.snapshot.preferences.selfLanguage}`}</span>
}

afterEach(() => {
  Reflect.deleteProperty(window, 'cockpit')
})

describe('Language Settings V2 Phase 5 UI', () => {
  it('keeps both selects disabled until the main-owned revision has hydrated', async () => {
    let resolveSnapshot!: (value: { ok: true; snapshot: LanguagePreferencesSnapshot }) => void
    const execute = vi.fn()
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: {
        languagePreferencesSnapshot: vi.fn(() => new Promise((resolve) => { resolveSnapshot = resolve })),
        languagePreferencesCommand: execute,
        on: vi.fn(() => () => {})
      }
    })
    const user = userEvent.setup()
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    const self = screen.getByLabelText('自分の言語')
    const other = screen.getByLabelText('相手の言語')
    expect(self).toBeDisabled()
    expect(other).toBeDisabled()
    await user.selectOptions(self, 'ja')
    expect(execute).not.toHaveBeenCalled()

    resolveSnapshot({ ok: true, snapshot: snapshot() })
    await waitFor(() => expect(self).not.toBeDisabled())
    expect(other).not.toBeDisabled()
  })

  it('always owns a context while hydrating and accepts the typed main snapshot', async () => {
    installCockpit(snapshot())
    render(<LanguagePreferencesProvider><Consumer /></LanguagePreferencesProvider>)
    expect(screen.getByText('loading:en')).toBeTruthy()
    await screen.findByText('ready:ja')
  })

  it('keeps a newer pushed revision when the initial snapshot resolves late', async () => {
    let resolveSnapshot!: (value: { ok: true; snapshot: LanguagePreferencesSnapshot }) => void
    let listener: ((value: unknown) => void) | undefined
    Object.defineProperty(window, 'cockpit', {
      configurable: true,
      value: {
        languagePreferencesSnapshot: vi.fn(() => new Promise((resolve) => { resolveSnapshot = resolve })),
        languagePreferencesCommand: vi.fn(),
        on: vi.fn((_channel: string, callback: (value: unknown) => void) => {
          listener = callback
          return () => { listener = undefined }
        })
      }
    })
    render(<LanguagePreferencesProvider><Consumer /></LanguagePreferencesProvider>)
    listener?.(snapshot({
      preferences: { ...snapshot().preferences, revision: 5, selfLanguage: 'ko' }
    }))
    expect(await screen.findByText('ready:ko')).toBeTruthy()
    resolveSnapshot({ ok: true, snapshot: snapshot() })
    await Promise.resolve()
    expect(screen.getByText('ready:ko')).toBeTruthy()
  })

  it('ignores a late command reply older than the latest main push', async () => {
    let resolveCommand!: (value: LanguagePreferencesCommandResult) => void
    const cockpit = installCockpit(snapshot(), vi.fn(() =>
      new Promise<LanguagePreferencesCommandResult>((resolve) => { resolveCommand = resolve })
    ))
    function CommandConsumer(): React.JSX.Element {
      const language = useLanguagePreferences()
      return <><Consumer /><button onClick={() => void language.command({
        kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 4
      })}>change</button></>
    }
    const user = userEvent.setup()
    render(<LanguagePreferencesProvider><CommandConsumer /></LanguagePreferencesProvider>)
    await screen.findByText('ready:ja')
    await user.click(screen.getByRole('button', { name: 'change' }))
    cockpit.push(snapshot({
      preferences: { ...snapshot().preferences, revision: 6, selfLanguage: 'zh-Hans' }
    }))
    expect(await screen.findByText('ready:zh-Hans')).toBeTruthy()
    resolveCommand({ ok: true, snapshot: snapshot({
      preferences: { ...snapshot().preferences, revision: 5, selfLanguage: 'ko' }
    }) })
    await Promise.resolve()
    expect(screen.getByText('ready:zh-Hans')).toBeTruthy()
  })

  it('renders Header in fixed other→self order without wizard/search/mode UI', async () => {
    installCockpit(snapshot())
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    await screen.findByDisplayValue('English')
    expect(screen.getAllByRole('combobox')).toEqual([
      screen.getByLabelText('相手の言語'),
      screen.getByLabelText('自分の言語')
    ])
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByText(/使い方|聞く|会議開始時の機能/u)).toBeNull()
  })

  it('shows selectable options plus an unavailable current value without inventing an unavailable other option', async () => {
    installCockpit(snapshot({
      preferences: { ...snapshot().preferences, selfLanguage: 'fr', otherLanguage: 'en' }
    }))
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    const self = await screen.findByLabelText('自分の言語')
    await waitFor(() => expect(self).toHaveValue('fr'))
    expect(within(self).getByRole('option', { name: 'français (現在利用できません)' })).toBeTruthy()
    expect(within(screen.getByLabelText('相手の言語')).queryByRole('option', { name: /フランス語/u })).toBeNull()
  })

  it('sends one set_self_language command and leaves the other field unchanged', async () => {
    const user = userEvent.setup()
    const next = snapshot({
      preferences: { ...snapshot().preferences, revision: 5, selfLanguage: 'en', otherLanguage: 'en' }
    })
    const execute = vi.fn<(command: LanguagePreferencesCommand) => Promise<LanguagePreferencesCommandResult>>()
      .mockResolvedValue({ ok: true, snapshot: next })
    installCockpit(snapshot(), execute)
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    const self = screen.getByLabelText('自分の言語')
    await waitFor(() => expect(self).not.toBeDisabled())
    await user.selectOptions(self, 'en')
    await waitFor(() => expect(execute).toHaveBeenCalledWith({
      kind: 'set_self_language',
      selfLanguage: 'en',
      expectedRevision: 4
    }))
    expect(screen.getByLabelText('相手の言語')).toHaveValue('en')
    expect(screen.getByLabelText('自分の言語')).toHaveValue('en')
    // S46: 相手の言語の選択肢から自分の言語を除外しない(同一言語ペア=議事録モードを許可)
    expect(within(screen.getByLabelText('相手の言語')).queryByRole('option', { name: 'English' })).not.toBeNull()
  })

  it('disables both selects while saving and rolls back with one alert after failure', async () => {
    const user = userEvent.setup()
    let finish: ((result: LanguagePreferencesCommandResult) => void) | null = null
    const execute = vi.fn(() => new Promise<LanguagePreferencesCommandResult>((resolve) => { finish = resolve }))
    installCockpit(snapshot(), execute)
    let hydrate!: (result: { ok: true; snapshot: LanguagePreferencesSnapshot }) => void
    vi.mocked(window.cockpit!.languagePreferencesSnapshot).mockImplementationOnce(() => new Promise(resolve => { hydrate = resolve }))
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    const other = screen.getByLabelText('相手の言語')
    // A mounted select is still disabled before hydration; it cannot start a save.
    expect(other).toBeDisabled()
    await act(async () => { hydrate({ ok: true, snapshot: snapshot() }) })
    await waitFor(() => expect(other).not.toBeDisabled())
    await user.selectOptions(other, 'ko')
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      kind: 'set_pair', selfLanguage: 'ja', otherLanguage: 'ko', expectedRevision: 4
    })
    expect(other).toHaveValue('ko')
    expect(other).toBeDisabled()
    expect(screen.getByLabelText('自分の言語')).toBeDisabled()
    await act(async () => { finish?.({ ok: false, reason: 'save_failed', snapshot: snapshot() }) })
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('元の言語設定に戻しました'))
    expect(other).toHaveValue('en')
    expect(other).not.toBeDisabled()
    expect(screen.getByLabelText('自分の言語')).not.toBeDisabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('rolls back and re-enables both selects after the typed renderer timeout', async () => {
    const user = userEvent.setup()
    const execute = vi.fn<(command: LanguagePreferencesCommand) => Promise<LanguagePreferencesCommandResult>>()
      .mockResolvedValue({ ok: false, reason: 'deadline_exceeded', snapshot: snapshot() })
    installCockpit(snapshot(), execute)
    render(<LanguagePreferencesProvider><HeaderLanguageControls /></LanguagePreferencesProvider>)
    const other = screen.getByLabelText('相手の言語')
    await waitFor(() => expect(other).not.toBeDisabled())
    await user.selectOptions(other, 'ko')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('元の言語設定に戻しました'))
    expect(screen.getByLabelText('相手の言語')).toHaveValue('en')
    expect(screen.getByLabelText('自分の言語')).toHaveValue('ja')
    expect(screen.getByLabelText('相手の言語')).not.toBeDisabled()
    expect(screen.getByLabelText('自分の言語')).not.toBeDisabled()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('keeps Settings usable during read_error and renders only the two daily selects', async () => {
    installCockpit(snapshot({ hydration: 'read_error' }))
    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)
    await screen.findByRole('heading', { name: '言語' })
    expect(screen.getAllByRole('combobox')).toEqual([
      screen.getByLabelText('自分の言語', { exact: true }),
      screen.getByLabelText('会議で使う相手の言語', { exact: true })
    ])
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    expect(screen.queryByText(/会議開始時の機能|おすすめ|地域|ステップ|次へ|設定を完了/u)).toBeNull()
  })

  it('Astra V7: read_errorでも実HeaderBarの開始を押せて、通知は重複しない', async () => {
    const current = snapshot({
      hydration: 'read_error',
      issue: 'migration_review_required',
      preferences: { ...snapshot().preferences, revision: 44, otherLanguage: null }
    })
    const cockpit = installCockpit(current)
    let resolveSnapshot!: (value: { ok: true; snapshot: LanguagePreferencesSnapshot }) => void
    vi.mocked(window.cockpit!.languagePreferencesSnapshot).mockImplementationOnce(() => new Promise(resolve => { resolveSnapshot = resolve }))
    const onToggleListen = vi.fn()
    const user = userEvent.setup()
    const view = render(
      <LanguagePreferencesProvider>
        <HeaderBar
          status={{ listening: false, sttEngine: 'test', sttReady: true, translatorReady: false, processingState: localProcessing({ kind: 'checking' }) }}
          ticketLabel={null} speakPhase="idle" sidebarVisible rightVisible
          onToggleSidebar={vi.fn()} onToggleRight={vi.fn()} onOpenMenu={vi.fn()}
          onToggleListen={onToggleListen} onNewNote={vi.fn()} onTogglePerformance={vi.fn()}
          onToggleSimultaneous={vi.fn()} onOpenIssue={vi.fn()} onOpenSettings={vi.fn()}
          onOpenBilling={vi.fn()} billingBadge={{ label: '料金', accessibleName: '料金', tone: 'neutral' }}
        />
        <LanguagePreferenceNotices />
      </LanguagePreferencesProvider>
    )
    // The selection hint is already present during hydration; it is not proof
    // that the read-error snapshot has arrived.
    expect(screen.getByText('相手の言語を選ぶと、翻訳と通訳を利用できます。')).toBeTruthy()
    expect(screen.queryByText('言語設定を復元できません')).toBeNull()
    await act(async () => { resolveSnapshot({ ok: true, snapshot: current }) })
    expect(await screen.findByText('言語設定を復元できません')).toHaveAttribute(
      'data-language-preferences-indicator',
      'read-error'
    )
    expect(await screen.findByText('以前の言語設定の一部を引き継げませんでした。言語を確認してください。')).toBeTruthy()
    // 実DOMで無効化を検出し、clickがcallbackへ届くところまで検査する。
    const startButton = screen.getByRole('button', { name: '● 開始' })
    expect(startButton).toBeEnabled()
    await user.click(startButton)
    expect(onToggleListen).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog', { name: /言語/u })).toBeNull()
    cockpit.push(current)
    cockpit.push(current)
    expect(screen.getAllByText('以前の言語設定の一部を引き継げませんでした。言語を確認してください。')).toHaveLength(1)

    view.unmount()
    installCockpit(current)
    const remounted = render(
      <LanguagePreferencesProvider><LanguagePreferenceNotices /></LanguagePreferencesProvider>
    )
    await screen.findByText('言語設定を復元できません')
    expect(screen.queryByText('以前の言語設定の一部を引き継げませんでした。言語を確認してください。')).toBeNull()
    remounted.unmount()

    installCockpit(current)
    const settings = render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)
    const section = await screen.findByRole('region', { name: '言語' })
    const review = await within(section).findByText('以前の言語設定の一部を引き継げませんでした。言語を確認してください。')
    expect(review.parentElement).toBe(section)
    expect(settings.container.querySelectorAll('.language-migration-review')).toHaveLength(1)
  })

  it('shows the rollback-era V1 change notice once without applying the V1 pair', async () => {
    const current = snapshot({
      issue: 'v1_modified_after_rollback',
      preferences: {
        ...snapshot().preferences,
        revision: 45,
        selfLanguage: 'ja',
        otherLanguage: 'en',
        v1MtimeAtMigration: 2_000
      }
    })
    const cockpit = installCockpit(current)
    render(<LanguagePreferencesProvider><LanguagePreferenceNotices /></LanguagePreferencesProvider>)

    expect(await screen.findByText('旧バージョンで言語設定が変更された可能性があります')).toBeTruthy()
    cockpit.push(current)
    cockpit.push(current)
    expect(screen.getAllByText('旧バージョンで言語設定が変更された可能性があります')).toHaveLength(1)
    expect(current.preferences).toMatchObject({ selfLanguage: 'ja', otherLanguage: 'en' })
  })

  it('uses native option lang+dir=auto for Arabic and keeps every target keyboard reachable', async () => {
    installCockpit(snapshot({
      preferences: { ...snapshot().preferences, selfLanguage: 'ar' },
      selectableLanguages: ['en', 'ja', 'ar']
    }))
    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)
    const self = await screen.findByLabelText('自分の言語', { exact: true })
    const arabic = within(self).getByRole('option', { name: 'العربية' })
    expect(arabic).toHaveAttribute('lang', 'ar')
    expect(arabic).toHaveAttribute('dir', 'auto')
    expect(screen.getAllByRole('combobox').every((control) => control.tabIndex >= 0)).toBe(true)
  })

  it('renders every selectable speaker language with its independently reviewed native endonym', async () => {
    installCockpit(snapshot({ selectableLanguages: CORE_LANGUAGE_IDS }))
    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)

    const self = await screen.findByLabelText('自分の言語', { exact: true })
    const optionLabels = within(self).getAllByRole('option').map((option) => option.textContent)
    expect(CORE_LANGUAGE_IDS).toEqual(REVIEWED_CORE_LANGUAGE_PRESENTATION.map(({ id }) => id))
    expect(CORE_LANGUAGE_IDS.map((id) => CORE_LANGUAGE_METADATA[id])).toEqual(
      REVIEWED_CORE_LANGUAGE_PRESENTATION
    )
    expect(LANGUAGE_CAPABILITIES.languages
      .filter(({ status }) => status === 'listed')
      .map(({ id, label_ja: labelJa, endonym }) => ({ id, labelJa, endonym })))
      .toEqual(REVIEWED_CORE_LANGUAGE_PRESENTATION.map(({ direction: _direction, ...language }) => language))
    expect(optionLabels).toEqual(REVIEWED_CORE_LANGUAGE_PRESENTATION.map(({ endonym }) => endonym))
    expect(optionLabels).toContain('English')
    expect(optionLabels).toContain('português do Brasil')
    expect(optionLabels).toContain('हिन्दी')
    expect(optionLabels).toContain('العربية')
  })

  it('explains same-language meeting minutes without checking translation assets', async () => {
    installCockpit(snapshot({
      preferences: { ...snapshot().preferences, selfLanguage: 'en', otherLanguage: 'en' }
    }))
    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)

    expect(await screen.findByText(
      '同じ言語では通訳せず、録音・文字起こし・議事録を続けます。'
    )).toBeTruthy()
    expect(window.cockpit!.localTranslationReadiness).not.toHaveBeenCalled()
    expect(screen.queryByText(/Apple|言語データを準備/u)).toBeNull()
  })

  it('force-checks the current pair in Settings and prepares supported Apple language assets only on action', async () => {
    const user = userEvent.setup()
    const current = snapshot()
    const cockpit = installCockpit(current)
    const api = window.cockpit!
    vi.mocked(api.localTranslationReadiness)
      .mockResolvedValueOnce({ ok: true, pair: { source: 'ja', target: 'en' }, readiness: 'supported' })
      .mockResolvedValueOnce({ ok: true, pair: { source: 'ja', target: 'en' }, readiness: 'unknown' })
    vi.mocked(api.prepareLocalTranslation)
      .mockResolvedValueOnce({ ok: true, pair: { source: 'ja', target: 'en' }, readiness: 'installed' })

    const view = render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)
    expect(await screen.findByText('ローカル翻訳の言語データを準備してください。')).toBeTruthy()
    expect(api.localTranslationReadiness).toHaveBeenCalledWith({ source: 'ja', target: 'en' })
    await user.click(screen.getByRole('button', { name: '言語データを準備' }))
    expect(await screen.findByText('ローカル翻訳を利用できます。')).toBeTruthy()
    expect(api.prepareLocalTranslation).toHaveBeenCalledWith({ source: 'ja', target: 'en' })

    expect(screen.queryByRole('button', { name: '再確認' })).toBeNull()
    view.unmount()
    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)
    expect(await screen.findByText('ローカル翻訳の状態を確認できません。録音と文字起こしは利用できます。')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '再確認' }))
    expect(api.localTranslationReadiness).toHaveBeenCalledTimes(3)
    cockpit.push(current)
  })

  it('distinguishes terminal unsupported guidance from retryable unknown guidance', async () => {
    const current = snapshot()
    installCockpit(current)
    vi.mocked(window.cockpit!.localTranslationReadiness).mockResolvedValue({
      ok: true,
      pair: { source: 'ja', target: 'en' },
      readiness: 'unsupported'
    })

    render(<LanguagePreferencesProvider><SettingsLanguageEditor /></LanguagePreferencesProvider>)

    expect(await screen.findByText(
      'この言語ペアのローカル翻訳は利用できません。クラウドを使用してください。'
    )).toBeTruthy()
    expect(screen.queryByRole('button', { name: '言語データを準備' })).toBeNull()
    expect(screen.queryByRole('button', { name: '再確認' })).toBeNull()
  })
})
