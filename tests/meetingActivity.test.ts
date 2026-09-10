import { describe, expect, it } from 'vitest'
import { activityBounds } from '../src/shared/meetingActivity'

describe('S60-6 meeting indicator bounds', () => {
  it('sits at the bottom right of the work area, including negative-coordinate displays', () => {
    expect(activityBounds({ x: -1440, y: 24, width: 1440, height: 800 })).toEqual({
      x: -52, y: 772, width: 36, height: 36
    })
  })
  it('respects a right-side Dock and the work area origin', () => {
    expect(activityBounds({ x: 1920, y: 24, width: 1300, height: 850 })).toEqual({
      x: 3168, y: 822, width: 36, height: 36
    })
  })
  it('keeps the entire native hit area inside a small display', () => {
    expect(activityBounds({ x: 100, y: -40, width: 28, height: 30 })).toEqual({
      x: 100, y: -40, width: 28, height: 30
    })
  })
})
