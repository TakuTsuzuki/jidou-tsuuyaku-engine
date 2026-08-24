import { describe, expect, it } from 'vitest'
import { resolveRealMicE2eLoopback } from '../scripts/lib/virtualMic'

describe('V9 real-mic E2E loopback selection', () => {
  it('NinjaMic 16chのmono変換減衰を避け、1ch loopbackを優先する', () => {
    expect(
      resolveRealMicE2eLoopback([
        { name: 'NinjaMic 16ch', inputs: 1, outputs: 1 },
        { name: 'Microsoft Teams Audio', inputs: 1, outputs: 1 }
      ])
    ).toBe('Microsoft Teams Audio')
  })

  it('full-duplex候補が無ければ製品仮想マイクへ安全にfallbackする', () => {
    expect(
      resolveRealMicE2eLoopback([{ name: 'NinjaMic 16ch', inputs: 1, outputs: 1 }])
    ).toBe('NinjaMic 16ch')
  })
})
