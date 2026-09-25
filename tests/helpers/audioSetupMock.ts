import { vi } from 'vitest'

/**
 * src/main/audioSetup のモック。テストファイルで
 * `vi.mock('../src/main/audioSetup', () => import('./helpers/audioSetupMock'))`
 * として使い、アサーションはこのモジュールをimportして行う。
 */
export const isVirtualMicInUse = vi.fn()
/** S6-14 v3: 既定は観測不能(null)=v2 の isVirtualMicInUse へ落ちる。v3 を試す試験だけ値を仕込む */
export const interpreterPathVerdict = vi.fn()
export const audioStatus = vi.fn()

export class AudioStatusReader {
  read = audioStatus
  stop = vi.fn()
}

// 既定入力の切替は audioRoute(routeMock / ghost 試験台)が持つ。旧 interpreterOn/Off は撤去済み
const defaultInput = 'mic'

/** beforeEach用: 既定の成功応答を仕込む */
export function resetAudioSetupMock(): void {
  isVirtualMicInUse.mockReset().mockResolvedValue(true)
  interpreterPathVerdict.mockReset().mockResolvedValue(null)
  audioStatus.mockReset().mockImplementation(async () => ({
    defaultInput,
    defaultOutput: 'speaker',
    devices: [
      { uid: 'mic', name: 'Built-in Mic', inputs: 1, outputs: 0 },
      { uid: 'vmic', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
    ]
  }))
}
