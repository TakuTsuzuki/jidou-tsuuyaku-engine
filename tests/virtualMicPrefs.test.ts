/**
 * S6: 仮想マイク候補のmain→renderer伝搬。
 * mainのconfig(JIDO_VIRTUAL_MIC上書き込み)が単一ソースで、rendererのsink解決は
 * 受信した候補順に従う。main/rendererで解決が割れるとTTSが別デバイスへ出て
 * 「相手に未送出」になる(A/Bパイプラインの旧ドライバ行程で実発生した回帰の固定)。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findVirtualMic } from '../src/renderer/src/audio/playback'
import {
  setVirtualMicCandidates,
  virtualMicCandidates
} from '../src/renderer/src/audio/virtualMicPrefs'
import { VIRTUAL_MIC_CANDIDATES } from '@shared/virtualMic'

const bothOutputs = [
  { kind: 'audiooutput', label: 'NinjaMic 16ch', deviceId: 'ninja' },
  { kind: 'audiooutput', label: 'Loopback Audio 16ch', deviceId: 'other' }
]

describe('S6: 仮想マイク候補のrenderer上書き', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    setVirtualMicCandidates(VIRTUAL_MIC_CANDIDATES)
  })

  it('未受信時は共有デフォルト候補(NinjaMic優先)で解決する', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: { enumerateDevices: vi.fn().mockResolvedValue(bothOutputs) }
    })
    await expect(findVirtualMic()).resolves.toBe('ninja')
  })

  it('mainからの候補順(候補外デバイス先頭)を受信したらsink解決もそれに従う', async () => {
    setVirtualMicCandidates(['Loopback Audio 16ch', 'NinjaMic 16ch'])
    vi.stubGlobal('navigator', {
      mediaDevices: { enumerateDevices: vi.fn().mockResolvedValue(bothOutputs) }
    })
    await expect(findVirtualMic()).resolves.toBe('other')
  })

  it('空/未定義の通知は無視して直前の候補を維持する', () => {
    setVirtualMicCandidates(['Loopback Audio 16ch'])
    setVirtualMicCandidates(undefined)
    setVirtualMicCandidates([])
    expect(virtualMicCandidates()).toEqual(['Loopback Audio 16ch'])
  })
})
