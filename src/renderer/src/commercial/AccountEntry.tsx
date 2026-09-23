import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { EditionAccountEntryProps } from '../edition/types'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { getCommercialErrorCopy } from './errorCopy'

/**
 * S37-A1: the one account entry. It lives beside the plan label at the foot of the sidebar and
 * owns every sign-in message; meeting and interpretation surfaces never carry one.
 * Signed out, it shows its reason and a full-width 「ブラウザでサインイン」 in place (one click, no
 * popover); signed in, it is the one-line name that opens the account popover.
 * It projects the main-owned auth DTO only (no token, URL or quota), re-read on account events.
 */
interface AuthProjection {
  signedIn: boolean
  credentialStatus?: 'loading' | 'available' | 'missing' | 'unavailable'
  accountLifecycle?: 'loading' | 'active' | 'revoking' | 'signed_out'
  identity?: { displayName: string | null; email: string | null }
  signInExpired?: true
  signInFailed?: true
}
type Phase = 'idle' | 'opening' | 'waiting' | 'error' | 'failed'

const LOADING_POLL_MS = 200
const BROWSER_RETURN_POLL_MS = 750

async function readAuth(): Promise<AuthProjection | null> {
  try {
    const result = await window.cockpit?.commercialAuth?.() as { ok?: unknown; value?: AuthProjection } | undefined
    return result?.ok === true && result.value ? result.value : null
  } catch {
    return null
  }
}

/** First visible character of the name (or email), for the avatar. No image is fetched. */
export function accountInitial(identity: AuthProjection['identity']): string | null {
  const source = identity?.displayName ?? identity?.email ?? ''
  const first = [...source.trim()][0]
  return first ? first.toLocaleUpperCase() : null
}

