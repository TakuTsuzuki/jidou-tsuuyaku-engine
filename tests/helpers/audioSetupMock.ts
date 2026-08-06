import { vi } from 'vitest'

/**
 * src/main/audioSetup のモック。テストファイルで
 * `vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))`
 * として使い、アサーションはこのモジュールをimportして行う。
 */
export const interpreterOn = vi.fn()
export const interpreterOff = vi.fn()
export const isVirtualMicInUse = vi.fn()

/** beforeEach用: 既定の成功応答を仕込む */
export function resetAudioSetupMock(): void {
  interpreterOn.mockReset().mockResolvedValue({ ok: true, realMicName: 'Built-in Mic' })
  interpreterOff.mockReset().mockResolvedValue(undefined)
  isVirtualMicInUse.mockReset().mockResolvedValue(true)
}
