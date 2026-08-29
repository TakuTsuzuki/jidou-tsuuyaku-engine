export interface HistorySelectionState {
  selectedStamps: ReadonlySet<string>
  focusedStamp: string | null
  rangeAnchor: string | null
}

export const EMPTY_HISTORY_SELECTION: HistorySelectionState = {
  selectedStamps: new Set(), focusedStamp: null, rangeAnchor: null
}

const visibleSet = (visible: readonly string[]) => new Set(visible)
const range = (visible: readonly string[], from: string, to: string): string[] => {
  const a = visible.indexOf(from)
  const b = visible.indexOf(to)
  if (a < 0 || b < 0) return [to]
  return visible.slice(Math.min(a, b), Math.max(a, b) + 1)
}

export function clickHistorySelection(
  state: HistorySelectionState,
  stamp: string,
  visible: readonly string[],
  modifiers: { meta: boolean; shift: boolean }
): HistorySelectionState {
  if (!visible.includes(stamp)) return state
  if (modifiers.shift) {
    const anchor = state.rangeAnchor && visible.includes(state.rangeAnchor) ? state.rangeAnchor : stamp
    const selected = modifiers.meta ? new Set(state.selectedStamps) : new Set<string>()
    for (const id of range(visible, anchor, stamp)) selected.add(id)
    return { selectedStamps: selected, focusedStamp: stamp, rangeAnchor: anchor }
  }
  if (modifiers.meta) {
    const selected = new Set(state.selectedStamps)
    const wasSelected = selected.has(stamp)
    if (wasSelected) selected.delete(stamp)
    else selected.add(stamp)
    // macOS-style discontiguous selection keeps the last positive anchor when a
    // different row is toggled off, so a following Shift click can extend from it.
    const rangeAnchor = wasSelected && state.rangeAnchor !== stamp
      ? state.rangeAnchor
      : stamp
    return { selectedStamps: selected, focusedStamp: stamp, rangeAnchor }
  }
  return { selectedStamps: new Set([stamp]), focusedStamp: stamp, rangeAnchor: stamp }
}

export function moveHistoryFocus(
  state: HistorySelectionState,
  visible: readonly string[],
  direction: -1 | 1,
  extend: boolean
): HistorySelectionState {
  if (visible.length === 0) return EMPTY_HISTORY_SELECTION
  const current = state.focusedStamp ? visible.indexOf(state.focusedStamp) : -1
  const nextIndex = Math.max(0, Math.min(visible.length - 1, current < 0 ? (direction > 0 ? 0 : visible.length - 1) : current + direction))
  const next = visible[nextIndex]
  if (!extend) return { selectedStamps: new Set([next]), focusedStamp: next, rangeAnchor: next }
  const anchor = state.rangeAnchor && visible.includes(state.rangeAnchor)
    ? state.rangeAnchor
    : (state.focusedStamp && visible.includes(state.focusedStamp) ? state.focusedStamp : next)
  return { selectedStamps: new Set(range(visible, anchor, next)), focusedStamp: next, rangeAnchor: anchor }
}

export function selectAllVisibleHistory(visible: readonly string[]): HistorySelectionState {
  return {
    selectedStamps: new Set(visible),
    focusedStamp: visible[0] ?? null,
    rangeAnchor: visible[0] ?? null
  }
}

export function rightClickHistorySelection(
  state: HistorySelectionState,
  stamp: string,
  visible: readonly string[]
): HistorySelectionState {
  return state.selectedStamps.has(stamp)
    ? { ...state, focusedStamp: stamp }
    : clickHistorySelection(state, stamp, visible, { meta: false, shift: false })
}

export function reconcileHistorySelection(
  state: HistorySelectionState,
  visible: readonly string[]
): HistorySelectionState {
  const allowed = visibleSet(visible)
  const selected = new Set([...state.selectedStamps].filter((stamp) => allowed.has(stamp)))
  const focusedStamp = state.focusedStamp && allowed.has(state.focusedStamp) ? state.focusedStamp : null
  const rangeAnchor = state.rangeAnchor && allowed.has(state.rangeAnchor) ? state.rangeAnchor : null
  return { selectedStamps: selected, focusedStamp, rangeAnchor }
}