function PersonIcon(): React.JSX.Element {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false">
      <circle cx="10" cy="7" r="3.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M3.8 16.5c.9-3 3.3-4.6 6.2-4.6s5.3 1.6 6.2 4.6" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

export function CommercialAccountEntry({
  planLabel,
  planBeta,
  signInRequest,
  onSignInRequestSettled,
  meetingActive,
  onOpenAccountSettings,
  onOpenPlans
}: EditionAccountEntryProps): React.JSX.Element {
  const { text: t, language } = useUiLanguage()
  const popoverId = useId()
  const inviteId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const entryRef = useRef<HTMLButtonElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const [auth, setAuth] = useState<AuthProjection | null>(null)
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<Phase>('idle')
  const [confirmSignOut, setConfirmSignOut] = useState(false)
  const [signOutError, setSignOutError] = useState<unknown>(null)
  const [signingOut, setSigningOut] = useState(false)
  /** The Cloud request this popover is currently answering (null = opened by the person). */
  const [activeRequest, setActiveRequest] = useState<number | null>(null)
  const activeRequestRef = useRef<number | null>(null)
  activeRequestRef.current = activeRequest
  // The caller re-renders often (meeting status); keep effects keyed on state, not on its callback identity.
  const settledRef = useRef(onSignInRequestSettled)
  settledRef.current = onSignInRequestSettled

  const refresh = useCallback(async (): Promise<AuthProjection | null> => {
    const next = await readAuth()
    if (next) setAuth(next)
    return next
  }, [])

  useEffect(() => {
    void refresh()
    const unsubscribe = window.cockpit?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, () => void refresh())
    const onFocus = (): void => void refresh()
    window.addEventListener('focus', onFocus)
    return () => {
      unsubscribe?.()
      window.removeEventListener('focus', onFocus)
    }
  }, [refresh])

  const signedIn = auth?.signedIn === true && auth.accountLifecycle !== 'revoking'
  const revoking = auth?.accountLifecycle === 'revoking'
  const loading = auth === null || auth.credentialStatus === 'loading'
  const credentialUnavailable = !signedIn && auth?.credentialStatus === 'unavailable'
  const expired = !signedIn && auth?.signInExpired === true
  const attention = credentialUnavailable || expired
  /** Signed out (including expired / unreadable): the reason and the sign-in button stand in the foot. */
  const invite = !signedIn && !revoking && !loading

  useEffect(() => {
    if (!loading || auth === null) return
    const timer = window.setInterval(() => void refresh(), LOADING_POLL_MS)
    return () => window.clearInterval(timer)
  }, [auth, loading, refresh])

  const close = useCallback((returnFocus: boolean): void => {
    setOpen(false)
    setConfirmSignOut(false)
    setSignOutError(null)
    if (phase !== 'opening') setPhase('idle')
    if (activeRequestRef.current !== null) {
      setActiveRequest(null)
      settledRef.current('dismissed')
    }
    if (returnFocus) entryRef.current?.focus({ preventScroll: true })
  }, [phase])

  // A Cloud action that needs an account opens this popover instead of covering the meeting.
  useEffect(() => {
    if (signInRequest === null) return
    let alive = true
    void (async () => {
      const current = await refresh()
      if (!alive) return
      if (current?.signedIn && current.accountLifecycle !== 'revoking') {
        settledRef.current('signed_in')
        return
      }
      setActiveRequest(signInRequest)
      // Signed out, the reason and the button already stand in the foot; only 「サインアウトしています…」 needs the popover.
      if (current?.accountLifecycle === 'revoking') setOpen(true)
    })()
    return () => { alive = false }
  }, [refresh, signInRequest])

  // Browser sign-in returns through main; watch the projection until it reports the account.
  useEffect(() => {
    if (phase !== 'waiting') return
    let alive = true
    const check = async (): Promise<void> => {
      const current = await refresh()
      if (alive && current?.signInFailed && !current.signedIn) { setPhase('failed'); return }
      if (!alive || !current?.signedIn || current.accountLifecycle === 'revoking') return
      setPhase('idle')
      if (activeRequestRef.current !== null) {
        setActiveRequest(null)
        setOpen(false)
        settledRef.current('signed_in')
      }
    }
    void check()
    const timer = window.setInterval(() => void check(), BROWSER_RETURN_POLL_MS)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [phase, refresh])

  const popoverShown = open && !invite
  const requestShown = invite && activeRequest !== null
  // A stale popover flag must not reopen it when the entry turns back into the one-line name.
  useEffect(() => {
    if (invite) setOpen(false)
  }, [invite])

  useEffect(() => {
    if (popoverShown) primaryRef.current?.focus({ preventScroll: true })
  }, [popoverShown])

  // A Cloud request moves focus to the button that answers it; the reason is its description.
  useEffect(() => {
    if (requestShown) entryRef.current?.focus({ preventScroll: true })
  }, [requestShown])

  // The popover and a pending Cloud request close from outside; Escape also stops a browser wait.
  const dismissible = popoverShown || requestShown
  const escapable = dismissible || (invite && phase === 'waiting')
  useEffect(() => {
    if (!escapable) return
    const onPointerDown = (event: MouseEvent): void => {
      if (dismissible && rootRef.current && event.target instanceof Node && !rootRef.current.contains(event.target)) close(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close(true)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [close, dismissible, escapable])

  const signIn = async (): Promise<void> => {
    if (phase === 'opening') return
    setPhase('opening')
    try {
      const result = await window.cockpit?.commercialLogin?.() as { ok?: unknown } | undefined
      setPhase(result?.ok === true ? 'waiting' : 'error')
    } catch {
      setPhase('error')
    }
  }

  const signOut = async (): Promise<void> => {
    if (meetingActive && !confirmSignOut) {
      setConfirmSignOut(true)
      return
    }
    setSigningOut(true)
    setSignOutError(null)
    try {
      const result = await window.cockpit?.commercialLogout?.() as { ok?: unknown; code?: unknown } | undefined
      if (result?.ok !== true) setSignOutError(result?.code ?? 'server_unavailable')
      else setConfirmSignOut(false)
    } catch {
      setSignOutError('server_unavailable')
    } finally {
      setSigningOut(false)
      await refresh()
    }
  }

  const name = auth?.identity?.displayName ?? auth?.identity?.email ?? t('アカウント', 'Account')
  const initial = signedIn ? accountInitial(auth?.identity) : null
  const state = revoking ? 'revoking' : signedIn ? 'signed_in' : loading ? 'loading' : attention ? 'attention' : 'signed_out'
  const title = signedIn
    ? name
    : loading
      ? t('アカウントを確認中', 'Checking account')
      : t('サインアウトしています…', 'Signing out…')
  const plan = <>{planLabel}{planBeta && <small className="account-plan-beta">β</small>}</>

  if (invite) {
    const waiting = phase === 'waiting'
    // Truthful reason only: Free has no included cloud time, so sign-in is named as required, never as free use.
    const reason = activeRequest !== null
      ? t('クラウドを使うにはサインインしてください。', 'Sign in to use Cloud.')
      : expired
        ? t('サインインの有効期限が切れました。', 'Your sign-in has expired.')
        : credentialUnavailable
          ? t('保存済みのサインイン情報を読み込めませんでした。', 'Saved sign-in details could not be read.')
          : t('クラウドの同時通訳にはサインインが必要です。', 'Live interpreting in the cloud requires signing in.')
    return (
      <div ref={rootRef} className="account-entry-root is-invite" data-account-request={requestShown || undefined}>
        {waiting
          ? <p id={inviteId} className="account-invite" role="status">{t('ブラウザでサインインを完了してください…', 'Finish signing in in your browser…')}</p>
          : <p id={inviteId} className="account-invite">{reason}</p>}
        {phase === 'failed' && (
          <p className="account-invite-error" role="alert">{t('サインインを完了できませんでした。もう一度お試しください。', 'Sign-in could not be completed. Try again.')}</p>
        )}
        {phase === 'error' && (
          <p className="account-invite-error" role="alert">{t('サインインを開けませんでした。接続を確認して、もう一度お試しください。', 'Could not open sign-in. Check your connection and try again.')}</p>
        )}
        <div className="account-invite-actions">
          {/* One element for every phase, so focus stays on it while the label changes. */}
          <button
            ref={entryRef}
            type="button"
            className={`account-sign-in ${waiting ? 'is-secondary' : ''}`}
            data-account-entry
            data-account-state={state}
            aria-describedby={waiting ? undefined : inviteId}
            aria-disabled={phase === 'opening' || undefined}
            onClick={() => (waiting ? close(true) : void signIn())}
          >
            {!waiting && <PersonIcon />}
            {waiting
              ? t('キャンセル', 'Cancel')
              : phase === 'opening' ? t('ブラウザを開いています…', 'Opening browser…') : t('ブラウザでサインイン', 'Sign in with browser')}
          </button>
          {requestShown && !waiting && (
            <button type="button" className="account-sign-in is-secondary" onClick={() => close(true)}>{t('キャンセル', 'Cancel')}</button>
          )}
        </div>
        <span className="account-entry-plan">{plan}</span>
      </div>
    )
  }

  return (
    <div ref={rootRef} className="account-entry-root">
      <button
        ref={entryRef}
        type="button"
        className="account-entry"
        data-account-entry
        data-account-state={state}
        aria-haspopup="dialog"
        aria-expanded={popoverShown}
        aria-controls={popoverShown ? popoverId : undefined}
        disabled={loading}
        title={signedIn ? [auth?.identity?.displayName, auth?.identity?.email].filter(Boolean).join('\n') || undefined : undefined}
        onClick={() => (popoverShown ? close(false) : setOpen(true))}
      >
        <span className={`account-avatar ${initial ? 'has-initial' : ''}`} aria-hidden="true">
          {initial ?? <PersonIcon />}
        </span>
        <span className="account-entry-text">
          <span className="account-entry-title">{title}</span>
          <span className="account-entry-plan">{plan}</span>
        </span>
      </button>
      {popoverShown && (
        <div id={popoverId} className="account-popover" role="dialog" aria-label={t('アカウント', 'Account')} data-account-popover>
          {revoking ? (
            <p role="status" className="account-popover-lead">{t('サインアウトしています…', 'Signing out…')}</p>
          ) : signedIn ? (
            <>
              <div className="account-popover-identity">
                <span className="account-avatar is-large has-initial" aria-hidden="true">{initial ?? <PersonIcon />}</span>
                <div>
                  <strong>{auth?.identity?.displayName ?? auth?.identity?.email ?? t('サインイン済み', 'Signed in')}</strong>
                  {auth?.identity?.displayName && auth.identity.email && <small title={auth.identity.email}>{auth.identity.email}</small>}
                </div>
              </div>
              <div className="account-popover-plan">
                <span>{plan}</span>
                <button ref={primaryRef} type="button" className="link" onClick={() => { close(false); onOpenPlans() }}>
                  {t('料金と利用状況', 'Plans & usage')}
                </button>
              </div>
              <button type="button" className="account-popover-row" onClick={() => { close(false); onOpenAccountSettings() }}>
                {t('アカウント設定…', 'Account settings…')}
              </button>
              {confirmSignOut && (
                <p className="account-popover-note" role="status">{t('会議を停止してからサインアウトします。', 'The meeting will stop before you sign out.')}</p>
              )}
              {signOutError !== null && (
                <p className="account-popover-error" role="alert">{getCommercialErrorCopy(signOutError, language).title}</p>
              )}
              <div className="account-popover-actions">
                {confirmSignOut && (
                  <button type="button" className="secondary" disabled={signingOut} onClick={() => setConfirmSignOut(false)}>{t('キャンセル', 'Cancel')}</button>
                )}
                <button type="button" className="secondary account-sign-out" disabled={signingOut} onClick={() => void signOut()}>
                  {signingOut ? t('サインアウトしています…', 'Signing out…') : t('サインアウト', 'Sign out')}
                </button>
              </div>
            </>
          ) : null}
        </div>
      )}
    </div>
  )
}
