import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/renderer/src/App'
import { LanguagePreferencesProvider } from '../src/renderer/src/language/LanguagePreferencesProvider'
import { DEFAULT_SETTINGS, type AppStatus } from '../src/shared/types'
import {
  localProcessing,
  meetingScope,
  type BoostEntry
} from '../src/shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  degradeBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'

vi.mock('../src/renderer/src/components/language/SettingsLanguageEditor', () => ({
  SettingsLanguageEditor: () => <section data-language-shared-root="settings" />
}))

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const commercialIt = process.env.JIDO_EDITION === 'commercial' ? it : it.skip

const status = (entry: BoostEntry): AppStatus => ({
  listening: true,
  sttEngine: 'local whisper.cpp',
  sttReady: true,
  translatorReady: true,
  processingState: localProcessing(entry, meetingScope(3, 'meeting-3'), 'active')
})

function installCockpit(initial: AppStatus, checked: AppStatus = initial) {
  const { openaiApiKey: _secret, ...safe } = DEFAULT_SETTINGS
  const cockpit = {
    on: vi.fn(() => () => undefined),
    getStatus: vi.fn().mockResolvedValue(initial),
    getSettings: vi.fn().mockResolvedValue({ ...safe, confirmBeforeBoost: true, hasOpenaiKey: false }),
    saveSettings: vi.fn().mockImplementation(async (patch: object) => ({ ...safe, ...patch, hasOpenaiKey: false })),
    historyList: vi.fn().mockResolvedValue({ entries: [], folders: [] }),
    languagePreferencesSnapshot: vi.fn().mockResolvedValue({
      ok: true,
      snapshot: {
        hydration: 'ready',
        preferences: {
          schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en',
          selfLanguageSource: 'system', v1MtimeAtMigration: null
        },
        selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'], pending: false, issue: 'none'
      }
    }),
    languagePreferencesCommand: vi.fn(),
    checkBoostEntry: vi.fn().mockResolvedValue(checked),
    setMeetingProcessingMode: vi.fn(),
    commercialAuth: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        signedIn: true,
        accountLifecycle: 'active',
        credentialStatus: 'available',
        profile: { accountState: 'active', plan: 'Pro', subscriptionStatus: 'active', nextBillingAt: null, featureEntitlements: [] }
      }
    }),
    commercialRefreshAccount: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        signedIn: true,
        accountLifecycle: 'active',
        credentialStatus: 'available',
        profile: { accountState: 'active', plan: 'Pro', subscriptionStatus: 'active', nextBillingAt: null, featureEntitlements: [] }
      }
    }),
    commercialQuota: vi.fn().mockResolvedValue({
      ok: true,
      value: {
        entitledNow: true,
        blocked: false,
        balanceJpy: 2_000,
        estimatedSecondsByMode: { listen: 6_000, consecutive: 3_000, simul: 2_000 },
        warnLevelByMode: { listen: null, consecutive: null, simul: null },
        warnLevel: null,
        computedAt: '2026-09-04T00:00:00.000Z',
        expiryFacts: []
      }
    }),
    commercialConsents: vi.fn().mockResolvedValue({
      ok: true,
      value: [{
        kind: 'terms', docVersion: 'current', docHash: 'a'.repeat(64),
        documentUrl: 'https://example.invalid/terms', acceptedAt: null
      }]
    }),
    commercialAcceptConsents: vi.fn().mockResolvedValue({ ok: true, value: undefined })
  }
  window.cockpit = cockpit as never
  return cockpit
}

function renderApp() {
  return render(<LanguagePreferencesProvider><App /></LanguagePreferencesProvider>)
}

afterEach(() => {
  delete window.cockpit
})

