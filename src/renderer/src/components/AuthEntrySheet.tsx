import { useCallback, useEffect, useRef, useState } from 'react'
import { useUiLanguage } from '../language/UiLanguageProvider'

type AuthEntryPhase = 'idle' | 'opening' | 'waiting' | 'resuming' | 'error'

export function AuthEntrySheet({
  onOpenBrowser,
  onCheckAuthenticated,
  onAuthenticated,
  onClose
}: {
  onOpenBrowser: () => Promise<boolean>
  onCheckAuthenticated: () => Promise<boolean>
  onAuthenticated: () => Promise<void>
  onClose: () => void
}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const dialogRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const checkingRef = useRef(false)
  const [phase, setPhase] = useState<AuthEntryPhase>('idle')

  const working = phase === 'opening' || phase === 'resuming'

  const start = useCallback(async (): Promise<void> => {
    if (working) return
    setPhase('opening')
    try {
      const opened = await onOpenBrowser()
      setPhase(opened ? 'waiting' : 'error')
    } catch {
      setPhase('error')
    }
  }, [onOpenBrowser, working])

  useEffect(() => {
    primaryRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    if (phase !== 'waiting') return
    let alive = true
    const check = async (): Promise<void> => {
      if (!alive || checkingRef.current) return
      checkingRef.current = true
      try {
        if (!(await onCheckAuthenticated()) || !alive) return
        setPhase('resuming')
        await onAuthenticated()
      } catch {
        if (alive) setPhase('error')
      } finally {
        checkingRef.current = false
      }
    }
    void check()
    const timer = window.setInterval(() => void check(), 750)
    return () => {
      alive = false
      window.clearInterval(timer)
    }
  }, [onAuthenticated, onCheckAuthenticated, phase])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !working) {
        event.preventDefault()
        onClose()
      }
      if (event.key !== 'Tab' || !dialogRef.current) return
      const controls = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled])'))
      if (controls.length === 0) return
      const first = controls[0]
      const last = controls[controls.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [onClose, working])

  return (
    <div className="boost-confirm-backdrop" onMouseDown={(event) => {
      if (!working && event.target === event.currentTarget) onClose()
    }}>
      <div ref={dialogRef} className="boost-confirm auth-entry-sheet" role="dialog" aria-modal="true" aria-labelledby="auth-entry-title">
        <span className="boost-confirm-eyebrow">{t("クラウド", "Cloud")}</span>
        <h2 id="auth-entry-title">{t("Cloudを使うためログイン", "Sign in for Cloud")}</h2>
        <p className="boost-confirm-lead">{t(
          'ブラウザでログインします。端末内処理はログインなしで使えます。',
          'Sign in in your browser. On-device mode stays available without an account.'
        )}</p>
        {phase === 'waiting' && <p className="auth-entry-status" role="status">{t('ブラウザから戻るのを待っています…', 'Waiting for you to return from the browser…')}</p>}
        {phase === 'resuming' && <p className="auth-entry-status" role="status">{t("ログインしました。Cloudを確認中です…", "Signed in. Checking Cloud…")}</p>}
        {phase === 'error' && <p className="auth-entry-error" role="alert">{t('ログインを開けませんでした。接続を確認してもう一度お試しください。', 'Could not open sign-in. Check your connection and try again.')}</p>}
        <div className="boost-confirm-actions">
          <button type="button" className="secondary" disabled={working} onClick={onClose}>{t('キャンセル', 'Cancel')}</button>
          {phase !== 'waiting' && phase !== 'resuming' && (
            <button ref={primaryRef} type="button" className="primary" disabled={working} onClick={() => void start()}>
              {phase === 'opening' ? t('開いています…', 'Opening…') : t('ブラウザでログイン', 'Sign in with browser')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
