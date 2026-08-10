import { describe, expect, it } from 'vitest'
import {
  DEFAULT_UI_LAYOUT,
  LAYOUT_LIMITS,
  resolveRightDrag,
  resolveSidebarDrag
} from '../src/shared/cockpitLayout'

describe('S26-5 v2: リサイズスプリッタのスナップ(§2.6・macOS標準の表示/非表示2状態)', () => {
  it('サイドバー: 最小幅以上は表示のままクランプ', () => {
    expect(resolveSidebarDrag(260)).toEqual({ visible: true, width: 260 })
    expect(resolveSidebarDrag(9999)).toEqual({ visible: true, width: LAYOUT_LIMITS.sidebar.max })
    expect(resolveSidebarDrag(LAYOUT_LIMITS.sidebar.min)).toEqual({
      visible: true,
      width: LAYOUT_LIMITS.sidebar.min
    })
  })

  it('サイドバー: 最小幅未満へ引き切ると非表示(幅は既定値へ戻し復帰に使う)', () => {
    expect(resolveSidebarDrag(LAYOUT_LIMITS.sidebar.min - 1)).toEqual({
      visible: false,
      width: DEFAULT_UI_LAYOUT.sidebarWidth
    })
    expect(resolveSidebarDrag(-50)).toEqual({
      visible: false,
      width: DEFAULT_UI_LAYOUT.sidebarWidth
    })
  })

  it('右パネル: 最小幅以上は表示のままクランプ、未満で非表示', () => {
    expect(resolveRightDrag(320)).toEqual({ visible: true, width: 320 })
    expect(resolveRightDrag(9999)).toEqual({ visible: true, width: LAYOUT_LIMITS.right.max })
    expect(resolveRightDrag(LAYOUT_LIMITS.right.min - 1)).toEqual({
      visible: false,
      width: DEFAULT_UI_LAYOUT.rightWidth
    })
  })

  it('既定レイアウトは各カラムの最小幅を満たす', () => {
    expect(DEFAULT_UI_LAYOUT.sidebarWidth).toBeGreaterThanOrEqual(LAYOUT_LIMITS.sidebar.min)
    expect(DEFAULT_UI_LAYOUT.rightWidth).toBeGreaterThanOrEqual(LAYOUT_LIMITS.right.min)
  })
})
