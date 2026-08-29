import { describe, expect, it } from 'vitest'
import {
  EMPTY_HISTORY_SELECTION,
  clickHistorySelection,
  moveHistoryFocus,
  reconcileHistorySelection,
  rightClickHistorySelection,
  selectAllVisibleHistory
} from '../src/renderer/src/historySelection'

const visible = ['a', 'b', 'c', 'd']
const ids = (state: { selectedStamps: ReadonlySet<string> }) => [...state.selectedStamps]

describe('Q16 macOS history list selection contract', () => {
  it('plain/Cmd/Shift click maintain selected set, focus and range anchor', () => {
    let state = clickHistorySelection(EMPTY_HISTORY_SELECTION, 'b', visible, { meta: false, shift: false })
    expect(ids(state)).toEqual(['b'])
    state = clickHistorySelection(state, 'd', visible, { meta: true, shift: false })
    expect(ids(state)).toEqual(['b', 'd'])
    state = clickHistorySelection(state, 'b', visible, { meta: true, shift: false })
    expect(ids(state)).toEqual(['d'])
    state = clickHistorySelection(state, 'b', visible, { meta: false, shift: true })
    expect(ids(state)).toEqual(['b', 'c', 'd'])
    expect(state.focusedStamp).toBe('b')
    expect(state.rangeAnchor).toBe('d')
  })

  it('Arrow/Shift+Arrow and Cmd+A visible scope work; clear/reconcile removes hidden rows', () => {
    let state = moveHistoryFocus(EMPTY_HISTORY_SELECTION, visible, 1, false)
    expect(ids(state)).toEqual(['a'])
    state = moveHistoryFocus(state, visible, 1, true)
    state = moveHistoryFocus(state, visible, 1, true)
    expect(ids(state)).toEqual(['a', 'b', 'c'])
    state = selectAllVisibleHistory(['b', 'd'])
    expect(ids(state)).toEqual(['b', 'd'])
    state = reconcileHistorySelection(state, ['d'])
    expect(ids(state)).toEqual(['d'])
  })

  it('right click preserves a selected group and collapses only when target was not selected', () => {
    const multi = selectAllVisibleHistory(['a', 'b'])
    expect(ids(rightClickHistorySelection(multi, 'b', visible))).toEqual(['a', 'b'])
    expect(ids(rightClickHistorySelection(multi, 'c', visible))).toEqual(['c'])
  })
})
