import { readFileSync } from 'node:fs'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { describe, expect, it, vi } from 'vitest'
import {
  PersonalCredentialHydrator,
  PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES,
  encodePersonalCredentialWorkerRequest,
  encodePersonalCredentialWriteRequest,
  parsePersonalCredentialWorkerEnvelope,
  parsePersonalCredentialWorkerRequest
} from '../src/main/personal/credentialHydration'
import { isExactCredentialWorkerParent } from '../src/main/personal/credentialWorker'
import { readPersonalCredentialInWorker } from '../src/main/personal/credentialReader'
import { CloudHealthMonitor } from '../src/main/cloudHealth'
import {
  isOpenAiCredentialAccessBlocked,
  setOpenAiCredentialAccessBlocked,
  setStoredOpenAiApiKey
} from '../src/main/credentials'
import {
  boostAvailability,
  localProcessing,
  processingPresentation
} from '../src/shared/processingState'
import { readCompositionRoot } from './helpers/compositionRoot'

vi.mock('electron', () => ({
  app: {
    exit: vi.fn(),
    getPath: () => join(tmpdir(), 'jido-personal-user-data'),
    isPackaged: true,
    setActivationPolicy: vi.fn(),
    whenReady: async () => undefined
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString('utf8')
  }
}))

describe('S55 v2 Personal startup credential isolation', () => {
  it('worker protocol is bounded and rejects malformed or secret-shaped extras', () => {
    expect(parsePersonalCredentialWorkerEnvelope(JSON.stringify({ ok: true, apiKey: 'sk-test' })))
      .toBe('sk-test')
    expect(parsePersonalCredentialWorkerEnvelope(JSON.stringify({ ok: true, apiKey: null })))
      .toBeNull()
    for (const value of [
      '',
      '{broken',
      JSON.stringify({ ok: true, apiKey: '' }),
      JSON.stringify({ ok: true, apiKey: 'sk-test', extra: 'not-allowed' }),
      JSON.stringify({ ok: true, apiKey: 'x'.repeat(16_385) }),
      'x'.repeat(PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES + 1)
    ]) expect(() => parsePersonalCredentialWorkerEnvelope(value)).toThrow()

    const userDataPath = join(tmpdir(), 'jido-personal-user-data')
    expect(parsePersonalCredentialWorkerRequest(encodePersonalCredentialWorkerRequest(userDataPath)))
      .toEqual({ schemaVersion: 1, operation: 'read', userDataPath })
    expect(parsePersonalCredentialWorkerRequest(
      encodePersonalCredentialWriteRequest(userDataPath, 'sk-replacement')
    )).toEqual({ schemaVersion: 1, operation: 'write', userDataPath, apiKey: 'sk-replacement' })
    const escapedKey = '\\'.repeat(16_384)
    expect(parsePersonalCredentialWorkerRequest(
      encodePersonalCredentialWriteRequest(userDataPath, escapedKey)
    )).toEqual({ schemaVersion: 1, operation: 'write', userDataPath, apiKey: escapedKey })
    for (const value of [
      '',
      '{broken',
      JSON.stringify({ schemaVersion: 1, operation: 'read', userDataPath: 'relative/path' }),
      JSON.stringify({ schemaVersion: 1, operation: 'read', userDataPath: `${userDataPath}/../escape` }),
      JSON.stringify({ schemaVersion: 1, operation: 'read', userDataPath, apiKey: 'extra-field' }),
      JSON.stringify({ schemaVersion: 2, operation: 'read', userDataPath }),
      JSON.stringify({ schemaVersion: 1, operation: 'write', userDataPath, apiKey: 'x'.repeat(16_385) }),
      'x'.repeat(PERSONAL_CREDENTIAL_MESSAGE_MAX_BYTES + 1)
    ]) expect(() => parsePersonalCredentialWorkerRequest(value)).toThrow()
  })

  it('deadline aborts the worker and rejects a late successful completion', async () => {
    let complete!: (value: string) => void
    let observedSignal!: AbortSignal
    const read = vi.fn((signal: AbortSignal) => {
      observedSignal = signal
      return new Promise<string>((resolve) => { complete = resolve })
    })
    const hydrator = new PersonalCredentialHydrator(read)

    const snapshot = await hydrator.hydrate(10)
    expect(snapshot).toEqual({ credentialStatus: 'unavailable', apiKey: null })
    expect(observedSignal.aborted).toBe(true)

    complete('sk-too-late')
    await Promise.resolve()
    await Promise.resolve()
    expect(hydrator.snapshot()).toEqual({ credentialStatus: 'unavailable', apiKey: null })
  })

  it('successful hydration changes memory only and owns no network effect', async () => {
    const fetchEffect = vi.spyOn(globalThis, 'fetch')
    const hydrator = new PersonalCredentialHydrator(async () => 'sk-worker-result')

    await expect(hydrator.hydrate(100)).resolves.toEqual({
      credentialStatus: 'available',
      apiKey: 'sk-worker-result'
    })
    expect(fetchEffect).not.toHaveBeenCalled()
    fetchEffect.mockRestore()
  })

  it('normal quit cancellation aborts an active credential reader', async () => {
    let observedSignal!: AbortSignal
    const hydrator = new PersonalCredentialHydrator((signal) => {
      observedSignal = signal
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
      })
    })
    const hydration = hydrator.hydrate(1_000)
    await Promise.resolve()
    hydrator.cancel()

    await expect(hydration).resolves.toEqual({ credentialStatus: 'unavailable', apiKey: null })
    expect(observedSignal.aborted).toBe(true)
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
  })

  it('parent waits for stdio close instead of accepting a truncated exit-time response', async () => {
    const child = new EventEmitter() as unknown as ChildProcessWithoutNullStreams
    const stdout = new PassThrough()
    Object.assign(child, {
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      kill: vi.fn()
    })
    const controller = new AbortController()
    const result = readPersonalCredentialInWorker(controller.signal, () => child)

    // Node may report process exit before delivering the final stdout chunk.
    child.emit('exit', 0)
    const boundaryKey = '\\'.repeat(16_384)
    stdout.end(JSON.stringify({ ok: true, apiKey: boundaryKey }))
    child.emit('close', 0)

    await expect(result).resolves.toBe(boundaryKey)
  })

  it('production wiring defers Personal Keychain work until after the first window', () => {
    const main = readCompositionRoot()
    const personal = readFileSync(resolve(__dirname, '../src/main/personal/edition.ts'), 'utf8')
    const worker = readFileSync(resolve(__dirname, '../src/main/personal/credentialWorker.ts'), 'utf8')
    const reader = readFileSync(resolve(__dirname, '../src/main/personal/credentialReader.ts'), 'utf8')
    const store = readFileSync(resolve(__dirname, '../src/main/personal/credentialStore.ts'), 'utf8')
    const settings = readFileSync(resolve(__dirname, '../src/main/settings.ts'), 'utf8')

    const initialSettings = main.indexOf('const settings = loadSettings({ deferOpenAiCredential: true })')
    const restoreOwner = main.indexOf('restoreMainWindow = () =>')
    const show = main.indexOf('createCockpit(currentScreenShareProtection', restoreOwner)
    const hydrate = main.indexOf('commercialEdition?.hydrateCredential', show)
    expect(initialSettings).toBeGreaterThan(0)
    expect(show).toBeGreaterThan(initialSettings)
    expect(hydrate).toBeGreaterThan(show)
    expect(personal).toContain('new PersonalCredentialHydrator(personalCredentialReader)')
    expect(personal).toContain('writePersonalCredentialInWorker(apiKey, abort.signal)')
    expect(personal).toContain("app.once?.('before-quit'")
    expect(worker).toContain('readOrMigratePersonalCredential(request.userDataPath, safeStorage)')
    expect(worker).toContain('await flushResponse(response(apiKey))')
    expect(store).toContain('storage.decryptString')
    expect(store).toContain('linkSync(temporary, path)')
    expect(worker).not.toContain('writeAtomic(settingsPath')
    expect(reader).toContain("child.kill('SIGKILL')")
    expect(reader).toContain("child.once('close'")
    expect(reader).not.toContain("child.once('exit'")
    expect(reader).toContain('delete environment.OPENAI_API_KEY')
    expect(settings).not.toContain('safeStorage')
    expect(main).not.toMatch(/loadSettings\(\s*\)/)
  })
  // AP-91: 再署名した配布物を入れ替えるとKeychain ACLが一致せず、OSは許可ダイアログを出す。
  // 5秒の期限では人は答えられず、読み出しは 'unavailable' で終わる。これを「未設定」として
  // 表示すると、利用者は直らない操作(キーの入れ直し)へ誘導される。
  it("Keychain読み出し失敗は「未設定」ではなく、許可が要る事実として投影する", async () => {
    setOpenAiCredentialAccessBlocked(true)
    try {
      const monitor = new CloudHealthMonitor()
      const entry = monitor.boostEntry()
      expect(entry).toEqual({ kind: 'unavailable', reason: 'credential_locked', retry: 'manual' })

      const blocked = boostAvailability(localProcessing(entry), 'ja')
      expect(blocked).toMatchObject({
        kind: 'blocked',
        blocker: { stage: 'entry', reason: 'provider_credential_locked' },
        message: 'APIキーをキーチェーンから読み出せません(アクセス許可が必要です)',
        action: 'retry'
      })
      // 押せないbusyにしない: 理由と再試行が画面に残る
      const presentation = processingPresentation(localProcessing(entry), 'ja')
      expect(presentation.boostBusy).toBe(false)
      expect(presentation.boostAction).toBe('retry')
    } finally {
      setOpenAiCredentialAccessBlocked(false)
    }
  })

  it('キーの保存・読み出し成功はblocked事実を必ず解除する', () => {
    setOpenAiCredentialAccessBlocked(true)
    expect(isOpenAiCredentialAccessBlocked()).toBe(true)
    setStoredOpenAiApiKey('sk-stored')
    expect(isOpenAiCredentialAccessBlocked()).toBe(false)
    setStoredOpenAiApiKey('')
    expect(isOpenAiCredentialAccessBlocked()).toBe(false)
  })

  it('明示再試行だけがKeychainを引き直し、自動経路は許可ダイアログを繰り返さない', () => {
    const personal = readFileSync(resolve(process.cwd(), 'src/main/personal/edition.ts'), 'utf8')
    const billing = readFileSync(resolve(process.cwd(), 'src/main/runtime/BoostRuntime.ts'), 'utf8')
    expect(personal).toContain('if (!options.retry && credentialHydration) return credentialHydration')
    expect(personal).toContain('PERSONAL_CREDENTIAL_RETRY_TIMEOUT_MS')
    expect(personal).toContain("setOpenAiCredentialAccessBlocked(snapshot.credentialStatus === 'unavailable')")
    // 調停型(BoostRuntime): 利用者操作(trigger=user)の再解決だけが Keychain を引き直し、自動経路は引き直さない
    expect(billing).toContain("trigger === 'user' && isOpenAiCredentialAccessBlocked()")
    expect(billing).toContain('hydrateCredential({ retry: true })')
    expect(billing).toMatch(/export async function refreshBoostEntry\(\)[\s\S]{0,120}refreshEntry\('automatic'\)/)
    expect(billing).toMatch(/export async function checkBoostEntry\(\)[\s\S]{0,120}refreshEntry\('user'\)/)
  })
})
