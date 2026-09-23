import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { TokenBillingSurface } from '../src/renderer/src/billing/TokenBillingSurface'
import type { TokenBillingSnapshot } from '../src/shared/billing/tokenBilling'
const snapshot: TokenBillingSnapshot = { source: 'monthly', watching: false, checkout: 'idle', error: null,
  balance: { unit: 'token', scale: 10000, as_of: '2026-09-23T00:00:00Z',
    monthly: { month: '2026-09', tokens_limit_micro: 10000, tokens_used_micro: 9999, tokens_held_micro: 0,
      uses_limit: 10, uses_used: 10, status: 'exhausted_uses', resets_at: '2026-09-30T15:00:00Z', paid_through: '2026-10-23T00:00:00Z' },
    prepaid: { available_micro: 1, held_micro: 0, grants: [{ source_id: 'pi_test', held_micro: 0, remaining_micro: 1, expires_at: '2026-12-01T00:00:00Z' }] }, rate: { version: 'test', features: {} } } }
describe('S38-U2 native token presentation', () => {
  it('shows both meters, JST reset, paid deadline, stop reason and positive sub-token remainder', () => {
    const select = vi.fn()
    render(<TokenBillingSurface snapshot={snapshot} catalog={null} busy={false} onSelectSource={select} onCheckout={vi.fn()} onPortal={vi.fn()} onRefresh={vi.fn()} onNewPurchase={vi.fn()} />)
    expect(screen.getAllByRole('progressbar')).toHaveLength(2)
    expect(screen.getByText('次回 10月1日 00:00（日本時間）')).toBeTruthy()
    // Monthly remainder, prepaid total and the individual grant all preserve 1 µT.
    expect(screen.getAllByText(/残り1未満/)).toHaveLength(3)
    expect(screen.getByText(/月額の回数上限/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '追加トークンで続ける' }))
    expect(select).toHaveBeenCalledWith('prepaid')
    expect(screen.queryByText(/円残高|チケット|クレジット/)).toBeNull()
  })
})


describe('S39-U3b native relay stop presentation', () => {
  it.each([0, 1])('monthly relay stop overrides stale active balance and offers explicit choice (prepaid=%s)', available => {
    const select = vi.fn(), fresh = structuredClone(snapshot)
    fresh.balance!.monthly.status = 'active'
    fresh.balance!.prepaid.available_micro = available
    fresh.relayStop = { reason: 'monthly_tokens_exhausted', source: 'monthly' }
    render(<TokenBillingSurface snapshot={fresh} catalog={null} busy={false} onSelectSource={select} onCheckout={vi.fn()} onPortal={vi.fn()} onRefresh={vi.fn()} onNewPurchase={vi.fn()} />)
    expect(screen.getByText(/月額のトークン上限に達しました/)).toBeTruthy()
    expect(screen.getByText(/追加購入をご確認/)).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
    const button = screen.queryByRole('button', { name: '追加トークンで続ける' })
    if (available) { expect(button).toBeTruthy(); fireEvent.click(button!); expect(select).toHaveBeenCalledWith('prepaid') }
    else expect(button).toBeNull()
  })
  it('native runway describes the reservation, never a fabricated remaining-time warning', () => {
    const fresh = structuredClone(snapshot)
    fresh.runway = { billingProfile: 'dedicated_input_audio_v1', billingSource: 'monthly', rateVersion: 'audio-v1',
      meterUnit: 'audio_ms', inputWindowSeconds: 30, refillAtRemainingSeconds: 25, maxTransferRealtimeMultiplier: 4 }
    fresh.relayStop = { reason: 'daily_audio_limit', source: 'monthly' }
    render(<TokenBillingSurface snapshot={fresh} catalog={null} busy={false} onSelectSource={vi.fn()} onCheckout={vi.fn()} onPortal={vi.fn()} onRefresh={vi.fn()} onNewPurchase={vi.fn()} />)
    expect(screen.getByText(/本日のクラウド音声処理の上限/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '追加トークンで続ける' })).toBeNull()
    expect(screen.getByText(/入力音声 30秒を予約し、残り25秒で補充/)).toBeTruthy()
    expect(screen.queryByText(/同時応答|あと.*分|料金表/)).toBeNull()
  })
})
