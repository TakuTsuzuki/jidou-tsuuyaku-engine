import { describe, expect, it } from 'vitest'
import { ActivityMeter, activityBounds } from '../src/shared/meetingActivity'

describe('S60-6 meeting activity', () => {
  it('holds a quiet active session visible and clears stale audio', () => {
    const meter = new ActivityMeter()
    expect(meter.snapshot(true, 0)).toEqual({ active: true, level: 0 })
    meter.observe(0.1, 100)
    expect(meter.snapshot(true, 150).level).toBeGreaterThan(0)
    expect(meter.snapshot(true, 700).level).toBe(0)
    expect(meter.snapshot(false, 150)).toEqual({ active: false, level: 0 })
    expect(meter.snapshot(true, 160).level).toBe(0)
  })
  it('shrinks the native hit area while preserving bottom-center alignment', () => {
    expect(activityBounds({ x: -1440, y: 24, width: 1440, height: 800 }, true)).toEqual({
      x: -752, y: 784, width: 64, height: 24
    })
  })
  it('rejects invalid values and clamps loud audio', () => {
    const meter = new ActivityMeter()
    meter.observe(NaN, 0)
    expect(meter.snapshot(true, 1).level).toBe(0)
    meter.observe(4, 2)
    expect(meter.snapshot(true, 3).level).toBe(1)
  })
  it('centers above the Dock within negative-coordinate displays', () => {
    expect(activityBounds({ x: -1440, y: 24, width: 1440, height: 800 })).toEqual({
      x: -850, y: 762, width: 260, height: 46
    })
  })
})
