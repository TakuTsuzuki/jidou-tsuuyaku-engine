import type { WindowBounds } from './windowSurface'

/** Keep the complete hit area above the Dock, without covering the center of the screen. */
export function activityBounds(area: WindowBounds, warning = false): WindowBounds {
  const width = Math.min(warning ? 400 : 36, area.width)
  const height = Math.min(warning ? 252 : 36, area.height)
  return { x: Math.max(area.x, area.x + area.width - width - 16),
    y: Math.max(area.y, area.y + area.height - height - 16), width, height }
}
