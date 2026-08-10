import { describe, expect, it, vi } from 'vitest'
import {
  isVirtualMicName,
  resolveVirtualMicName,
  VIRTUAL_MIC_CANDIDATES
} from '@shared/virtualMic'

describe('S6: 仮想マイク候補の共通解決', () => {
  it('候補名はEpiMicを優先し、移行用にBlackHoleも受け入れる', () => {
    expect(VIRTUAL_MIC_CANDIDATES).toEqual(['EpiMic 16ch', 'BlackHole 16ch'])
    expect(resolveVirtualMicName(['BlackHole 16ch', 'EpiMic 16ch'])).toBe('EpiMic 16ch')
  })

  it('大文字小文字を無視した完全一致だけを仮想マイクとして扱う', () => {
    expect(isVirtualMicName('epimic 16CH')).toBe(true)
    expect(isVirtualMicName('BLACKHOLE 16CH')).toBe(true)
    expect(isVirtualMicName('EpiMic 16ch (Aggregate)')).toBe(false)
    expect(isVirtualMicName('BlackHole 2ch')).toBe(false)
  })

  it('JIDO_VIRTUAL_MICをmain候補リストの先頭へ挿入する', async () => {
    const original = process.env.JIDO_VIRTUAL_MIC
    process.env.JIDO_VIRTUAL_MIC = 'Experiment Virtual Mic'
    vi.resetModules()
    try {
      const { config } = await import('../src/main/config')
      expect(config.virtualMic.candidates).toEqual([
        'Experiment Virtual Mic',
        'EpiMic 16ch',
        'BlackHole 16ch'
      ])
    } finally {
      if (original === undefined) delete process.env.JIDO_VIRTUAL_MIC
      else process.env.JIDO_VIRTUAL_MIC = original
      vi.resetModules()
    }
  })
})
