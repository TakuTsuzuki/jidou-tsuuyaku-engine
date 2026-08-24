import { describe, expect, it, vi } from 'vitest'
import {
  LocalTranslationReadinessService,
  type LocalTranslationPair
} from '../src/main/language/LocalTranslationReadinessService'
import { registerLocalTranslationReadinessIpc } from '../src/main/language/registerLocalTranslationReadinessIpc'

const pair: LocalTranslationPair = { source: 'en', target: 'hi' }

describe('Language V2 local Apple Translation readiness lifecycle', () => {
  it('Settings表示時とfeature開始直前はいずれもcacheでなくforce再probeする', async () => {
    const probe = vi.fn()
      .mockResolvedValueOnce('installed')
      .mockResolvedValueOnce('unsupported')
    const service = new LocalTranslationReadinessService({ probe, prepare: vi.fn() })

    await expect(service.refreshForSettings(pair)).resolves.toBe('installed')
    expect(service.peek(pair)).toBe('installed')
    await expect(service.recheckBeforeFeatureStart(pair)).resolves.toBe('unsupported')
    expect(service.peek(pair)).toBe('unsupported')
    expect(probe).toHaveBeenNthCalledWith(1, pair, { force: true })
    expect(probe).toHaveBeenNthCalledWith(2, pair, { force: true })
  })

  it('supportedはprepare未実行の間installedへ昇格せず、prepare成功時だけinstalledになる', async () => {
    const probe = vi.fn().mockResolvedValue('supported')
    const prepare = vi.fn().mockResolvedValue('installed')
    const service = new LocalTranslationReadinessService({ probe, prepare })

    await expect(service.refreshForSettings(pair)).resolves.toBe('supported')
    expect(service.peek(pair)).toBe('supported')
    expect(prepare).not.toHaveBeenCalled()
    await expect(service.prepare(pair)).resolves.toBe('installed')
    expect(service.peek(pair)).toBe('installed')
    expect(prepare).toHaveBeenCalledWith(pair)
  })

  it('既知supportedはforce probe timeoutとprepare失敗でunknownへ降格しない', async () => {
    const probe = vi.fn()
      .mockResolvedValueOnce('supported')
      .mockResolvedValueOnce('unknown')
    const prepare = vi.fn().mockResolvedValue('unknown')
    const service = new LocalTranslationReadinessService({ probe, prepare })

    await expect(service.refreshForSettings(pair)).resolves.toBe('supported')
    await expect(service.recheckBeforeFeatureStart(pair)).resolves.toBe('supported')
    expect(service.peek(pair)).toBe('supported')
    await expect(service.prepare(pair)).resolves.toBe('supported')
    expect(service.peek(pair)).toBe('supported')
  })

  it('事前状態のないprepare失敗はunknownへ閉じ、次の表示再確認で回復できる', async () => {
    const probe = vi.fn().mockResolvedValue('installed')
    const prepare = vi.fn().mockResolvedValueOnce('unknown')
    const service = new LocalTranslationReadinessService({ probe, prepare })

    await expect(service.prepare(pair)).resolves.toBe('unknown')
    expect(service.peek(pair)).toBe('unknown')
    await expect(service.refreshForSettings(pair)).resolves.toBe('installed')
  })

  it('registers one typed query and prepare handler and rejects invalid pairs without probing', async () => {
    const probe = vi.fn().mockResolvedValue('installed')
    const service = new LocalTranslationReadinessService({ probe, prepare: vi.fn().mockResolvedValue('installed') })
    const handlers = new Map<string, (_event: unknown, payload: unknown) => Promise<unknown>>()
    const ipcMain = {
      handle: vi.fn((channel: string, handler: (_event: unknown, payload: unknown) => Promise<unknown>) => {
        if (handlers.has(channel)) throw new Error('duplicate')
        handlers.set(channel, handler)
      })
    }
    registerLocalTranslationReadinessIpc(ipcMain, service)
    expect(handlers.size).toBe(2)
    await expect(handlers.get('language:local-readiness')?.({}, { source: 'en', target: 'hi' }))
      .resolves.toEqual({ ok: true, pair: { source: 'en', target: 'hi' }, readiness: 'installed' })
    await expect(handlers.get('language:local-readiness')?.({}, { source: 'ru', target: 'en' }))
      .resolves.toEqual({ ok: false, reason: 'invalid_pair' })
    expect(probe).toHaveBeenCalledTimes(1)
  })
})
