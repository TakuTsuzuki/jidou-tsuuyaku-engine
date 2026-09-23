import type { WindowBounds } from './windowSurface'

/** S60-6: what the background indicator shows. Main projects it from Listen and window focus. */
export interface MeetingActivityState { startedAtMs: number }

/**
 * S60-6: while one of the app's own windows is in front the user already sees the meeting,
 * so the indicator is shown only in the background. An idle warning is shown regardless.
 */
export function activityVisible(input: {
  listening: boolean; indicatorEnabled: boolean; appInFront: boolean; warning: boolean
}): boolean {
  return input.warning || (input.listening && input.indicatorEnabled && !input.appInFront)
}

/** Keep the complete hit area above the Dock, without covering the center of the screen. */
export function activityBounds(area: WindowBounds, warning = false): WindowBounds {
  const width = Math.min(warning ? 400 : 236, area.width)
  const height = Math.min(warning ? 252 : 44, area.height)
  return { x: Math.max(area.x, area.x + area.width - width - 16),
    y: Math.max(area.y, area.y + area.height - height - 16), width, height }
}

/** Elapsed meeting time as H:MM:SS / M:SS. Wall-clock skew never shows a negative time. */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1_000))
  const h = Math.floor(total / 3_600)
  const m = Math.floor((total % 3_600) / 60)
  const s = String(total % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}
