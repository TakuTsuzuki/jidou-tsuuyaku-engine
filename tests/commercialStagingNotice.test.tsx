import { initialBillingState } from '../src/renderer/src/billing/reducer'
import { act, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { CommercialAccountSettings, CommercialHeaderStatus } from '../src/renderer/src/commercial/account'
import { CommercialBillingSheet } from '../src/renderer/src/commercial/TokenBilling'
import { CommercialBillingStagingNotice } from '../src/renderer/src/commercial/StagingNotice'
import { EditionCredentialSettings, EditionHeaderStatus } from '../src/renderer/src/personal/edition'

vi.mock('../src/renderer/src/language/UiLanguageProvider', () => ({
  useUiLanguage: () => ({ text: (ja: string) => ja, language: 'ja' })
}))
vi.mock('../src/renderer/src/billing/PricingModelProvider', () => ({ ProfileMeters: () => null }))
const notice = 'テスト環境（実際の請求は発生しません）'
function setup(environment: 'staging' | 'live' | undefined, signedIn = false, accountLifecycle = 'active') {
  const auth = { environment, signedIn, accountLifecycle, profile: null }
  const api = {
    commercialAuth: vi.fn(async () => ({ ok: true, value: auth })),
    commercialRefreshAccount: vi.fn(async () => ({ ok: true, value: auth })),
    commercialQuota: vi.fn(async () => ({ ok: true, value: null })),
    commercialConsents: vi.fn(async () => ({ ok: true, value: [] })),
    commercialBillingRecheck: vi.fn(async () => ({ ok: false })),
    commercialBillingCatalog: vi.fn(async () => ({ ok: false })),
    on: vi.fn(() => () => {})
  }
  window.cockpit = api as never
  return api
}
describe('S37-U5 / S55 staging notice belongs to Commercial settings and billing', () => {
  it('Header renders nothing and performs no auth/quota reads', async () => {
    const api = setup('staging')
    const { container } = render(<CommercialHeaderStatus />)
    await act(async () => {})
    expect(container).toBeEmptyDOMElement()
    expect(api.commercialAuth).not.toHaveBeenCalled()
    expect(api.commercialQuota).not.toHaveBeenCalled()
  })
  it.each([[false, 'signed_out'], [true, 'active'], [true, 'revoking']] as const)(
    'settings shows staging first with signedIn=%s, lifecycle=%s', async (signedIn, lifecycle) => {
      setup('staging', signedIn, lifecycle)
      const { container } = render(<CommercialAccountSettings />)
      const label = await screen.findByText(notice)
      expect(container.querySelector('section')?.firstElementChild).toContainElement(label)
    })
  it.each(['staging', 'live', undefined] as const)('billing shows only main-owned staging (%s)', async environment => {
    setup(environment)
    await act(async () => { render(<CommercialBillingSheet
      pricingPresentation={null} state={initialBillingState()} money={null} price={null}
      purchaseAction={null} locale="ja-JP" currentLaneLabel="" runway={null}
      onPurchaseAction={() => ({ kind: 'temporarily_unavailable', retryable: true })}
      onReopenCheckout={() => ({ kind: 'temporarily_unavailable', retryable: true })}
      onRecheck={vi.fn()} onRetrySnapshot={vi.fn()} onClose={() => {}} />) })
    if (environment === 'staging') {
      const label = screen.getByText(notice)
      expect(screen.getByRole('dialog')).toContainElement(label)
      expect(label.compareDocumentPosition(screen.getByRole('button', { name: 'もう一度確認' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } else expect(screen.queryByText(notice)).toBeNull()
  })
  it('notice reads only environment from the DTO', async () => {
    const api = setup('staging')
    const value = { environment: 'staging' }
    for (const key of ['signedIn', 'profile', 'credentialStatus', 'accountLifecycle']) {
      Object.defineProperty(value, key, { get: () => { throw new Error(`must not read ${key}`) } })
    }
    api.commercialAuth.mockResolvedValue({ ok: true, value } as never)
    render(<CommercialBillingStagingNotice />)
    expect(await screen.findByText(notice)).toBeVisible()
    expect(api.commercialQuota).not.toHaveBeenCalled()
  })
  it('Personal settings and Header neither show the notice nor read Commercial auth', async () => {
    const api = setup('staging')
    await act(async () => { render(<><EditionHeaderStatus /><EditionCredentialSettings
      hasOpenaiKey={false} draft="" savingCredential={false}
      onDraftChange={() => {}} onSaveCredential={() => {}} onClearCredential={() => {}}
    /></>) })
    expect(screen.queryByText(notice)).toBeNull()
    expect(api.commercialAuth).not.toHaveBeenCalled()
  })
})
