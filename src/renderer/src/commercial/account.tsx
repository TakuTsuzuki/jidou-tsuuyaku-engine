import { useCallback, useEffect, useState } from 'react'
import type { EditionHeaderStatusProps } from '../edition/types'
import { getCommercialErrorCopy } from './errorCopy'
import { IPC } from '@shared/ipc'
import { LOCAL_MEETING_RETENTION_DISCLOSURE_JA } from '@shared/retention'
import { parseMoneySnapshot } from '../billing/types'

interface Profile {
  accountState: string
  plan: string | null
  subscriptionStatus: string | null
  nextBillingAt: string | null
}
interface AuthState {
  signedIn: boolean
  profile: Profile | null
  credentialStatus?: 'loading' | 'available' | 'missing' | 'unavailable'
}
interface Quota {
  entitledNow: boolean
  blocked: boolean
  balanceJpy: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
  warnLevel: 90 | 20 | 10 | 5 | null
  computedAt: string
  expiryFacts: Array<{ grantId: string; expiresAt: string; noticeWindow: 'P14D' | 'P3D'; delivery: 'best-effort-in-app' }>
}
type HeaderQuota = Pick<Quota, 'entitledNow' | 'blocked' | 'estimatedSecondsByMode' | 'warnLevel' | 'computedAt'>
type HeaderMoneyUpdate = Pick<HeaderQuota, 'estimatedSecondsByMode' | 'warnLevel' | 'computedAt'>
interface Consent { kind: 'terms'; docVersion: string; docHash: string; documentUrl: string; acceptedAt: string | null }
type Result<T> = { ok: true; value: T } | { ok: false; code: unknown }

const COMMERCIAL_READINESS_TIMEOUT_MS = 8_000
const CREDENTIAL_HYDRATION_POLL_MS = 200

const api = () => window.cockpit
const asResult = <T,>(value: unknown): Result<T> => value as Result<T>
const minutes = (seconds: number) => Math.max(0, Math.ceil(seconds / 60))

function headerQuotaFromRelayEvent(payload: unknown): HeaderMoneyUpdate | null {
  if (typeof payload !== 'object' || payload === null ||
    (payload as { type?: unknown }).type !== 'money_snapshot') return null
  const money = parseMoneySnapshot((payload as { money?: unknown }).money)
  if (!money || money.kind !== 'commercial_balance' || money.freshness.kind === 'unavailable') return null
  return {
    estimatedSecondsByMode: money.estimatedSecondsByMode,
    warnLevel: money.warnLevelByMode.listen,
    computedAt: money.freshness.computedAt
  }
}

const commercialErrorCopy = (code: unknown) => code === 'credential_unavailable'
  ? {
      title: '保存済みのログイン情報を読み込めません',
      action: 'ログインボタンからブラウザでログインし直す',
      retryable: true
    }
  : getCommercialErrorCopy(code)

