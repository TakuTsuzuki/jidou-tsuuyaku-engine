import { describe, expect, it } from 'vitest'
import { activityBounds, activityVisible, formatElapsed } from '../src/shared/meetingActivity'

describe('S60-6 meeting indicator bounds', () => {
  it('S60-7 expands the warning but stays inside the display work area', () => {
    expect(activityBounds({ x: -600, y: 24, width: 600, height: 400 }, true)).toEqual({
      x: -416, y: 156, width: 400, height: 252
    })
    expect(activityBounds({ x: 10, y: 20, width: 320, height: 200 }, true)).toEqual({
      x: 10, y: 20, width: 320, height: 200
    })
  })
  it('sits at the bottom right of the work area, including negative-coordinate displays', () => {
    expect(activityBounds({ x: -1440, y: 24, width: 1440, height: 800 })).toEqual({
      x: -252, y: 764, width: 236, height: 44
    })
  })
  it('respects a right-side Dock and the work area origin', () => {
    expect(activityBounds({ x: 1920, y: 24, width: 1300, height: 850 })).toEqual({
      x: 2968, y: 814, width: 236, height: 44
    })
  })
  it('keeps the entire native hit area inside a small display', () => {
    expect(activityBounds({ x: 100, y: -40, width: 28, height: 30 })).toEqual({
      x: 100, y: -40, width: 28, height: 30
    })
  })
})

describe('S60-6 background-only indicator', () => {
  const base = { listening: true, indicatorEnabled: true, appInFront: false, warning: false }
  it('shows only while the meeting runs behind other apps', () => {
    expect(activityVisible(base)).toBe(true)
    expect(activityVisible({ ...base, appInFront: true })).toBe(false)
    expect(activityVisible({ ...base, listening: false })).toBe(false)
    expect(activityVisible({ ...base, indicatorEnabled: false })).toBe(false)
  })
  it('S60-7/S60-10 a warning is shown regardless of focus, listening or the setting', () => {
    expect(activityVisible({ listening: false, indicatorEnabled: false, appInFront: true, warning: true })).toBe(true)
  })
  it('formats elapsed time and never shows a negative time', () => {
    expect(formatElapsed(2_832_000)).toBe('47:12')
    expect(formatElapsed(5_025_000)).toBe('1:23:45')
    expect(formatElapsed(-5_000)).toBe('0:00')
  })
})
