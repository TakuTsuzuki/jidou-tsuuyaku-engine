import { describe, expect, it } from 'vitest'
import { shouldStartSystemAudioTap } from '../src/main/runtimeAudioGate'

describe('S40-1: 実音声ランタイムのsystem tap gate', () => {
  it('UI parityだけを無音化し、通常のE2E runtime smokeでは実tapを起動する', () => {
    expect(shouldStartSystemAudioTap(false, false)).toBe(true)
    expect(shouldStartSystemAudioTap(false, true)).toBe(false)
    expect(shouldStartSystemAudioTap(true, false)).toBe(false)
  })
})
