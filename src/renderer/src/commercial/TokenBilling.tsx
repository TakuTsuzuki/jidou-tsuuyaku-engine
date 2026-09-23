import { CommercialBillingStagingNotice } from './StagingNotice'
import { useCallback, useEffect, useRef, useState } from 'react'
import { IPC } from '@shared/ipc'
import type { BillingCatalog, TokenBillingResult, TokenBillingSnapshot } from '@shared/billing/tokenBilling'
import { TokenBillingSurface } from '../billing/TokenBillingSurface'
import type { AccountBillingSurfaceProps } from '../billing/AccountBillingSurface'
const empty = (): TokenBillingSnapshot => ({ balance: null, source: 'monthly', watching: false, checkout: 'idle', error: null })

export function CommercialTokenBilling(): React.JSX.Element {
  const [snapshot, setSnapshot] = useState(empty)
  const [catalog, setCatalog] = useState<BillingCatalog | null>(null)
  const [busy, setBusy] = useState(false)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++generation.current
    try {
      const api = window.cockpit
      const [state, products] = await Promise.all([api?.commercialBillingRecheck(), api?.commercialBillingCatalog()]) as
        [TokenBillingResult<TokenBillingSnapshot> | undefined, TokenBillingResult<BillingCatalog> | undefined]
      if (current !== generation.current) return
      if (state?.ok) setSnapshot(state.value)
      if (products?.ok) setCatalog(products.value)
      else setSnapshot(s => ({ ...s, error: products?.code ?? 'server_unavailable' }))
    } catch { if (current === generation.current) setSnapshot(s => ({ ...s, error: 'server_unavailable' })) }
  }, [])
  useEffect(() => {
    void refresh()
    const unsubscribe = window.cockpit?.on(IPC.M2R.COMMERCIAL_RELAY_EVENT, payload => {
      const event = payload as { type?: string; snapshot?: TokenBillingSnapshot }
      if (event.type === 'token_billing' && event.snapshot) setSnapshot(event.snapshot)
      if (event.type === 'account_invalidated') {
        generation.current++; setSnapshot(empty()); setCatalog(null)
      }
    })
    return () => { generation.current++; unsubscribe?.() }
  }, [refresh])
  const run = async (operation: () => Promise<unknown> | undefined) => {
    const current = generation.current
    setBusy(true)
    try {
      const result = await operation() as TokenBillingResult | undefined
      if (current === generation.current && !result?.ok) setSnapshot(s => ({ ...s, error: result?.code ?? 'server_unavailable' }))
    } catch { if (current === generation.current) setSnapshot(s => ({ ...s, error: 'server_unavailable' })) }
    finally { setBusy(false) }
  }
  return <>
    <CommercialBillingStagingNotice />
    <TokenBillingSurface snapshot={snapshot} catalog={catalog} busy={busy}
    onRefresh={() => void refresh()} onCheckout={sku => void run(() => window.cockpit?.commercialBillingConfirm(sku))}
    onPortal={() => void run(() => window.cockpit?.commercialBillingPortal())}
    onSelectSource={source => void run(() => window.cockpit?.commercialBillingSource(source))}
    onNewPurchase={() => void run(() => window.cockpit?.commercialBillingReopen())} />
  </>
}

export function CommercialBillingSheet({ onClose, returnFocusRef }: AccountBillingSurfaceProps): React.JSX.Element {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => { ref.current?.focus(); return () => returnFocusRef?.current?.focus() }, [returnFocusRef])
  return <aside ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-label="料金と利用状況" data-billing-shared-root="account" data-billing-presentation="decision"
    style={{ maxHeight: '90vh', overflow: 'auto', padding: 24, width: 'min(560px, 95vw)' }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); onClose() }
      if (event.key === 'Tab') {
        const controls = [...(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled)') ?? [])]
        const first = controls[0], last = controls.at(-1)
        if (event.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
    <h2>料金と利用状況</h2><button type="button" aria-label="閉じる" onClick={onClose}><span aria-hidden="true">×</span></button>
    <CommercialTokenBilling />
  </aside>
}