function ErrorNotice({ code }: { code: unknown }): React.JSX.Element {
  const copy = commercialErrorCopy(code)
  return <p className="settings-note" role="alert"><strong>{copy.title}</strong> — {copy.action}</p>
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

export function CommercialHeaderStatus({
  status,
  onOpenBilling,
  billingButtonRef
}: EditionHeaderStatusProps = {}): React.JSX.Element {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [quota, setQuota] = useState<HeaderQuota | null>(null)
  const [readError, setReadError] = useState<unknown>(null)
  const [loginError, setLoginError] = useState<unknown>(null)
  const [loginWorking, setLoginWorking] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const authResult = asResult<AuthState>(await boundedRead(api()?.commercialAuth()))
      if (!authResult?.ok) {
        setAuth(null)
        setReadError(authResult?.code ?? 'server_unavailable')
        return
      }
      setAuth(authResult.value)
      if (!authResult.value.signedIn) {
        setQuota(null)
        setReadError(authResult.value.credentialStatus === 'unavailable'
          ? 'credential_unavailable'
          : null)
        return
      }
      setReadError(null)
      const quotaResult = asResult<Quota>(await boundedRead(api()?.commercialQuota()))
      if (quotaResult?.ok) {
        setQuota(quotaResult.value)
        setReadError(null)
      } else {
        setReadError(quotaResult?.code ?? 'server_unavailable')
      }
    } catch {
      setReadError('server_unavailable')
    }
  }, [])

  const login = useCallback(async () => {
    if (loginWorking) return
    setLoginWorking(true)
    setLoginError(null)
    try {
      const result = asResult<undefined>(await boundedRead(api()?.commercialLogin()))
      if (!result?.ok) setLoginError(result?.code ?? 'server_unavailable')
    } catch {
      setLoginError('server_unavailable')
    } finally {
      setLoginWorking(false)
    }
  }, [loginWorking])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    const off = api()?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, (payload) => {
      const next = headerQuotaFromRelayEvent(payload)
      if (!next) return
      setQuota((current) => current ? { ...current, ...next } : null)
    })
    return () => {
      window.clearInterval(timer)
      off?.()
    }
  }, [refresh])

  useEffect(() => {
    if (auth?.credentialStatus !== 'loading') return
    const timer = window.setInterval(() => void refresh(), CREDENTIAL_HYDRATION_POLL_MS)
    return () => window.clearInterval(timer)
  }, [auth?.credentialStatus, refresh])

  const signedIn = auth?.signedIn === true
  const hasReadError = readError != null
  const preferredMode = status?.processingMode === 'cloud' ? 'cloud' : 'local'
  const entitled = signedIn && quota?.entitledNow === true && quota.blocked === false &&
    quota.estimatedSecondsByMode.listen > 0
  const availability = !signedIn
    ? 'login-required'
    : hasReadError
      ? 'unavailable'
      : quota
        ? entitled ? 'available' : 'unavailable'
        : 'checking'
  const effectiveMode = availability === 'checking'
    ? 'checking'
    : availability === 'available' && preferredMode === 'cloud'
      ? 'cloud'
      : 'local'
  const serviceLabel = effectiveMode === 'checking'
    ? 'クラウド利用を確認中'
    : effectiveMode === 'cloud'
      ? 'クラウド処理'
      : 'ローカル処理'
  const serviceTitle = availability === 'login-required'
    ? 'クラウド機能はログイン後に利用できます。現在はローカルで処理します。'
    : availability === 'checking'
      ? '利用資格と残高を確認しています。確認中はクラウド処理を利用可能とは表示しません。'
      : availability === 'available'
        ? effectiveMode === 'cloud'
          ? 'クラウド機能を利用しています。'
          : 'クラウド機能は利用できます。現在はローカルで処理しています。'
        : 'クラウド機能を利用できないため、ローカルで処理します。'
  const issue = loginError
    ? commercialErrorCopy(loginError).title
    : hasReadError
      ? signedIn ? '利用状況を確認できません' : commercialErrorCopy(readError).title
      : null
  const quotaLabel = quota
    ? entitled ? `残り約${minutes(quota.estimatedSecondsByMode.listen)}分` : 'チャージ'
    : '利用状況'
  const quotaAccessibleName = quota
    ? entitled
      ? `料金と利用状況。残り約${minutes(quota.estimatedSecondsByMode.listen)}分${quota.warnLevel ? `。残り${quota.warnLevel}分警告` : ''}`
      : '残高がありません。料金と利用状況を開いてチャージ'
    : '料金と利用状況。確認中'

  return (
    <div className="commercial-header-status" data-commercial-header-status>
      <span
        className={`header-service-state is-${effectiveMode}`}
        data-commercial-processing-mode={effectiveMode}
        data-commercial-cloud-availability={availability}
        title={serviceTitle}
        role={effectiveMode === 'checking' ? 'status' : undefined}
      >
        <span className="header-service-dot" aria-hidden="true" />
        <span>{serviceLabel}</span>
      </span>
      {issue && (
        <span className="commercial-account-note" role="alert" title={issue}>{issue}</span>
      )}
      {!signedIn && (
        <button
          className="commercial-account-action"
          data-commercial-account-action
          data-billing-truthful="edition"
          disabled={loginWorking}
          onClick={() => void login()}
        >
          {loginWorking ? 'ブラウザを開いています…' : 'ログイン'}
        </button>
      )}
      {signedIn && hasReadError && (
        <button
          className="commercial-account-action is-warning"
          data-commercial-account-action
          data-billing-truthful="edition"
          onClick={() => void refresh()}
        >
          再確認
        </button>
      )}
      {signedIn && !hasReadError && (
        <button
          ref={billingButtonRef}
          className={`commercial-account-action ${quota?.warnLevel || (quota && !entitled) ? 'is-warning' : ''}`}
          data-commercial-account-action
          data-billing-truthful="edition"
          aria-label={quotaAccessibleName}
          title={quota ? `最終更新: ${quota.computedAt}` : '料金と利用状況を開く'}
          onClick={onOpenBilling}
        >
          {quotaLabel}
        </button>
      )}
    </div>
  )
}

