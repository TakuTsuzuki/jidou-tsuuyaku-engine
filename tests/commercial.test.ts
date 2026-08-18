import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  ERROR_COPY_MAP,
  getCommercialErrorCopy,
  V1_COMMERCIAL_ERROR_CODES
} from '../src/renderer/src/commercial/errorCopy'
import {
  createPkceAttempt,
  validatePkceCallback,
  validateCheckoutUrl
} from '../src/main/commercial/auth'
import type { CommercialAuthState } from '../src/main/commercial/types'
import { IPC } from '@shared/ipc'

describe('S38 / T98 Commercial UI security boundary', () => {
  it('E-h: checkout URL はStripe hostの厳密一致だけを許可する', () => {
    const allowed = ['checkout.stripe.com']
    expect(validateCheckoutUrl('https://checkout.stripe.com/c/pay/example', allowed)).toBe(true)

    for (const malicious of [
      'https://checkout.stripe.com.attacker.invalid/c/pay/example',
      'https://checkout.stripe.com@attacker.invalid/c/pay/example',
      'https://checkout.stripe.com:444/c/pay/example',
      'http://checkout.stripe.com/c/pay/example',
      'javascript:alert(1)',
      'https://attacker.invalid/checkout.stripe.com'
    ]) {
      expect(validateCheckoutUrl(malicious, allowed), malicious).toBe(false)
    }
  })

  it('PKCE callback はstate不一致を拒否する', () => {
    const attempt = createPkceAttempt(() => 'known-state', () => 'known-verifier')
    expect(
      validatePkceCallback('jidotsuyaku://auth/callback?code=code-1&state=other-state', attempt)
    ).toEqual({ ok: false, reason: 'state_mismatch' })
    expect(
      validatePkceCallback('jidotsuyaku://auth/callback?code=code-1&state=known-state', attempt)
    ).toEqual({ ok: true, code: 'code-1' })
  })

  it('renderer公開の認証stateにはtoken文字列を構造的に持たない', () => {
    const state: CommercialAuthState = {
      signedIn: true,
      profile: { accountState: 'active', plan: null, subscriptionStatus: null, nextBillingAt: null }
    }
    const serialized = JSON.stringify(state)
    expect(serialized).not.toMatch(/access[_-]?token|refresh[_-]?token|secret-token/i)
    expect(Object.values(IPC.R2M)).toContain('commercial:auth:get')
    expect(Object.values(IPC.R2M)).not.toContain('commercial:token:get')
    const preload = readFileSync(resolve(__dirname, '../src/preload/index.ts'), 'utf8')
    expect(preload).not.toMatch(/access[_-]?token|refresh[_-]?token/i)
  })

  it('UX-SPEC §12 v1 error codes have fixed copy and exclude unsettled_arrears', () => {
    for (const code of V1_COMMERCIAL_ERROR_CODES) {
      expect(ERROR_COPY_MAP[code], code).toBeDefined()
    }
    expect(ERROR_COPY_MAP).not.toHaveProperty('unsettled_arrears')
    expect(getCommercialErrorCopy('server_unavailable').title).toBe('サーバに接続できません')
    expect(JSON.stringify(getCommercialErrorCopy('unexpected-provider-detail'))).not.toContain('unexpected-provider-detail')
  })
})
