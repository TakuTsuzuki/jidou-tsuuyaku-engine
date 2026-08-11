import { describe, expect, it, vi } from 'vitest'
import {
  isVirtualMicName,
  resolveVirtualMicName,
  VIRTUAL_MIC_CANDIDATES
} from '@shared/virtualMic'

describe('S6: 仮想マイク候補の共通解決', () => {
  it('S30-14: 候補はNinjaMic 16chのみ(他の仮想デバイスは候補外)', () => {
    expect(VIRTUAL_MIC_CANDIDATES).toEqual(['NinjaMic 16ch'])
    expect(resolveVirtualMicName(['Loopback Audio 16ch', 'NinjaMic 16ch'])).toBe('NinjaMic 16ch')
    // 候補が1つなら、候補外デバイスだけの端末では解決しない(曖昧さを機構的に消す)。
    // 緊急時はJIDO_VIRTUAL_MICで明示上書きする
    expect(resolveVirtualMicName(['Loopback Audio 16ch'])).toBe(null)
  })

  it('大文字小文字無視の部分一致で仮想マイクを検出する(Chromiumのラベル装飾対応)', () => {
    // Chromium/Electronのラベルは "Default - <名前>" 等、CoreAudio名と完全一致しない
    // ことがある(実機Discordテストで無音の根本原因になった退行)。旧実装の
    // 部分一致セマンティクスを共通関数でも維持する。
    expect(isVirtualMicName('ninjamic 16CH')).toBe(true)
    expect(isVirtualMicName('LOOPBACK AUDIO 16CH')).toBe(false) // S30-14: 候補外

    expect(isVirtualMicName('Default - NinjaMic 16ch')).toBe(true)
    expect(isVirtualMicName('NinjaMic 16ch (Virtual)')).toBe(true)
    // 候補名を含む集約デバイスも「仮想マイク系」として扱う(マイク自動選択から
    // 除外する用途では、これを実マイク扱いするとエコーになるため包含が安全側)
    expect(isVirtualMicName('NinjaMic 16ch (Aggregate)')).toBe(true)
    expect(isVirtualMicName('Loopback Audio 2ch')).toBe(false)
    expect(isVirtualMicName('MacBook Proのマイク')).toBe(false)
  })

  it('解決は完全一致を部分一致より優先する(Aggregateが実デバイスに勝たない)', () => {
    expect(
      resolveVirtualMicName(['NinjaMic 16ch (Aggregate)', 'NinjaMic 16ch'])
    ).toBe('NinjaMic 16ch')
    // 完全一致が無ければ装飾付きラベルを受理する(setSinkId先の発見が最優先)
    expect(resolveVirtualMicName(['Default - NinjaMic 16ch', 'MacBook Pro Speakers'])).toBe(
      'Default - NinjaMic 16ch'
    )
    // 候補外の仮想デバイスが混在していてもNinjaMic系だけを拾う(S30-14)
    expect(
      resolveVirtualMicName(['Loopback Audio 16ch', 'NinjaMic 16ch (Virtual)'])
    ).toBe('NinjaMic 16ch (Virtual)')
    expect(resolveVirtualMicName(['MacBook Pro Speakers'])).toBe(null)
  })

  it('JIDO_VIRTUAL_MICをmain候補リストの先頭へ挿入する', async () => {
    const original = process.env.JIDO_VIRTUAL_MIC
    process.env.JIDO_VIRTUAL_MIC = 'Experiment Virtual Mic'
    vi.resetModules()
    try {
      const { config } = await import('../src/main/config')
      expect(config.virtualMic.candidates).toEqual(['Experiment Virtual Mic', 'NinjaMic 16ch'])
    } finally {
      if (original === undefined) delete process.env.JIDO_VIRTUAL_MIC
      else process.env.JIDO_VIRTUAL_MIC = original
      vi.resetModules()
    }
  })
})
