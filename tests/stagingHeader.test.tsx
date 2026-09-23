import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommercialBillingStagingNotice } from '../src/renderer/src/commercial/StagingNotice'

vi.mock('../src/renderer/src/language/UiLanguageProvider', () => ({
  useUiLanguage: () => ({ text: (ja: string) => ja, language: 'ja' })
}))
afterEach(cleanup)
describe('S37-U5 persistent staging notice', () => {
  it.each([true, false])('is visible when signedIn=%s without fetching quota', async signedIn => {
    window.cockpit = { commercialAuth: vi.fn(async () => ({ ok: true, value: { environment: 'staging', signedIn, profile: null } })) } as never
    render(<CommercialBillingStagingNotice />)
    expect(await screen.findByRole('note')).toHaveTextContent('テスト環境（実際の請求は発生しません）')
  })
  it.each(['live', undefined])('does not label %s as staging', async environment => {
    const auth = vi.fn(async () => ({ ok: true, value: { environment } }))
    window.cockpit = { commercialAuth: auth } as never
    render(<CommercialBillingStagingNotice />)
    await waitFor(() => expect(auth).toHaveBeenCalledOnce())
    expect(screen.queryByRole('note')).toBeNull()
  })
})