describe("Cloud admission route ownership", () => {
  commercialIt('S37-A1 signed-outは会議の上に重ねず、サイドバー下部のアカウント入口で理由を示しcloud effect 0を保つ', async () => {
    const signedOut = status({ kind: 'action_required', action: 'login' })
    const cockpit = installCockpit(signedOut)
    cockpit.commercialAuth.mockResolvedValue({
      ok: true,
      value: { signedIn: false, accountLifecycle: 'signed_out', credentialStatus: 'missing', profile: null }
    } as never)
    const user = userEvent.setup()
    const { container } = renderApp()

    // The Header never carries the sign-in sentence (it used to cover the transcript toolbar).
    await screen.findByRole('button', { name: 'クラウド' })
    expect(container.querySelector('.headerbar')).not.toHaveTextContent(/ログイン|サインイン/u)
    await user.click(screen.getByRole('button', { name: 'クラウド' }))

    const signIn = await screen.findByRole('button', { name: 'ブラウザでサインイン' })
    await waitFor(() => expect(signIn).toHaveAccessibleDescription('クラウドを使うにはサインインしてください。'))
    await waitFor(() => expect(signIn).toHaveFocus())
    expect(container.querySelector('[data-sidebar-foot]')).toContainElement(signIn)
    expect(container.querySelector('[data-sidebar-foot]')).toHaveTextContent('クラウドを使うにはサインインしてください。')
    expect(container.querySelector('.headerbar')).not.toHaveTextContent(/ログイン|サインイン/u)
    expect(container.querySelector('.main-region')).not.toHaveAttribute('inert')
    expect(screen.queryAllByRole('dialog').filter((dialog) => dialog.getAttribute('aria-modal') === 'true')).toEqual([])
    expect(screen.getAllByRole('button', { name: 'ブラウザでサインイン' })).toHaveLength(1)
    expect(signIn).toBeEnabled()
    expect(screen.queryByRole('dialog', { name: '料金と利用状況' })).toBeNull()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()
  })

  commercialIt('S37-A1 入口でサインインを終えると同じCloud要求の再判定へ戻る', async () => {
    const signedOut = status({ kind: 'action_required', action: 'login' })
    const cockpit = installCockpit(signedOut, signedOut)
    let signedIn = false
    cockpit.commercialAuth.mockImplementation(async () => ({
      ok: true,
      value: signedIn
        ? { signedIn: true, accountLifecycle: 'active', credentialStatus: 'available', profile: null }
        : { signedIn: false, accountLifecycle: 'signed_out', credentialStatus: 'missing', profile: null }
    }) as never)
    ;(cockpit as Record<string, unknown>).commercialLogin = vi.fn(async () => ({ ok: true, value: undefined }))
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))
    await user.click(await screen.findByRole('button', { name: 'ブラウザでサインイン' }))
    const checksBefore = cockpit.checkBoostEntry.mock.calls.length
    signedIn = true
    await waitFor(() => expect(cockpit.checkBoostEntry.mock.calls.length).toBeGreaterThan(checksBefore), { timeout: 2_500 })
    await waitFor(() => expect(screen.queryByText('クラウドを使うにはサインインしてください。')).toBeNull())
    expect(screen.queryByRole('dialog', { name: 'アカウント' })).toBeNull()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()
  })

  it('利用可否不明は残高不足と誤認させずLocalのままにする', async () => {
    const unavailable = status({
      kind: 'unavailable', reason: 'service_unavailable', retry: 'bounded'
    })
    const cockpit = installCockpit(unavailable)
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))

    await waitFor(() => expect(cockpit.checkBoostEntry).toHaveBeenCalledOnce())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()
    expect(screen.getByText("クラウドの利用可否を確認できません・ローカルで継続中")).toBeVisible()
  })

  it('readyだけが確認面へ進み、確定操作で初めてcloud入場を要求する', async () => {
    const ready = status({ kind: 'ready', proofRevision: proof.revision, checkedAt: proof.checkedAt })
    const cockpit = installCockpit(ready)
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))
    expect(await screen.findByRole('dialog', { name: 'クラウドを使いますか？' })).toBeVisible()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'この会議で使う' }))
    expect(cockpit.setMeetingProcessingMode).toHaveBeenCalledWith('cloud')
  })

  it("degradedのCloud再押下はLocalへ戻し、retry入場を行わない", async () => {
    const entry = { kind: 'ready' as const, proofRevision: proof.revision, checkedAt: proof.checkedAt }
    const activeLocal = localProcessing(entry, meetingScope(4, 'meeting-4'), 'active')
    const active = activateBoost(startBoost(beginBoostAdmission(activeLocal, 'checking', 'intent-4'), proof))
    const degraded = { ...status(entry), processingState: degradeBoost(active, 'connection_failed') }
    const local = status(entry)
    const cockpit = installCockpit(degraded)
    cockpit.setMeetingProcessingMode.mockResolvedValue(local)
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))

    expect(cockpit.setMeetingProcessingMode).toHaveBeenCalledWith('local')
    expect(cockpit.checkBoostEntry).not.toHaveBeenCalled()
  })

  commercialIt('利用条件未同意はAccountの同意欄へ移り、同意後にfresh判定して同じ会議だけ確認へ戻す', async () => {
    const consentRequired = status({ kind: 'action_required', action: 'accept_consent' })
    const ready = status({ kind: 'ready', proofRevision: proof.revision, checkedAt: proof.checkedAt })
    const cockpit = installCockpit(consentRequired)
    cockpit.checkBoostEntry
      .mockResolvedValueOnce(consentRequired)
      .mockResolvedValueOnce(ready)
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))
    const settings = await screen.findByRole('dialog', { name: '設定' })
    expect(screen.queryByRole('dialog', { name: '料金と利用状況' })).toBeNull()
    const consent = await screen.findByText('利用前の確認')
    await waitFor(() => expect(consent.closest('[tabindex="-1"]')).toHaveFocus())

    await user.click(screen.getByRole('button', { name: '利用規約に同意する' }))
    await waitFor(() => expect(cockpit.checkBoostEntry).toHaveBeenCalledTimes(2))
    expect(settings).not.toBeInTheDocument()
    expect(await screen.findByRole('dialog', { name: 'クラウドを使いますか？' })).toBeVisible()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()
  })

  commercialIt("同意中に会議generationが変わった場合は古いCloud intentを自動再開しない", async () => {
    const consentRequired = status({ kind: 'action_required', action: 'accept_consent' })
    const readyEntry = { kind: 'ready' as const, proofRevision: 'proof-next', checkedAt: proof.checkedAt }
    const nextMeetingReady = {
      ...status(readyEntry),
      processingState: localProcessing(readyEntry, meetingScope(4, 'meeting-4'), 'active')
    }
    const cockpit = installCockpit(consentRequired)
    cockpit.checkBoostEntry
      .mockResolvedValueOnce(consentRequired)
      .mockResolvedValueOnce(nextMeetingReady)
    const user = userEvent.setup()
    renderApp()

    await user.click(await screen.findByRole('button', { name: 'クラウド' }))
    const settings = await screen.findByRole('dialog', { name: '設定' })
    await user.click(await screen.findByRole('button', { name: '利用規約に同意する' }))

    await waitFor(() => expect(cockpit.checkBoostEntry).toHaveBeenCalledTimes(2))
    expect(settings).toBeVisible()
    expect(screen.queryByRole('dialog', { name: 'クラウドを使いますか？' })).toBeNull()
    expect(cockpit.setMeetingProcessingMode).not.toHaveBeenCalled()
  })
})
