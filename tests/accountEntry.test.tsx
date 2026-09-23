import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { accountInitial, CommercialAccountEntry } from '../src/renderer/src/commercial/AccountEntry'
import { EditionAccountEntry as PersonalAccountEntry, HAS_ACCOUNT_ENTRY as PERSONAL_HAS_ENTRY } from '../src/renderer/src/personal/edition'
import { HAS_ACCOUNT_ENTRY as COMMERCIAL_HAS_ENTRY } from '../src/renderer/src/commercial/edition'
import { accountIdentityFromAccessToken } from '../src/main/commercial/accountIdentity'
import type { EditionAccountEntryProps } from '../src/renderer/src/edition/types'

vi.mock('../src/renderer/src/language/UiLanguageProvider', () => ({
  useUiLanguage: () => ({ text: (ja: string) => ja, language: 'ja' })
}))

type Auth = Record<string, unknown>
const signedOut: Auth = { signedIn: false, credentialStatus: 'missing', accountLifecycle: 'signed_out', profile: null }
const signedIn: Auth = {
  signedIn: true, credentialStatus: 'available', accountLifecycle: 'active', profile: null,
  identity: { displayName: 'Aoi Tanaka', email: 'aoi@example.com' }
}

function install(initial: Auth) {
  let auth = initial
  const listeners: Array<(payload: unknown) => void> = []
  const api = {
    commercialAuth: vi.fn(async () => ({ ok: true, value: auth })),
    commercialLogin: vi.fn(async () => ({ ok: true, value: undefined })),
    commercialLogout: vi.fn(async () => { auth = signedOut; return { ok: true, value: undefined } }),
    commercialQuota: vi.fn(),
    commercialRefreshAccount: vi.fn(),
    on: vi.fn((_channel: string, listener: (payload: unknown) => void) => {
      listeners.push(listener)
      return () => undefined
    })
  }
  window.cockpit = api as never
  return {
    api,
    set(next: Auth) { auth = next },
    emit(payload: unknown) { for (const listener of listeners) listener(payload) }
  }
}

function props(overrides: Partial<EditionAccountEntryProps> = {}): EditionAccountEntryProps {
  return {
    planLabel: '無料プラン', planBeta: true, signInRequest: null, onSignInRequestSettled: vi.fn(),
    meetingActive: false, onOpenAccountSettings: vi.fn(), onOpenPlans: vi.fn(), ...overrides
  }
}

afterEach(() => { delete window.cockpit })

