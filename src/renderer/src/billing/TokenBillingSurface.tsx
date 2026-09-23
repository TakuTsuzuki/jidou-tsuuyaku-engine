import type { BillingCatalog, BillingSource, TokenBillingSnapshot } from '@shared/billing/tokenBilling'
import { tokenCount, usagePercent, relayStopCopy } from '@shared/billing/tokenBilling'

export interface TokenBillingSurfaceProps {
  snapshot: TokenBillingSnapshot; catalog: BillingCatalog | null; busy: boolean
  onSelectSource(source: BillingSource): void; onCheckout(sku: string): void
  onPortal(): void; onRefresh(): void; onNewPurchase(): void
}
const stops = {
  active: '', exhausted_tokens: '月額のトークン上限に達しました。', exhausted_uses: '月額の回数上限に達しました。',
  no_subscription: '有効な月額契約がありません。', payment_issue: '月額のお支払い状況を確認してください。'
}
export function billingErrorCopy(code: string): string {
  switch (code) {
    case 'stale_token': return 'ログインし直してください。'
    case 'subscription_already_exists': return '月額契約はすでにあります。「契約・支払いを管理」から確認してください。'
    case 'subscription_checkout_pending': return '月額のお支払い手続きが進行中です。開いている決済画面を確認してください。'
    case 'customer_not_found': return 'まだ管理できるお支払い情報がありません。'
    case 'checkout_pending': return '先に開始した購入を確認してください。'
    case 'checkout_expired': return '決済画面の期限が切れました。残量を確認してから、必要な購入をやり直してください。'
    case 'unknown_product': return 'この商品は現在購入できません。「もう一度確認」で商品を更新してください。'
    default: return '現在確認できません。少し待ってからもう一度お試しください。'
  }
}
const date = (value: string) => new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date(value))
const resetDate = (value: string) => new Intl.DateTimeFormat('ja-JP', {
  timeZone: 'Asia/Tokyo', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
}).format(new Date(value))

/** Presentation only: no IPC, URL, auth, purchase authority or source state lives here. */
export function TokenBillingSurface({ snapshot, catalog, busy, onSelectSource, onCheckout, onPortal, onRefresh, onNewPurchase }: TokenBillingSurfaceProps): React.JSX.Element {
  const b = snapshot.balance, m = b?.monthly
  const monthlyStopped = snapshot.relayStop?.source === 'monthly' &&
    ['monthly_tokens_exhausted', 'monthly_uses_exhausted', 'no_active_subscription', 'payment_issue'].includes(snapshot.relayStop.reason)
  return <section className="token-billing" aria-label="料金と利用状況">
    {snapshot.relayStop && <p role="status">{relayStopCopy(snapshot.relayStop.reason)} 利用可能なローカル処理で続行しています。</p>}
    {monthlyStopped && <p>{b && b.prepaid.available_micro > 0
      ? '追加トークンで続けるか、追加購入をご確認ください。再開はクラウド操作から行ってください。'
      : '追加購入をご確認ください。再開はクラウド操作から行ってください。'}</p>}
    {snapshot.runway && <details><summary>音声の処理条件</summary>
      <p>入力音声 {snapshot.runway.inputWindowSeconds}秒を予約し、残り{snapshot.runway.refillAtRemainingSeconds}秒で補充します。これは残り利用時間ではありません。</p>
    </details>}
    {m && <>
      <h3>月額の利用状況</h3>
      <p>トークン 使用済み {tokenCount(m.tokens_used_micro)} / {tokenCount(m.tokens_limit_micro)}</p>
      <progress aria-label="月額トークン" max={100} value={usagePercent(m.tokens_used_micro, m.tokens_limit_micro)} style={{ width: '100%' }} />
      <p>残り{tokenCount(Math.max(0, m.tokens_limit_micro - m.tokens_used_micro - m.tokens_held_micro))} トークン</p>
      <p>回数 使用済み {m.uses_used.toLocaleString('ja-JP')} / {m.uses_limit.toLocaleString('ja-JP')}</p>
      <progress aria-label="月額回数" max={100} value={usagePercent(m.uses_used, m.uses_limit)} style={{ width: '100%' }} />
      <p>次回 {resetDate(m.resets_at)}（日本時間）</p>
      <p>支払い済み利用期限: {m.paid_through ? `${date(m.paid_through)}（日本時間）` : 'なし'}</p>
      {m.status !== 'active' && <p role="status">{stops[m.status]}</p>}
    </>}
    {b ? <>
      <h3>追加購入分</h3>
      <p><strong>残り{tokenCount(b.prepaid.available_micro)} トークン</strong></p>
      {b.prepaid.grants.map((grant, index) => <p key={`${grant.source_id}:${index}`}>残り{tokenCount(grant.remaining_micro)} トークン — 期限 {date(grant.expires_at)}（日本時間）</p>)}
      {snapshot.source === 'prepaid' ? <>
        <p role="status">次に開始するクラウド操作で追加トークンを使います。</p>
        <button type="button" disabled={busy} onClick={() => onSelectSource('monthly')}>月額枠に戻す</button>
      </> : (snapshot.relayStop ? monthlyStopped : m?.status !== 'active') && b.prepaid.available_micro > 0 &&
        <button type="button" disabled={busy} onClick={() => onSelectSource('prepaid')}>追加トークンで続ける</button>}
      <p className="settings-note">残量は最終確認時の値です。実際に利用できるかは開始時に確認します。</p>
      <small>最終確認 {date(b.as_of)}（日本時間）</small>
    </> : <p>残量を確認してください。</p>}
    {snapshot.error && <p role="alert">{billingErrorCopy(snapshot.error)}</p>}
    {snapshot.watching && <p role="status">支払い後の利用状況を確認しています…</p>}
    {snapshot.checkout === 'unknown' && <>
      <p role="status">購入開始の応答を確認できません。同じ購入を再確認してください。</p>
      {snapshot.pendingSku && <button type="button" disabled={busy} onClick={() => onCheckout(snapshot.pendingSku!)}>同じ購入を再確認</button>}
    </>}
    {snapshot.checkout === 'open' && <p role="status">ブラウザでお支払いを進めてください。戻っただけでは購入は確定しません。</p>}
    <div className="commercial-account-detail-actions">
      <button type="button" disabled={busy} onClick={onRefresh}>もう一度確認</button>
      <button type="button" disabled={busy} onClick={onPortal}>契約・支払いを管理</button>
    </div>
    {catalog && <section aria-label="購入">
      <h3>月額・追加購入</h3>
      {catalog.products.map(product => <div className="billing-entry" key={product.sku}>
        <div>{product.mode === 'subscription'
          ? `月額 ${tokenCount(product.tokens_micro)} トークン・${product.monthly_uses.toLocaleString('ja-JP')}回`
          : `追加 ${tokenCount(product.tokens_micro)} トークン・${product.valid_days}日間`}</div>
        <button type="button" disabled={busy} onClick={() => onCheckout(product.sku)}>
          {product.mode === 'subscription' ? '月額を申し込む' : '追加購入'} ¥{product.amount_jpy.toLocaleString('ja-JP')}{product.mode === 'subscription' ? '/月' : ''}
        </button>
      </div>)}
      {snapshot.checkout === 'open' && <button type="button" disabled={busy || snapshot.watching} onClick={onNewPurchase}>反映を確認し、別の購入を始める</button>}
    </section>}
  </section>
}
