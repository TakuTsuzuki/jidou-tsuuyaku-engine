import { readFileSync, writeFileSync } from 'node:fs'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  userDataDir: '',
  decryptCalls: 0
}))

vi.mock('electron', () => ({
  app: { getPath: () => electronMock.userDataDir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (_value: Buffer) => {
      electronMock.decryptCalls++
      throw new Error('legacy-keychain-must-not-run')
    }
  }
}))

import { DEFAULT_SETTINGS } from '../src/shared/types'
import { loadSettings } from '../src/main/settings'
import {
  CommercialCredentialHydrator,
  encodeCredentialWorkerRequest,
  parseCredentialWorkerRequest,
  parseCredentialWorkerEnvelope,
  type CommercialStoredTokens
} from '../src/main/commercial/credentialHydration'
import { isExactCredentialWorkerParent } from '../src/main/commercial/credentialWorker'
import { CommercialController } from '../src/main/commercial/auth'
import { readCompositionRoot } from './helpers/compositionRoot'

const tokens: CommercialStoredTokens = {
  access_token: 'access-token-fixture',
  refresh_token: 'refresh-token-fixture'
}

describe('S55 Commercial startup credential isolation', () => {
  beforeEach(() => {
    electronMock.userDataDir = mkdtempSync(join(tmpdir(), 'jido-commercial-keychain-'))
    electronMock.decryptCalls = 0
  })

  it('legacy Personal safeStorage blob is never decrypted by a Commercial settings bootstrap', () => {
    writeFileSync(join(electronMock.userDataDir, 'settings.json'), JSON.stringify({
      processingMode: 'cloud', screenShareProtection: false
    }))
    writeFileSync(join(electronMock.userDataDir, 'openai-api-key.bin'), 'legacy-ciphertext')

    expect(loadSettings({ deferOpenAiCredential: true })).toEqual({
      ...DEFAULT_SETTINGS,
      processingMode: 'cloud',
      screenShareProtection: false,
      openaiApiKey: ''
    })
    expect(electronMock.decryptCalls).toBe(0)
  })

  it('credential deadline publishes unavailable and ignores a late successful completion', async () => {
    let complete!: (value: CommercialStoredTokens) => void
    let observedSignal!: AbortSignal
    const read = vi.fn((signal: AbortSignal) => {
      observedSignal = signal
      return new Promise<CommercialStoredTokens>((resolve) => { complete = resolve })
    })
    const accepted = vi.fn()
    const hydrator = new CommercialCredentialHydrator(read, accepted)

    const hydration = hydrator.hydrate(10)
    expect(hydrator.snapshot()).toEqual({ credentialStatus: 'loading', tokens: null })
    await hydration
    expect(hydrator.snapshot()).toEqual({ credentialStatus: 'unavailable', tokens: null })
    expect(observedSignal.aborted).toBe(true)
    expect(accepted).not.toHaveBeenCalled()

    complete(tokens)
    await Promise.resolve()
    await Promise.resolve()
    expect(hydrator.snapshot()).toEqual({ credentialStatus: 'unavailable', tokens: null })
    expect(accepted).not.toHaveBeenCalled()
  })

  it('successful hydration only installs in-memory tokens; it owns no network or login effect', async () => {
    const accepted = vi.fn()
    const fetchEffect = vi.fn()
    const loginEffect = vi.fn()
    const hydrator = new CommercialCredentialHydrator(async () => tokens, accepted)

    await hydrator.hydrate(100)

    expect(hydrator.snapshot()).toEqual({ credentialStatus: 'available', tokens })
    expect(accepted).toHaveBeenCalledOnce()
    expect(fetchEffect).not.toHaveBeenCalled()
    expect(loginEffect).not.toHaveBeenCalled()
  })

  it('controller remains truthfully signed out until isolated hydration succeeds without safeStorage/network', async () => {
    const fetchEffect = vi.spyOn(globalThis, 'fetch')
    const controller = new CommercialController({ credentialReader: async () => tokens })

    expect(controller.authState()).toMatchObject({ signedIn: false, credentialStatus: 'loading' })
    await controller.hydrateCredential()
    expect(controller.authState()).toMatchObject({ signedIn: true, credentialStatus: 'available' })
    expect(electronMock.decryptCalls).toBe(0)
    expect(fetchEffect).not.toHaveBeenCalled()
    fetchEffect.mockRestore()
  })

  it('worker protocol is bounded and rejects malformed or secret-shaped extra fields', () => {
    expect(parseCredentialWorkerEnvelope(JSON.stringify({ ok: true, tokens }))).toEqual(tokens)
    for (const value of [
      '',
      '{broken',
      JSON.stringify({ ok: true, tokens: { access_token: '', refresh_token: 'r' } }),
      JSON.stringify({ ok: true, tokens, extra: 'not-allowed' }),
      JSON.stringify({ ok: true, tokens: { ...tokens, access_token: 'x'.repeat(16_385) } }),
      'x'.repeat(32_769)
    ]) expect(() => parseCredentialWorkerEnvelope(value)).toThrow()
    expect(parseCredentialWorkerEnvelope(JSON.stringify({ ok: true, tokens: null }))).toBeNull()

    const userDataPath = join(tmpdir(), 'jido-commercial-user-data')
    expect(parseCredentialWorkerRequest(encodeCredentialWorkerRequest(userDataPath)))
      .toEqual({ schemaVersion: 1, userDataPath })
    for (const value of [
      '',
      '{broken',
      JSON.stringify({ schemaVersion: 1, userDataPath: 'relative/path' }),
      JSON.stringify({ schemaVersion: 1, userDataPath: `${userDataPath}/../escape` }),
      JSON.stringify({ schemaVersion: 1, userDataPath, tokens }),
      JSON.stringify({ schemaVersion: 2, userDataPath }),
      'x'.repeat(8_193)
    ]) expect(() => parseCredentialWorkerRequest(value)).toThrow()
  })

  it('credential worker accepts only the exact parent executable path', () => {
    expect(isExactCredentialWorkerParent(
      '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん',
      '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん'
    )).toBe(true)
    expect(isExactCredentialWorkerParent(
      '/usr/local/bin/node',
      '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん'
    )).toBe(false)
    expect(isExactCredentialWorkerParent(
      '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん --credential-worker',
      '/Applications/自動通訳くん.app/Contents/MacOS/自動通訳くん'
    )).toBe(false)
  })

  it('production wiring shows the window before hydration/recovery and keeps auth out of the Header truth', () => {
    const main = readCompositionRoot()
    const account = readFileSync(resolve(__dirname, '../src/renderer/src/commercial/account.tsx'), 'utf8')
    const config = readFileSync(resolve(__dirname, '../electron.vite.config.ts'), 'utf8')
    const bootstrap = readFileSync(resolve(__dirname, '../src/main/bootstrap.ts'), 'utf8')

    const restoreOwner = main.indexOf('restoreMainWindow = () =>')
    const show = main.indexOf('createCockpit(currentScreenShareProtection', restoreOwner)
    const hydrate = main.indexOf('commercialEdition?.hydrateCredential', show)
    const recover = main.indexOf('recoverPurchaseSingleFlight()', hydrate)
    const refreshEntry = main.indexOf('await refreshBoostEntry()', hydrate)
    const firstRestore = main.indexOf('restoreMainWindow()', hydrate)
    expect(restoreOwner).toBeGreaterThan(0)
    expect(show).toBeGreaterThan(0)
    expect(hydrate).toBeGreaterThan(show)
    expect(recover).toBeGreaterThan(hydrate)
    expect(refreshEntry).toBeGreaterThan(hydrate)
    expect(recover).toBeGreaterThan(refreshEntry)
    expect(firstRestore).toBeGreaterThan(recover)
    expect(main.slice(main.indexOf('function createCockpit'), main.indexOf('function setupHotkeys')))
      .not.toContain('loadSettings()')
    expect(main).toContain('migrateMeetingTitles(() => cockpit, settings.meetingBrief)')
    expect(account).toContain('credentialStatus')
    expect(account).toContain('export function CommercialHeaderStatus')
    expect(account).toContain('return null')
    expect(account).not.toContain('setInterval(() => void refresh(), 30_000)')
    expect(account).toContain('disabled={working}')
    expect(config).toContain("'@edition/credentialWorker'")
    expect(config).not.toContain('inlineDynamicImports')
    expect(config).toContain("chunkFileNames: '[name]-[hash].js'")
    expect(bootstrap).toContain("import('@edition/credentialWorker')")
    expect(bootstrap).toContain('worker.isCredentialWorkerInvocation()')
    expect(bootstrap).toContain("import('./index')")
    expect(readFileSync(resolve(__dirname, '../src/main/commercial/credentialReader.ts'), 'utf8'))
      .toContain("child.kill('SIGKILL')")
  })
})