describe('S37-A1 account entry beside the plan label', () => {
  const signInButton = () => screen.findByRole('button', { name: 'ブラウザでサインイン' })

  it('未サインインは理由1文と全幅の「ブラウザでサインイン」、その下にプラン。quota/refreshは読まない', async () => {
    const { api } = install(signedOut)
    const { container } = render(<CommercialAccountEntry {...props()} />)
    const button = await signInButton()
    await waitFor(() => expect(button).toHaveAttribute('data-account-state', 'signed_out'))
    expect(button).toHaveClass('account-sign-in')
    expect(button).toHaveAccessibleDescription('クラウドの同時通訳にはサインインが必要です。')
    expect(button.querySelector('svg')).not.toBeNull()
    const root = container.querySelector('.account-entry-root')
    expect(root).toHaveClass('is-invite')
    expect(root).toHaveTextContent('無料プラン')
    // 無料のクラウド利用を約束しない(PROCESSING-MODE-STATE-MODEL §7.1)
    expect(root).not.toHaveTextContent(/使えます/u)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.commercialQuota).not.toHaveBeenCalled()
    expect(api.commercialRefreshAccount).not.toHaveBeenCalled()
  })

  it('サインイン済みは本人のイニシャルと名前の1行。画像URLは受け取らず取得しない', async () => {
    install(signedIn)
    const { container } = render(<CommercialAccountEntry {...props()} />)
    const entry = await screen.findByRole('button', { name: /Aoi Tanaka/u })
    await waitFor(() => expect(entry).toHaveAttribute('data-account-state', 'signed_in'))
    expect(entry.querySelector('.account-avatar')).toHaveTextContent('A')
    expect(container.querySelector('.account-entry-root')).not.toHaveClass('is-invite')
    expect(screen.queryByRole('button', { name: 'ブラウザでサインイン' })).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })

  it('1クリックでブラウザのサインインを開き、戻り待ちから本人表示へ進む(キャンセルでいつでも戻れる)', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedOut)
    render(<CommercialAccountEntry {...props()} />)
    const button = await signInButton()
    await user.click(button)
    expect(cockpit.api.commercialLogin).toHaveBeenCalledOnce()
    expect(await screen.findByRole('status')).toHaveTextContent('ブラウザでサインインを完了してください…')
    expect(button).toHaveAccessibleName('キャンセル')
    expect(button).toHaveFocus()
    expect(screen.queryByRole('dialog')).toBeNull()
    cockpit.set(signedIn)
    const entry = await screen.findByRole('button', { name: /Aoi Tanaka/u }, { timeout: 2_500 })
    await user.click(entry)
    expect(screen.getByRole('dialog', { name: 'アカウント' })).toHaveTextContent('aoi@example.com')
    expect(screen.getByRole('button', { name: 'サインアウト' })).toBeEnabled()
  })

  it('戻り待ち中のキャンセルは待ちをやめ、同じボタンにフォーカスを残す。ブラウザは二度開かない', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedOut)
    render(<CommercialAccountEntry {...props()} />)
    const button = await signInButton()
    await user.click(button)
    await screen.findByText('ブラウザでサインインを完了してください…')
    await user.click(screen.getByRole('button', { name: 'キャンセル' }))
    expect(screen.queryByText('ブラウザでサインインを完了してください…')).toBeNull()
    expect(button).toHaveAccessibleName('ブラウザでサインイン')
    expect(button).toHaveFocus()
    expect(cockpit.api.commercialLogin).toHaveBeenCalledOnce()
  })

  it('ブラウザを開けなければ入口の中で知らせ、同じボタンでやり直せる', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedOut)
    cockpit.api.commercialLogin.mockResolvedValueOnce({ ok: false } as never)
    render(<CommercialAccountEntry {...props()} />)
    await user.click(await signInButton())
    expect(await screen.findByRole('alert')).toHaveTextContent('サインインを開けませんでした。')
    await user.click(screen.getByRole('button', { name: 'ブラウザでサインイン' }))
    expect(cockpit.api.commercialLogin).toHaveBeenCalledTimes(2)
    expect(await screen.findByText('ブラウザでサインインを完了してください…')).toBeVisible()
  })

  it('ブラウザ側のサインインが失敗したら待ちをやめ、入口の中で知らせてやり直せる', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedOut)
    render(<CommercialAccountEntry {...props()} />)
    await user.click(await signInButton())
    await screen.findByText('ブラウザでサインインを完了してください…')
    cockpit.set({ ...signedOut, signInFailed: true })
    expect(await screen.findByRole('alert', {}, { timeout: 2_500 })).toHaveTextContent('サインインを完了できませんでした。')
    expect(screen.queryByText('ブラウザでサインインを完了してください…')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'ブラウザでサインイン' }))
    expect(cockpit.api.commercialLogin).toHaveBeenCalledTimes(2)
  })

  it('Cloudからの要求はこの入口の中で理由を示してボタンへフォーカスし、サインイン後に要求元へ返す', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedOut)
    const onSignInRequestSettled = vi.fn()
    const { rerender } = render(<CommercialAccountEntry {...props({ onSignInRequestSettled })} />)
    const button = await signInButton()
    rerender(<CommercialAccountEntry {...props({ onSignInRequestSettled, signInRequest: 1 })} />)
    await waitFor(() => expect(button).toHaveAccessibleDescription('クラウドを使うにはサインインしてください。'))
    await waitFor(() => expect(button).toHaveFocus())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getAllByRole('button', { name: 'ブラウザでサインイン' })).toHaveLength(1)
    await user.click(button)
    cockpit.set(signedIn)
    await waitFor(() => expect(onSignInRequestSettled).toHaveBeenCalledWith('signed_in'), { timeout: 2_500 })
    expect(onSignInRequestSettled).toHaveBeenCalledOnce()
    expect(await screen.findByRole('button', { name: /Aoi Tanaka/u })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('Cloudからの要求はキャンセル・Escape・外側のクリックで dismissed を一度だけ返す。サインイン済みなら何も出さずに返す', async () => {
    const user = userEvent.setup()
    install(signedOut)
    const cancelled = vi.fn()
    const first = render(<CommercialAccountEntry {...props({ onSignInRequestSettled: cancelled, signInRequest: 1 })} />)
    await user.click(await screen.findByRole('button', { name: 'キャンセル' }))
    expect(cancelled).toHaveBeenCalledExactlyOnceWith('dismissed')
    expect(await signInButton()).toHaveFocus()
    expect(screen.getByRole('button', { name: 'ブラウザでサインイン' })).not.toHaveAccessibleDescription('クラウドを使うにはサインインしてください。')
    first.unmount()

    const escaped = vi.fn()
    const second = render(<CommercialAccountEntry {...props({ onSignInRequestSettled: escaped, signInRequest: 2 })} />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'ブラウザでサインイン' })).toHaveFocus())
    await user.keyboard('{Escape}')
    expect(escaped).toHaveBeenCalledExactlyOnceWith('dismissed')
    second.unmount()

    const outside = vi.fn()
    render(<><p>発言ログ</p><CommercialAccountEntry {...props({ onSignInRequestSettled: outside, signInRequest: 3 })} /></>)
    await screen.findByRole('button', { name: 'キャンセル' })
    await user.click(screen.getByText('発言ログ'))
    expect(outside).toHaveBeenCalledExactlyOnceWith('dismissed')
    cleanup()

    install(signedIn)
    const settled = vi.fn()
    render(<CommercialAccountEntry {...props({ onSignInRequestSettled: settled, signInRequest: 4 })} />)
    await waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith('signed_in'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it.each([
    [{ ...signedOut, signInExpired: true }, 'サインインの有効期限が切れました。'],
    [{ ...signedOut, credentialStatus: 'unavailable' }, '保存済みのサインイン情報を読み込めませんでした。']
  ])('期限切れ・読込失敗は入口の中の1文だけで扱う。バッジ・警告・ポップオーバーは出さない (%#)', async (auth, message) => {
    install(auth)
    const { container } = render(<CommercialAccountEntry {...props()} />)
    const button = await signInButton()
    await waitFor(() => expect(button).toHaveAttribute('data-account-state', 'attention'))
    expect(button).toHaveAccessibleDescription(message)
    expect(container.querySelector('.account-entry-root')).toHaveTextContent(message)
    expect(container.querySelector('.account-attention-dot')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('会議中のサインアウトは一度確認してから実行し、状態はmainの投影で更新する', async () => {
    const user = userEvent.setup()
    const cockpit = install(signedIn)
    render(<CommercialAccountEntry {...props({ meetingActive: true })} />)
    await user.click(await screen.findByRole('button', { name: /Aoi Tanaka/u }))
    await user.click(screen.getByRole('button', { name: 'サインアウト' }))
    expect(cockpit.api.commercialLogout).not.toHaveBeenCalled()
    expect(screen.getByText('会議を停止してからサインアウトします。')).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'サインアウト' }))
    expect(cockpit.api.commercialLogout).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByRole('button', { name: 'ブラウザでサインイン' }))
      .toHaveAttribute('data-account-state', 'signed_out'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('account_invalidated などのaccount eventで投影を読み直す', async () => {
    const cockpit = install(signedIn)
    render(<CommercialAccountEntry {...props()} />)
    await screen.findByRole('button', { name: /Aoi Tanaka/u })
    cockpit.set(signedOut)
    await act(async () => { cockpit.emit({ type: 'account_invalidated' }) })
    expect(await signInButton()).toHaveAttribute('data-account-state', 'signed_out')
  })

  it('サインイン済みのポップオーバーから料金と利用状況・アカウント設定へ進める', async () => {
    const user = userEvent.setup()
    install(signedIn)
    const onOpenPlans = vi.fn()
    const onOpenAccountSettings = vi.fn()
    render(<CommercialAccountEntry {...props({ onOpenPlans, onOpenAccountSettings })} />)
    await user.click(await screen.findByRole('button', { name: /Aoi Tanaka/u }))
    await user.click(screen.getByRole('button', { name: '料金と利用状況' }))
    expect(onOpenPlans).toHaveBeenCalledOnce()
    await user.click(screen.getByRole('button', { name: /Aoi Tanaka/u }))
    await user.click(screen.getByRole('button', { name: 'アカウント設定…' }))
    expect(onOpenAccountSettings).toHaveBeenCalledOnce()
  })

  it('Personalには入口がない(BYOK)。Commercialだけが持つ', () => {
    expect(PERSONAL_HAS_ENTRY).toBe(false)
    expect(COMMERCIAL_HAS_ENTRY).toBe(true)
    const { container } = render(<>{PersonalAccountEntry(props())}</>)
    expect(container).toBeEmptyDOMElement()
  })

  it('イニシャルは名前→メールの順で1文字', () => {
    expect(accountInitial({ displayName: '都築 拓', email: 'x@example.com' })).toBe('都')
    expect(accountInitial({ displayName: null, email: 'bob@example.com' })).toBe('B')
    expect(accountInitial(undefined)).toBeNull()
  })
})

describe('S37-A1 main identity projection', () => {
  const token = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`

  it('名前とメールだけを渡し、画像URL・subjectは渡さない', () => {
    const identity = accountIdentityFromAccessToken(token({
      sub: 'user-1', email: 'aoi@example.com',
      user_metadata: { full_name: 'Aoi Tanaka', avatar_url: 'https://lh3.googleusercontent.com/a/x', picture: 'https://x' }
    }))
    expect(identity).toEqual({ displayName: 'Aoi Tanaka', email: 'aoi@example.com' })
    expect(JSON.stringify(identity)).not.toMatch(/https?:|user-1/u)
  })

  it('制御文字・双方向上書きを除き、壊れたtokenはnull', () => {
    expect(accountIdentityFromAccessToken(token({ user_metadata: { name: '‮evil\u0007' } })))
      .toEqual({ displayName: 'evil', email: null })
    expect(accountIdentityFromAccessToken('not-a-jwt')).toBeNull()
    expect(accountIdentityFromAccessToken(undefined)).toBeNull()
    expect(accountIdentityFromAccessToken(token({ email: 'no-at-sign' }))).toBeNull()
  })
})
