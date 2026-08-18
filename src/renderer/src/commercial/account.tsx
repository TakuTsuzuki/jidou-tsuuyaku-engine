import { useCallback, useEffect, useState } from 'react'
import { getCommercialErrorCopy } from './errorCopy'
import { IPC } from '@shared/ipc'

interface Profile {
  accountState: string
  plan: string | null
  subscriptionStatus: string | null
  nextBillingAt: string | null
}
interface AuthState { signedIn: boolean; profile: Profile | null }
interface Quota {
  balanceJpy: number
  estimatedSecondsByMode: { listen: number; consecutive: number; simul: number }
  warnLevel: 90 | 20 | 10 | 5 | null
  computedAt: string
}
interface Consent { kind: string; docVersion: string; docHash: string; acceptedAt: string | null }
interface Catalog { amountJpy: number; sen: number; priceVersion: string }
type Result<T> = { ok: true; value: T } | { ok: false; code: unknown }

const api = () => window.cockpit
const asResult = <T,>(value: unknown): Result<T> => value as Result<T>
const minutes = (seconds: number) => Math.max(0, Math.ceil(seconds / 60))

function ErrorNotice({ code }: { code: unknown }): React.JSX.Element {
  const copy = getCommercialErrorCopy(code)
  return <p className="settings-note" role="alert"><strong>{copy.title}</strong> — {copy.action}</p>
}

export function CommercialHeaderStatus(): React.JSX.Element | null {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [quota, setQuota] = useState<Quota | null>(null)
  const [error, setError] = useState<unknown>(null)

  const refresh = useCallback(async () => {
    const authResult = asResult<AuthState>(await api()?.commercialAuth())
    if (!authResult?.ok) return
    setAuth(authResult.value)
    if (!authResult.value.signedIn) return
    const quotaResult = asResult<Quota>(await api()?.commercialQuota())
    if (quotaResult?.ok) { setQuota(quotaResult.value); setError(null) }
    else if (quotaResult) setError(quotaResult.code)
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    const off = api()?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, () => void refresh())
    return () => {
      window.clearInterval(timer)
      off?.()
    }
  }, [refresh])

  if (!auth) return null
  if (!auth.signedIn) {
    return <button className="badge badge-link" onClick={() => void api()?.commercialLogin()}>ログイン</button>
  }
  if (error) return <span className="badge mode-note">{getCommercialErrorCopy(error).title}</span>
  if (!quota) return <span className="badge mode-note">残高を確認中</span>
  const remaining = minutes(quota.estimatedSecondsByMode.listen)
  return (
    <span className={`badge ${quota.warnLevel ? 'cloud' : 'ok'}`} title={`最終更新: ${quota.computedAt}`}>
      残り約{remaining}分{quota.warnLevel ? `（残り${quota.warnLevel}分警告）` : ''}
    </span>
  )
}

export function CommercialAccountSettings(): React.JSX.Element {
  const [auth, setAuth] = useState<AuthState | null>(null)
  const [quota, setQuota] = useState<Quota | null>(null)
  const [consents, setConsents] = useState<Consent[]>([])
  const [catalog, setCatalog] = useState<Catalog[]>([])
  const [error, setError] = useState<unknown>(null)
  const [confirming, setConfirming] = useState(false)
  const [working, setWorking] = useState(false)

  const load = useCallback(async () => {
    const authResult = asResult<AuthState>(await api()?.commercialAuth())
    if (!authResult?.ok) return
    setAuth(authResult.value)
    if (!authResult.value.signedIn) return
    const [accountResult, quotaResult, consentResult, catalogResult] = await Promise.all([
      api()?.commercialRefreshAccount(), api()?.commercialQuota(), api()?.commercialConsents(), api()?.commercialCatalog()
    ].map(async (request) => asResult<unknown>(await request)))
    if (accountResult?.ok) setAuth(accountResult.value as AuthState)
    if (quotaResult?.ok) setQuota(quotaResult.value as Quota)
    if (consentResult?.ok) setConsents(consentResult.value as Consent[])
    if (catalogResult?.ok) setCatalog(catalogResult.value as Catalog[])
    const failed = [accountResult, quotaResult, consentResult, catalogResult].find((result) => result && !result.ok)
    setError(failed && !failed.ok ? failed.code : null)
  }, [])

  useEffect(() => {
    void load()
    return api()?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, () => void load())
  }, [load])

  const login = async () => {
    setWorking(true)
    const result = asResult<undefined>(await api()?.commercialLogin())
    setWorking(false)
    if (!result?.ok) setError(result?.code)
  }
  const accept = async () => {
    setWorking(true)
    const result = asResult<undefined>(await api()?.commercialAcceptConsents(consents.filter((consent) => !consent.acceptedAt)))
    setWorking(false)
    if (result?.ok) void load()
    else setError(result?.code)
  }
  const purchase = async () => {
    setWorking(true)
    const result = asResult<undefined>(await api()?.commercialPurchasePack())
    setWorking(false)
    setConfirming(false)
    if (!result?.ok) setError(result?.code)
  }

  if (!auth?.signedIn) {
    return <section data-edition-marker="jido-commercial-edition"><h4>アカウント</h4><p className="settings-note">Commercialアカウントでログインしてください。</p><button className="link" disabled={working} onClick={() => void login()}>ブラウザでログイン</button>{error !== null && <ErrorNotice code={error} />}</section>
  }
  const pendingConsents = consents.filter((consent) => !consent.acceptedAt)
  const pack = catalog[0]
  return (
    <section data-edition-marker="jido-commercial-edition">
      <h4>Commercialアカウント</h4>
      <p className="settings-note">状態: {auth.profile?.accountState ?? '確認中'}。トークンはこの画面へ公開されません。</p>
      {quota && <p className="settings-note">残高 ¥{quota.balanceJpy.toLocaleString('ja-JP')} / 残り約{minutes(quota.estimatedSecondsByMode.listen)}分（最終更新: {quota.computedAt}）{quota.warnLevel ? ` / 残り${quota.warnLevel}分警告` : ''}</p>}
      {pendingConsents.length > 0 && <div className="settings-note"><p>現行文面への同意が必要です: {pendingConsents.map((consent) => `${consent.kind} (${consent.docVersion})`).join('、')}</p><button className="link" disabled={working} onClick={() => void accept()}>必要な文面に同意する</button></div>}
      {pack && !confirming && <button className="link" disabled={working} onClick={() => setConfirming(true)}>packを購入（¥{pack.amountJpy.toLocaleString('ja-JP')}）</button>}
      {confirming && pack && <div className="settings-note"><p>¥{pack.amountJpy.toLocaleString('ja-JP')}のpackを購入します。カード情報はStripeの外部ブラウザ画面で入力します。</p><button className="link" disabled={working} onClick={() => void purchase()}>外部ブラウザで購入を続ける</button>{' '}<button className="link" disabled={working} onClick={() => setConfirming(false)}>戻る</button></div>}
      <p><button className="link" disabled={working} onClick={() => { void api()?.commercialLogout(); void load() }}>ログアウト</button></p>
      {error !== null && <ErrorNotice code={error} />}
    </section>
  )
}
