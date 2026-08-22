import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const electronMock = vi.hoisted(() => ({ opened: [] as string[], userDataDir: '/dev/null/jido-test' }))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir, setAsDefaultProtocolClient: () => true },
  safeStorage: { isEncryptionAvailable: () => false },
  shell: {
    openExternal: async (url: string) => {
      electronMock.opened.push(url)
    }
  }
}))

import {
  ERROR_COPY_MAP,
  getCommercialErrorCopy,
  V1_COMMERCIAL_ERROR_CODES
} from '../src/renderer/src/commercial/errorCopy'
import {
  CommercialController,
  createPkceAttempt,
  validatePkceCallback,
  validateCheckoutUrl,
  validateDocumentUrl
} from '../src/main/commercial/auth'
import { COMMERCIAL_AUTH_PROVIDER, commercialCallbackUrl } from '../src/main/commercial/config'
import type { CommercialAuthState } from '../src/main/commercial/types'
import { IPC } from '@shared/ipc'
import { PurchaseDeviceSecretStore } from '../src/main/commercial/billing/deviceSecretStore'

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

  // T101b: 同意文面は「読んでから同意する」もの。URLはserver由来なので、
  // checkout URLと同じ厳密さで検証してからrendererへ渡す(E-h/CORE-0)。
  it('E-h: 同意文面URLはAPIと同一originのhttpsだけを通す', () => {
    const api = 'https://relay.example.test'
    expect(validateDocumentUrl(`${api}/legal/beta_terms`, api)).toBe(`${api}/legal/beta_terms`)

    for (const malicious of [
      'https://relay.example.test.attacker.invalid/legal/beta_terms',
      'https://relay.example.test@attacker.invalid/legal/beta_terms',
      'https://relay.example.test:444/legal/beta_terms',
      'http://relay.example.test/legal/beta_terms',
      'javascript:alert(1)',
      'file:///etc/passwd',
      ''
    ]) {
      expect(validateDocumentUrl(malicious, api), malicious).toBe('')
    }
    expect(validateDocumentUrl(`${api}/legal/beta_terms`, undefined)).toBe('')
    expect(validateDocumentUrl(42, api)).toBe('')
  })

  it('同意UIは文面ごとに1つずつ同意する(一括同意のボタンを持たない)', () => {
    const ui = readFileSync(resolve(__dirname, '../src/renderer/src/commercial/account.tsx'), 'utf8')
    expect(ui).toContain('この文面に同意する')
    expect(ui).not.toContain('必要な文面に同意する')
    // 文面を開けないときは同意させない。
    expect(ui).toContain("consent.documentUrl === ''")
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

  it('purchase device secretはatomic durableに作成し、既存cipher破損/safeStorage不可は再生成せずfail-closeする', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-device-secret-'))
    const path = join(dir, 'device.bin')
    const storage = {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(`cipher:${value}`),
      decryptString: (value: Buffer) => {
        const raw = value.toString()
        if (!raw.startsWith('cipher:')) throw new Error('corrupt')
        return raw.slice('cipher:'.length)
      }
    }
    try {
      const created = new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 7)).readOrCreate()
      expect(created).toEqual(Buffer.alloc(32, 7))
      expect(readdirSync(dir)).toEqual(['device.bin'])
      expect(new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 8)).readOrCreate()).toEqual(created)

      writeFileSync(path, 'truncated')
      expect(new PurchaseDeviceSecretStore(path, storage, () => Buffer.alloc(32, 9)).readOrCreate()).toBeNull()
      expect(readFileSync(path, 'utf8')).toBe('truncated')
      expect(new PurchaseDeviceSecretStore(path, { ...storage, isEncryptionAvailable: () => false }).readOrCreate()).toBeNull()
      expect(readFileSync(path, 'utf8')).toBe('truncated')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  describe('S38-1 authorize URL', () => {
    const savedEnv = { ...process.env }

    beforeEach(() => {
      electronMock.opened.length = 0
      process.env.JIDO_COMMERCIAL_API_URL = 'https://api.example.invalid'
      process.env.JIDO_COMMERCIAL_SUPABASE_URL = 'https://project.supabase.invalid'
      process.env.JIDO_COMMERCIAL_SUPABASE_ANON_KEY = 'anon-key'
    })

    afterEach(() => {
      process.env = { ...savedEnv }
    })

    it('owner裁定のprovider(Google)をconfig定数から付与する', async () => {
      expect(COMMERCIAL_AUTH_PROVIDER).toBe('google')
      const result = await new CommercialController().beginLogin()
      expect(result).toEqual({ ok: true, value: undefined })
      expect(electronMock.opened).toHaveLength(1)
      const url = new URL(electronMock.opened[0])
      expect(url.origin + url.pathname).toBe('https://project.supabase.invalid/auth/v1/authorize')
      expect(url.searchParams.get('provider')).toBe(COMMERCIAL_AUTH_PROVIDER)
    })

    it('PKCEパラメータは従来どおり全て付く(回帰防止)', async () => {
      const result = await new CommercialController().beginLogin()
      expect(result.ok).toBe(true)
      const params = new URL(electronMock.opened[0]).searchParams
      expect(params.get('response_type')).toBe('code')
      expect(params.get('redirect_to')).toBe(commercialCallbackUrl())
      expect(params.get('code_challenge_method')).toBe('S256')
      expect(params.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect((params.get('state') ?? '').length).toBeGreaterThan(0)
      expect(params.get('code_challenge')).not.toBe(params.get('state'))
    })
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
