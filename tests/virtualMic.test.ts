import { describe, expect, it, vi } from 'vitest'
import {
  isVirtualMicName,
  resolveAudioDeviceUid,
  resolveVirtualMicName,
  VIRTUAL_MIC_CANDIDATES
} from '@shared/virtualMic'

describe('S6: 仮想マイク候補の共通解決', () => {
  it('CORE-4 T116: 選択済みの完全なデバイス名だけをUIDへ解決し、部分一致しない', () => {
    const devices = [
      { uid: 'uid-aggregate', name: 'NinjaMic 16ch Aggregate' },
      { uid: 'uid-ninja', name: 'NinjaMic 16ch' }
    ]
    expect(resolveAudioDeviceUid(devices, 'NinjaMic 16ch')).toBe('uid-ninja')
    expect(resolveAudioDeviceUid(devices, 'NinjaMic')).toBe(null)
  })

  it('S30-14改: NinjaMicが主経路、BlackHoleは非常口(候補外デバイスは解決しない)', () => {
    expect(VIRTUAL_MIC_CANDIDATES).toEqual(['NinjaMic 16ch', 'BlackHole 16ch'])
    expect(resolveVirtualMicName(['Loopback Audio 16ch', 'NinjaMic 16ch'])).toBe('NinjaMic 16ch')
    // 候補外デバイスだけの端末では解決しない(勝手に別デバイスへ流さない)。
    // 明示指定はJIDO_VIRTUAL_MICで上書きする
    expect(resolveVirtualMicName(['Loopback Audio 16ch'])).toBe(null)
  })

  /**
   * AP-13: 両方入っている端末で「アプリは片方へ出す/診断と会議アプリはもう片方を見る」
   * 食い違いが起きると、AI音声が届かないのに原因が見えない(実測25分間RMS=0)。
   * 再発防止は候補を減らすことではなく**全消費者が同じ順序で解決すること**なので、
   * NinjaMicが必ず勝つ順序を機構として固定する。
   */
  it('AP-13: 両方インストールされていても必ずNinjaMicへ解決する(列挙順に依存しない)', () => {
    expect(resolveVirtualMicName(['NinjaMic 16ch', 'BlackHole 16ch'])).toBe('NinjaMic 16ch')
    // 列挙順が逆でも結果は変わらない(旧実装は列挙順の先頭を掴んで事故になった)
    expect(resolveVirtualMicName(['BlackHole 16ch', 'NinjaMic 16ch'])).toBe('NinjaMic 16ch')
    // Chromium側のラベル装飾が付いても優先順は保たれる
    expect(resolveVirtualMicName(['BlackHole 16ch', 'Default - NinjaMic 16ch'])).toBe(
      'Default - NinjaMic 16ch'
    )
  })

  it('非常口: NinjaMicが無い端末では、ユーザーが自分で入れたBlackHoleへ解決する', () => {
    // 同梱はしない(GPL-3.0。ARCHITECTURE §12c)が、自前で入れてあれば使える
    expect(resolveVirtualMicName(['BlackHole 16ch', 'MacBook Proのマイク'])).toBe('BlackHole 16ch')
    expect(isVirtualMicName('BlackHole 16ch')).toBe(true)
    // 2chの旧リレー方式用デバイスは候補ではない(AP-10で撤廃済み)
    expect(isVirtualMicName('BlackHole 2ch')).toBe(false)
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
      expect(config.virtualMic.candidates).toEqual([
        'Experiment Virtual Mic',
        'NinjaMic 16ch',
        'BlackHole 16ch'
      ])
    } finally {
      if (original === undefined) delete process.env.JIDO_VIRTUAL_MIC
      else process.env.JIDO_VIRTUAL_MIC = original
      vi.resetModules()
    }
  })
})