export function CommercialAccountSettings(): React.JSX.Element {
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

  const login = async () => {
    setWorking(true)
    try {
      const result = asResult<undefined>(await boundedRead(api()?.commercialLogin()))
      if (!result?.ok) setError(result?.code ?? 'server_unavailable')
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
    if (result?.ok) void load()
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
      setLifecycleMessage(`エクスポート要求を受け付けました（状態: ${result.value.state}）`)
      setError(null)
    } else setError(result?.code)
  }
  const deleteAccount = async () => {
    setWorking(true)
    const result = asResult<{ requestId: string; cancelUntil: string; purgeDueAt: string }>(
      await api()?.commercialAccountDelete('delete-account')
    )
    setWorking(false)
    if (result?.ok) {
      setLifecycleMessage(`削除要求を受け付けました。取消期限: ${new Date(result.value.cancelUntil).toLocaleString('ja-JP')}。通常データは${new Date(result.value.purgeDueAt).toLocaleDateString('ja-JP')}までに処理されます。`)
      setAuth({ signedIn: false, profile: null })
      setError(null)
    } else setError(result?.code)
  }
  const cancelAccountDelete = async () => {
    setWorking(true)
    const result = asResult<{ state: 'cancelled' }>(await api()?.commercialAccountDeleteCancel('recover-account'))
    setWorking(false)
    if (result?.ok) { setLifecycleMessage('アカウント削除要求を取り消しました。会議セッションは自動復元されません。'); void load() }
    else setError(result?.code)
  }
  if (!auth?.signedIn) {
    return <section data-edition-marker="jido-commercial-edition"><h4>アカウント</h4><p className="settings-note">Commercialアカウントでログインしてください。</p>{lifecycleMessage && <p className="settings-note" role="status">{lifecycleMessage}</p>}<button className="link" disabled={working} onClick={() => void login()}>ブラウザでログイン</button>{error !== null && <ErrorNotice code={error} />}</section>
  }
  const pendingConsents = consents.filter((consent) => !consent.acceptedAt)
  return (
    <section data-edition-marker="jido-commercial-edition">
      <h4>Commercialアカウント</h4>
      <p className="settings-note">状態: {auth.profile?.accountState ?? '確認中'}。トークンはこの画面へ公開されません。</p>
      <p className="settings-note">{LOCAL_MEETING_RETENTION_DISCLOSURE_JA}</p>
      {quota && <p className="settings-note">残高 ¥{quota.balanceJpy.toLocaleString('ja-JP')} / 残り約{minutes(quota.estimatedSecondsByMode.listen)}分（最終更新: {quota.computedAt}）{quota.warnLevel ? ` / 残り${quota.warnLevel}分警告` : ''}</p>}
      {quota?.expiryFacts.map((fact) => <p className="settings-note" key={`${fact.grantId}:${fact.noticeWindow}`}>
        クレジットは{new Date(fact.expiresAt).toLocaleDateString('ja-JP')}に失効します（{fact.noticeWindow === 'P14D' ? '14' : '3'}日前）。アプリ起動時の最善努力通知で、到達は保証されません。
      </p>)}
      {!admitted ? (
        <div className="settings-note" data-commercial-admission="campaign-token">
          <p>有料クローズドβの共有招待トークンを入力してください。</p>
          <label>招待トークン{' '}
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
            招待を確認する
          </button>
        </div>
      ) : <p className="settings-note" role="status">招待の確認が完了しました。</p>}
      {pendingConsents.length > 0 && (
        <div className="settings-note">
          <p>クラウド通訳の利用には通常の利用規約への同意が必要です。用途や内容を検査せず、医療・法務を一律に禁止しません。</p>
          <p>音声と文字は外部のOpenAI APIへ送信されます。標準APIの保持条件が適用され、ZDRはこの提供条件ではありません。送信したくない機密情報を入力せず、出力は独立して確認してください。本サービスは緊急対応や専門家助言ではなく、正確性・法令適合を保証しません。</p>
          {pendingConsents.map((consent) => (
            <p key={consent.kind}>
              利用規約（版 {consent.docVersion}）
              {consent.documentUrl !== '' && <>{' '}<a href={consent.documentUrl} target="_blank" rel="noreferrer">文面を読む</a></>}
              {' '}<button className="link" disabled={working || consent.documentUrl === ''} onClick={() => void accept(consent)}>利用規約に同意する</button>
            </p>
          ))}
        </div>
      )}
      <div className="settings-note" data-commercial-support-entry="bot-ticket">
        <p>サポート: アプリ内から24時間受付し、botが案内またはチケット・メールを作成します。状態も同じ窓口で確認できます。</p>
        <p>有人対応は日本の平日10:00–18:00、重大事象の初動目標は24時間以内です。botは返金・クレジット・アカウントを変更できません。</p>
        <label>連絡先 <input value={supportContact} maxLength={320} disabled={working} onChange={(event) => setSupportContact(event.currentTarget.value)} /></label>{' '}
        <label>重要度 <select value={supportSeverity} disabled={working} onChange={(event) => setSupportSeverity(event.currentTarget.value as 'normal' | 'critical')}><option value="normal">通常</option><option value="critical">重大</option></select></label>
        <p><label>問い合わせ内容<br /><textarea value={supportSummary} maxLength={2000} disabled={working} onChange={(event) => setSupportSummary(event.currentTarget.value)} /></label></p>
        <button type="button" disabled={working || supportContact.length < 3 || supportSummary.length === 0} onClick={() => void createSupportTicket()}>チケットを作成</button>
        {supportTicket && <p role="status">チケット {supportTicket.ticketId} — {supportTicket.state}{' '}<button type="button" disabled={working} onClick={() => void refreshSupportTicket()}>状態を更新</button></p>}
      </div>
      <div className="settings-note" data-commercial-account-lifecycle>
        <p>アカウントデータのエクスポートと削除を要求できます。クラウドアカウントを削除しても、このMacの会議履歴は削除されません。</p>
        <button type="button" disabled={working} onClick={() => void exportAccount()}>アカウントデータをエクスポート</button>{' '}
        {auth.profile?.accountState === 'closing'
          ? <button type="button" disabled={working} onClick={() => void cancelAccountDelete()}>削除要求を取り消す</button>
          : <button type="button" disabled={working} onClick={() => void deleteAccount()}>アカウント削除を要求</button>}
        <p>削除要求には直近の再認証が必要です。未充足の場合は再ログインしてから実行してください。要求後は直ちにセッションと新規購入・provider effectを停止し、7日間の取消期間後に通常データを処理します。</p>
        {lifecycleMessage && <p role="status">{lifecycleMessage}</p>}
      </div>
      <p><button className="link" disabled={working} onClick={() => { void api()?.commercialLogout(); void load() }}>ログアウト</button></p>
      {error !== null && <ErrorNotice code={error} />}
    </section>
  )
}
