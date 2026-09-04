import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  beforeQuitListeners: [] as Array<() => void>,
  openPath: vi.fn().mockResolvedValue(''),
  showMessageBox: vi.fn().mockResolvedValue({ response: 0 }),
  userDataDirectory: ''
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => electronMock.userDataDirectory,
    getLocale: () => 'ja-JP',
    once: (event: string, listener: () => void) => {
      if (event === 'before-quit') electronMock.beforeQuitListeners.push(listener)
    }
  },
  dialog: { showMessageBox: electronMock.showMessageBox },
  shell: { openPath: electronMock.openPath }
}))

const credentialMock = vi.hoisted(() => ({
  write: vi.fn<(apiKey: string, signal: AbortSignal) => Promise<void>>()
}))

vi.mock('../src/main/personal/credentialReader', () => ({
  personalCredentialReader: async () => null,
  writePersonalCredentialInWorker: credentialMock.write
}))

vi.mock('../src/main/ipcTrust', () => ({
  trustedIpcMain: {
    handle: (channel: string, listener: (...args: unknown[]) => unknown) => {
      electronMock.handlers.set(channel, listener)
    }
  }
}))

import { createCommercialEdition } from '../src/main/personal/edition'
import { IPC } from '../src/shared/ipc'

beforeEach(() => {
  electronMock.userDataDirectory = mkdtempSync(join(tmpdir(), 'jido-personal-edition-'))
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(electronMock.userDataDirectory, { recursive: true, force: true })
  electronMock.handlers.clear()
  electronMock.beforeQuitListeners.length = 0
  electronMock.openPath.mockClear()
  electronMock.showMessageBox.mockClear()
  credentialMock.write.mockReset()
})

describe('S37-3/T136 Personal edition billing degradation', () => {
  it('2026-11-19でもPersonal editionを初期化してIPCをinstallできる', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-19T00:00:00Z'))

    const edition = createCommercialEdition({ currentLanguageCloudAttempt: () => null })
    expect(edition.relay).toBeNull()
    expect(() => edition.install()).not.toThrow()
    expect(electronMock.handlers.has(IPC.R2M.PERSONAL_BILLING_LEGAL_OPEN)).toBe(true)
  })

  it('期限切れ法定文書は成立性を確認して開き、最新版への更新案内を明示する', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-19T00:00:00Z'))
    const edition = createCommercialEdition({ currentLanguageCloudAttempt: () => null })
    edition.install()

    const handler = electronMock.handlers.get(IPC.R2M.PERSONAL_BILLING_LEGAL_OPEN)
    await expect(handler?.({}, { kind: 'terms', version: '2026-08-20' })).resolves.toBe(true)
    expect(electronMock.openPath).toHaveBeenCalledOnce()
    expect(electronMock.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({
      type: 'warning',
      message: expect.stringMatching(/期限.*最新版/u)
    }))
  })

  it('before-quitはactive writeを中断し、queued writeのworker起動を再許可しない', async () => {
    credentialMock.write.mockImplementation((_apiKey, signal) => new Promise<void>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    }))
    const edition = createCommercialEdition({ currentLanguageCloudAttempt: () => null })
    edition.install()

    const first = edition.replaceDirectProviderCredential?.('sk-first')
    const second = edition.replaceDirectProviderCredential?.('sk-second')
    const results = Promise.allSettled([first, second])
    await vi.waitFor(() => expect(credentialMock.write).toHaveBeenCalledTimes(1))

    for (const listener of electronMock.beforeQuitListeners) listener()

    await expect(results).resolves.toEqual([
      expect.objectContaining({ status: 'rejected' }),
      expect.objectContaining({ status: 'rejected' })
    ])
    expect(credentialMock.write).toHaveBeenCalledTimes(1)
    await expect(edition.replaceDirectProviderCredential?.('sk-after-quit')).rejects
      .toThrow('personal_credential_worker_closed')
  })
})
