import { uiText } from '@shared/uiLanguage'
import type { UiLanguage } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { EditionHeaderStatusProps } from '../edition/types'
import { getCommercialErrorCopy } from './errorCopy'
import { IPC } from '@shared/ipc'
import { useUiLanguage } from '../language/UiLanguageProvider'
import { CURRENT_COMMERCIAL_PRICING_PREVIEW } from '@shared/commercialPricingPreview'
import { perkViews } from '../billing/perks'

interface Profile {
  accountState: string
  plan: string | null
  subscriptionStatus: string | null
  nextBillingAt: string | null
  /** S68-3: server-owned perks; absent on older servers. */
  featureEntitlements?: readonly { featureCode: string; sourceKind: string }[]
}
interface AuthState {
  signedIn: boolean
  profile: Profile | null
  credentialStatus?: 'loading' | 'available' | 'missing' | 'unavailable'
  accountLifecycle?: 'loading' | 'active' | 'revoking' | 'signed_out'
}
interface Quota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
  warnLevelByMode: { listen: 90 | 20 | 10 | 5 | null; consecutive: 90 | 20 | 10 | 5 | null; simul: 90 | 20 | 10 | 5 | null }
  warnLevel: 90 | 20 | 10 | 5 | null
  computedAt: string
  expiryFacts: Array<{ grantId: string; expiresAt: string; noticeWindow: 'P14D' | 'P3D'; delivery: 'best-effort-in-app' }>
}
interface Consent { kind: 'terms'; docVersion: string; docHash: string; documentUrl: string; acceptedAt: string | null }
type Result<T> = { ok: true; value: T } | { ok: false; code: unknown }

const COMMERCIAL_READINESS_TIMEOUT_MS = 8_000
const CREDENTIAL_HYDRATION_POLL_MS = 200

const api = () => window.cockpit
const asResult = <T,>(value: unknown): Result<T> => value as Result<T>
// Never round a paid runway upward: 2,000 seconds is about 33 minutes, not 34.
const runway = (seconds: number, language: UiLanguage) => seconds < 60
  ? uiText(language, '1分未満', 'under 1 min')
  : uiText(language, '約{0}分', 'about {0} min', { 0: Math.floor(seconds / 60) })

function ErrorNotice({ code, onRetry }: { code: unknown; onRetry?: () => void }): React.JSX.Element {
  const { language, text: t } = useUiLanguage()
  const copy = code === 'credential_unavailable'
    ? { title: t('保存済みのログイン情報を読み込めません', 'Could not read saved sign-in details'), action: t('ログインし直してください。', 'Sign in again.') }
    : getCommercialErrorCopy(code, language)
  return <div className="settings-note" role="alert">
    <strong>{copy.title}</strong>
    <p>{copy.action}</p>
    {onRetry && <button type="button" className="link" onClick={onRetry}>{t('再試行', 'Try again')}</button>}
  </div>
}

async function boundedRead<T>(request: Promise<T> | undefined): Promise<T> {
  if (!request) throw new Error('commercial-api-unavailable')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('commercial-readiness-timeout')),
          COMMERCIAL_READINESS_TIMEOUT_MS
        )
      })
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export function CommercialHeaderStatus(_: EditionHeaderStatusProps = {}): null {
  // The shared Header owns the processing sentence, Boost action, and current
  // allowance projection. Re-reading auth or quota here would create a second
  // truth source and can contradict an in-flight login/logout transition.
  return null
}

