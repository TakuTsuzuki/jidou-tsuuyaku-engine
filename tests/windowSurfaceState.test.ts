import { describe, expect, it } from 'vitest'
import {
  clampCaptionBounds,
  quickCaptionPlan,
  type WindowBounds
} from '../src/shared/windowSurface'

describe('S60-1/S60-2 window surface state', () => {
  const workArea: WindowBounds = { x: 100, y: 50, width: 1_200, height: 800 }

  it('画面外の保存boundsをworkAreaへ戻し、最小サイズを守る', () => {
    expect(clampCaptionBounds(
      { x: 5_000, y: -500, width: 120, height: 80 },
      workArea
    )).toEqual({ x: 964, y: 50, width: 320, height: 180 })
  })

  it('workAreaより大きいboundsは画面内へ縮める', () => {
    expect(clampCaptionBounds(
      { x: 0, y: 0, width: 2_000, height: 1_500 },
      workArea
    )).toEqual(workArea)
  })

  it('クイック字幕はinactive時だけstartし、active時はsurfaceだけをtoggleする', () => {
    expect(quickCaptionPlan({ listening: false, captionVisible: false })).toEqual({
      startListening: true,
      captionAction: 'show'
    })
    expect(quickCaptionPlan({ listening: true, captionVisible: false })).toEqual({
      startListening: false,
      captionAction: 'show'
    })
    expect(quickCaptionPlan({ listening: true, captionVisible: true })).toEqual({
      startListening: false,
      captionAction: 'hide'
    })
  })
})
