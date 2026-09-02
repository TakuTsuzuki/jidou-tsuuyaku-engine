import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('../scripts/audio-tap.swift', import.meta.url), 'utf8')

describe('S57-1 system process tap clock isolation', () => {
  it('Bluetooth output deviceをaggregateのsubdevice/time sourceに混ぜない', () => {
    expect(source).not.toContain('kAudioAggregateDeviceMainSubDeviceKey')
    expect(source).not.toContain('kAudioAggregateDeviceSubDeviceListKey')
    expect(source).not.toContain('defaultOutputDeviceUID()')
  })

  it('PCM converterは物理出力のnominal rateでなくtap stream自身のrateに従う', () => {
    expect(source).toContain('PCMConverter(sourceSampleRate: format.mSampleRate)')
    expect(source).not.toContain('kAudioDevicePropertyNominalSampleRate')
  })
})