export function CommercialAccountSettings({
  onAccountStateChanged,
  focusConsent = false
}: { onAccountStateChanged?: () => void; focusConsent?: boolean } = {}): React.JSX.Element {
  const uiLanguage = useUiLanguage()
  const t = uiLanguage.text
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [quota, setQuota] = useState<Quota | null>(null)
  const [consents, setConsents] = useState<Consent[]>([])
  const [error, setError] = useState<unknown>(null)
  const [working, setWorking] = useState(false)
  const [campaignToken, setCampaignToken] = useState('')
  const [admitted, setAdmitted] = useState(false)
  const [supportContact, setSupportContact] = useState('')
  const [supportSummary, setSupportSummary] = useState('')
  const [supportSeverity, setSupportSeverity] = useState<'normal' | 'critical'>('normal')
  const [supportTicket, setSupportTicket] = useState<{ ticketId: string; state: string } | null>(null)
  const [lifecycleMessage, setLifecycleMessage] = useState('')
  const consentRef = useRef<HTMLDivElement>(null)

  // M-3: COMMERCIAL_ACCOUNT_REFRESH is the one call that republishes billing
  // events, so it must never run from the event listener below — that edge is
  // what turned refresh into a renderer⇔main⇔server loop. Events re-read via
  // the publish-free getters only; the full refresh stays on mount and on
  // explicit user actions.
  const readState = useCallback(async (refreshAccount: boolean) => {
    try {
      const authResult = asResult<AuthState>(await boundedRead(api()?.commercialAuth()))
      if (!authResult?.ok) {
        setError(authResult?.code ?? 'server_unavailable')
        return
      }
      setAuth(authResult.value)
      if (authResult.value.accountLifecycle === 'revoking') {
        setQuota(null)
        setConsents([])
        setError(null)
        return
      }
      if (!authResult.value.signedIn) {
        setQuota(null)
        setConsents([])
        setError(authResult.value.credentialStatus === 'unavailable'
          ? 'credential_unavailable'
          : null)
        return
      }
      const [accountResult, quotaResult, consentResult] = await Promise.all([
        refreshAccount ? api()?.commercialRefreshAccount() : undefined,
        api()?.commercialQuota(), api()?.commercialConsents()
      ].map(async (request) => (request
        ? asResult<unknown>(await boundedRead(request))
        : undefined)))
      if (accountResult?.ok) setAuth(accountResult.value as AuthState)
      if (quotaResult?.ok) setQuota(quotaResult.value as Quota)
      if (consentResult?.ok) setConsents(consentResult.value as Consent[])
      const failed = [accountResult, quotaResult, consentResult].find((result) => result && !result.ok)
      setError(failed && !failed.ok ? failed.code : null)
    } catch {
      setError('server_unavailable')
    }
  }, [])
  const load = useCallback(
    async () => readState(true), [readState])

  useEffect(() => {
    void load()
    return api()?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, () => void readState(false))
  }, [load, readState])

  useEffect(() => {
    if (auth?.credentialStatus !== 'loading') return
    const timer = window.setInterval(() => void readState(false), CREDENTIAL_HYDRATION_POLL_MS)
    return () => window.clearInterval(timer)
  }, [auth?.credentialStatus, readState])

  useEffect(() => {
    if (!focusConsent || !consentRef.current) return
    consentRef.current.scrollIntoView?.({ block: 'center' })
    consentRef.current.focus({ preventScroll: true })
  }, [consents, focusConsent])

  const login = async () => {
    setWorking(true)
    try {
      const result = asResult<undefined>(await boundedRead(api()?.commercialLogin()))
      if (!result?.ok) setError(result?.code ?? 'server_unavailable')
      else {
        setError(null)
        await load()
      }
    } catch {
      setError('server_unavailable')
    } finally {
      setWorking(false)
    }
  }
  const logout = async () => {
    setWorking(true)
    try {
      const result = asResult<undefined>(await boundedRead(api()?.commercialLogout()))
      if (!result?.ok) setError(result?.code ?? 'server_unavailable')
      else {
        setError(null)
        await load()
      }
    } catch {
      setError('server_unavailable')
    } finally {
      setWorking(false)
    }
  }
  const accept = async (consent: Consent) => {
    setWorking(true)
    const result = asResult<undefined>(await api()?.commercialAcceptConsents([consent]))
    setWorking(false)
    if (result?.ok) {
      await load()
      onAccountStateChanged?.()
    }
    else setError(result?.code)
  }
  const redeemAdmission = async () => {
    const token = campaignToken
    setCampaignToken('')
    setWorking(true)
    const result = asResult<{ admitted: true; idempotent: boolean }>(await api()?.commercialRedeemAdmission(token))
    setWorking(false)
    if (result?.ok) {
      setAdmitted(true)
      setError(null)
      void load()
    } else {
      setError(result?.code ?? 'admission_token_invalid')
    }
  }
  const createSupportTicket = async () => {
    setWorking(true)
    const result = asResult<{ ticketId: string; state: string }>(await api()?.commercialSupportCreate({
      contact: supportContact, severity: supportSeverity, summary: supportSummary
    }))
    setWorking(false)
    if (result?.ok) {
      setSupportTicket(result.value)
      setSupportSummary('')
      setError(null)
    } else setError(result?.code)
  }
  const refreshSupportTicket = async () => {
    if (!supportTicket) return
    setWorking(true)
    const result = asResult<{ ticketId: string; state: string }>(
      await api()?.commercialSupportStatus(supportTicket.ticketId)
    )
    setWorking(false)
    if (result?.ok) { setSupportTicket(result.value); setError(null) }
    else setError(result?.code)
  }
  const exportAccount = async () => {
    setWorking(true)
    const result = asResult<{ state: string; inventorySha256: string }>(await api()?.commercialAccountExport())
    setWorking(false)
    if (result?.ok) {
      setLifecycleMessage(t("エクスポート要求を受け付けました（状態: {0}）", "Export request received (status: {0}).", { 0: result.value.state }))
      setError(null)
    } else setError(result?.code)
  }
  const deleteAccount = async () => {
    setWorking(true)
    const result = asResult<{
      requestId: string
      cancelUntil: string
      purgeDueAt: string
      localCleanupWarning?: { code: 'local_cleanup_incomplete' }
    }>(
      await api()?.commercialAccountDelete('delete-account')
    )
    setWorking(false)
    if (result?.ok) {
      const acceptedMessage = t("削除要求を受け付けました。取消期限: {0}。通常データは{1}までに処理されます。", "Deletion request received. You can cancel until {0}. Standard data will be processed by {1}.", { 0: new Date(result.value.cancelUntil).toLocaleString(uiLanguage.locale), 1: new Date(result.value.purgeDueAt).toLocaleDateString(uiLanguage.locale) })
      const cleanupMessage = result.value.localCleanupWarning
        ? t(
            'このMacの終了処理を一部完了できませんでした。アプリを再起動し、必要であればサポートへ連絡してください。削除予約と取消期限は有効です。',
            'Some local cleanup on this Mac did not finish. Restart the app and contact support if needed. Your deletion request and cancellation deadline remain valid.'
          )
        : ''
      setLifecycleMessage(cleanupMessage === '' ? acceptedMessage : `${acceptedMessage} ${cleanupMessage}`)
      setAuth({ signedIn: false, profile: null })
      setError(null)
    } else setError(result?.code)
  }
  const cancelAccountDelete = async () => {
    setWorking(true)
    const result = asResult<{ state: 'cancelled' }>(await api()?.commercialAccountDeleteCancel('recover-account'))
    setWorking(false)
    if (result?.ok) { setLifecycleMessage(t('アカウント削除要求を取り消しました。会議セッションは自動復元されません。', 'Account deletion was cancelled. Meeting sessions are not restored automatically.')); void load() }
    else setError(result?.code)
  }
  if (auth?.accountLifecycle === 'revoking') {
    return (
      <section className="commercial-account-card" data-edition-marker="jido-commercial-edition" aria-busy="true">
        <div className="commercial-account-hero">
          <span className="commercial-account-avatar" aria-hidden="true">{t('人', 'U')}</span>
          <div>
            <h4>{t('ログアウト処理中', 'Signing out')}</h4>
            <p role="status">{t('会議とクラウド接続を安全に終了しています…', 'Safely ending the meeting and cloud connection…')}</p>
          </div>
        </div>
      </section>
    )
  }
  if (!auth?.signedIn) {
    return (
      <section className="commercial-account-card" data-edition-marker="jido-commercial-edition">
        <div className="commercial-account-hero">
          <span className="commercial-account-avatar" aria-hidden="true">{t('人', 'U')}</span>
          <div>
            <h4>{t('ログイン', 'Sign in')}</h4>
            <p>{t('翻訳・議事録の強化と同時通訳を利用できます。端末内の処理はログインなしで使えます。', 'Access enhanced translation, meeting notes, and simultaneous interpretation. On-device processing needs no account.')}</p>
          </div>
        </div>
        {lifecycleMessage && <p className="settings-note" role="status">{lifecycleMessage}</p>}
        <button className="primary commercial-login-action" disabled={working} onClick={() => void login()}>
          {working ? t('ブラウザを開いています…', 'Opening browser…') : t('ブラウザでログイン', 'Sign in with browser')}
        </button>
        <small className="commercial-account-footnote">{t('安全なブラウザ画面を開きます。', 'Opens a secure browser sign-in.')}</small>
        {error !== null && <ErrorNotice code={error} />}
      </section>
    )
  }
  const pendingConsents = consents.filter((consent) => !consent.acceptedAt)
  const showAdmission = quota !== null && !quota.entitledNow && !quota.blocked && !admitted
  const planLabel = auth.profile?.plan === 'Boost（UIプレビュー）'
    ? t('Boost（UIプレビュー）', 'Boost (UI preview)')
    : auth.profile?.plan
  return (
    <section className="commercial-account-card" data-edition-marker="jido-commercial-edition">
      <div className="commercial-account-hero">
        <span className="commercial-account-avatar" aria-hidden="true">{t('人', 'U')}</span>
        <div>
          <h4>{planLabel ?? t('アカウント', 'Account')}</h4>
          <p>{t('端末内は無料 · Boostはチケット', 'On-device is free · Boost by ticket')}</p>
        </div>
        <button className="secondary commercial-logout-action" disabled={working} onClick={() => void logout()}>{t('ログアウト', 'Sign out')}</button>
      </div>
      {quota && (
        <div className="commercial-usage-grid" aria-label={t('現在の利用状況', 'Current usage')}>
          <div><span>{t('残高', 'Balance')}</span><strong>¥{quota.balanceJpy.toLocaleString(uiLanguage.locale)}</strong></div>
          <div><span>{t('文字起こし・議事録', 'Transcription & minutes')}</span><strong>{runway(quota.estimatedSecondsByMode.listen, uiLanguage.language)}</strong></div>
          <div><span>{t('同時通訳', 'Simultaneous')}</span><strong>{runway(quota.estimatedSecondsByMode.simul, uiLanguage.language)}</strong></div>
        </div>
      )}
      <p className="commercial-pricing-notice" role="note">
        {t('端末内は無料です。Boost（クラウド）は1枚1,000円のチケットで使えます。現在は料金プレビューです。', 'On-device is free. Boost (cloud) uses 1,000-yen tickets. Pricing is currently a preview.')}
      </p>
      <details className="commercial-account-details">
        <summary>{t('残高の詳細', 'Balance details')}</summary>
        <p className="commercial-account-updated">{quota ? t('最終更新: {0}', 'Last updated: {0}', { 0: new Date(quota.computedAt).toLocaleString(uiLanguage.locale) }) : t('利用状況を確認しています', 'Checking usage')}</p>
        {quota?.expiryFacts.map((fact) => <p key={`${fact.grantId}:${fact.noticeWindow}`}>
          {t("クレジットは{0}に失効します（{1}日前）。通知は最善努力です。", "Credit expires on {0} ({1} days’ notice). Notifications are best effort.", { 0: new Date(fact.expiresAt).toLocaleDateString(uiLanguage.locale), 1: fact.noticeWindow === 'P14D' ? '14' : '3' })}
        </p>)}
      </details>
      {CURRENT_COMMERCIAL_PRICING_PREVIEW && CURRENT_COMMERCIAL_PRICING_PREVIEW.support.perks.length > 0 && (
        <details className="commercial-account-details" data-commercial-perks="cumulative-paid">
          <summary>{t('特典', 'Perks')}</summary>
          <ul className="commercial-perk-list">
            {perkViews(CURRENT_COMMERCIAL_PRICING_PREVIEW.support.perks, auth.profile?.featureEntitlements ?? [], uiLanguage.language, uiLanguage.locale).map((perk) => (
              <li key={perk.featureCode} data-perk-unlocked={perk.unlocked ? 'true' : 'false'}>
                <strong>{perk.name}</strong>{' '}<span>{perk.detail}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {showAdmission ? (
        <details className="commercial-account-details" data-commercial-admission="campaign-token">
          <summary>{t('招待コードを使う', 'Use an invitation code')}</summary>
          <p>{t('案内を受け取った方はコードを入力してください。', 'Enter the code from your invitation.')}</p>
          <label>{t('招待トークン', 'Invitation token')}{' '}
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={campaignToken}
              disabled={working}
              onChange={(event) => setCampaignToken(event.currentTarget.value)}
            />
          </label>{' '}
          <button className="link" disabled={working || campaignToken.length === 0} onClick={() => void redeemAdmission()}>
            {t('招待を確認する', 'Verify invitation')}
          </button>
        </details>
      ) : admitted ? <p className="settings-note" role="status">{t('招待の確認が完了しました。', 'Invitation verified.')}</p> : null}
      {pendingConsents.length > 0 && (
        <div ref={consentRef} id="settings-consent" className="settings-note commercial-required-action" tabIndex={-1}>
          <strong>{t('利用前の確認', 'Required before use')}</strong>
          <p>{t('クラウド通訳を使うには、現在の利用規約への同意が必要です。', 'Accept the current Terms before using cloud interpretation.')}</p>
          {pendingConsents.map((consent) => (
            <p key={consent.kind}>
              {t('利用規約', 'Terms')} ({t('版', 'version')} {consent.docVersion})
              {consent.documentUrl !== '' && <>{' '}<a href={consent.documentUrl} target="_blank" rel="noreferrer">{t('文面を読む', 'Read terms')}</a></>}
              {' '}<button className="link" disabled={working || consent.documentUrl === ''} onClick={() => void accept(consent)}>{t('利用規約に同意する', 'Accept terms')}</button>
            </p>
          ))}
          <details className="commercial-account-details">
            <summary>{t('データ送信と注意事項', 'Data sharing and important notes')}</summary>
            <p>{t('音声と文字はOpenAI APIへ送信され、標準APIの保持条件が適用されます。この提供条件にZDRは含まれません。', 'Audio and text are sent to the OpenAI API under its standard retention terms. Zero-data retention is not included.')}</p>
            <p>{t('用途や内容を検査せずに処理します。共有できない機密情報は送信せず、出力は独立して確認してください。本サービスは緊急対応や専門家助言ではなく、正確性・法令適合を保証しません。', 'We process requests without screening their purpose or content. Do not send confidential information you cannot share, and independently verify outputs. This service is not emergency response or professional advice and does not guarantee accuracy or legal compliance.')}</p>
          </details>
        </div>
      )}
      <details className="commercial-account-details" data-commercial-support-entry="bot-ticket">
        <summary>{t('サポート', 'Support')}</summary>
        <p>{t('アプリ内から24時間受付し、botが案内またはチケット・メールを作成します。有人対応は日本の平日10:00–18:00、重大事象の初動目標は24時間以内です。', 'In-app requests are accepted at any time. The bot provides guidance or creates a ticket and email. Human support operates 10:00–18:00 JST on Japanese business days, with a 24-hour initial-response target for critical issues.')}</p>
        <div className="commercial-support-fields">
          <label>{t('連絡先', 'Contact')} <input value={supportContact} maxLength={320} disabled={working} onChange={(event) => setSupportContact(event.currentTarget.value)} /></label>
          <label>{t('重要度', 'Severity')} <select value={supportSeverity} disabled={working} onChange={(event) => setSupportSeverity(event.currentTarget.value as 'normal' | 'critical')}><option value="normal">{t('通常', 'Normal')}</option><option value="critical">{t('重大', 'Critical')}</option></select></label>
          <label>{t('問い合わせ内容', 'Message')}<textarea value={supportSummary} maxLength={2000} disabled={working} onChange={(event) => setSupportSummary(event.currentTarget.value)} /></label>
        </div>
        <button type="button" disabled={working || supportContact.length < 3 || supportSummary.length === 0} onClick={() => void createSupportTicket()}>{t('チケットを作成', 'Create ticket')}</button>
        {supportTicket && <p role="status">{t('チケット', 'Ticket')} {supportTicket.ticketId} — {supportTicket.state}{' '}<button type="button" disabled={working} onClick={() => void refreshSupportTicket()}>{t('状態を更新', 'Refresh status')}</button></p>}
      </details>
      <details className="commercial-account-details" data-commercial-account-lifecycle>
        <summary>{t('データとアカウント', 'Data & account')}</summary>
        <p>{t('アカウントデータのエクスポートと削除を要求できます。クラウドアカウントを削除しても、このMacの会議履歴は削除されません。', 'You can request an export or deletion of your account data. Deleting the cloud account does not remove meeting history stored on this Mac.')}</p>
        <div className="commercial-account-detail-actions">
          <button type="button" disabled={working} onClick={() => void exportAccount()}>{t('アカウントデータをエクスポート', 'Export account data')}</button>
          {auth.profile?.accountState === 'closing'
            ? <button type="button" disabled={working} onClick={() => void cancelAccountDelete()}>{t('削除要求を取り消す', 'Cancel deletion request')}</button>
            : <button type="button" disabled={working} onClick={() => void deleteAccount()}>{t('アカウント削除を要求', 'Request account deletion')}</button>}
        </div>
        <p>{t('削除要求には直近の再認証が必要です。要求後は直ちにセッションと新規購入を停止し、7日間の取消期間後に通常データを処理します。', 'Deletion requires recent reauthentication. Sessions and new purchases stop immediately; standard data is processed after a seven-day cancellation window.')}</p>
        {lifecycleMessage && <p role="status">{lifecycleMessage}</p>}
      </details>
      {error !== null && <ErrorNotice code={error} onRetry={() => void load()} />}
    </section>
  )
}
