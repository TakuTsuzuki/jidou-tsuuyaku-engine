import type { WindowBounds } from './windowSurface'

export interface ActivitySurfaceState extends MeetingActivity { collapsed: boolean }

export interface MeetingActivity { active: boolean; level: number }

/** Display-only envelope; retains no audio or transcript. */
export class ActivityMeter {
  private level = 0
  private at = -Infinity
  observe(normalizedRms: number, now: number): void {
    if (!Number.isFinite(normalizedRms)) return
    this.level = Math.max(0, Math.min(1, Math.sqrt(Math.max(0, normalizedRms))))
    this.at = now
  }
  snapshot(active: boolean, now: number): MeetingActivity {
    if (!active) { this.level = 0; this.at = -Infinity }
    return { active, level: active && now - this.at < 500 ? this.level : 0 }
  }
}

export function activityBounds(area: WindowBounds, collapsed = false): WindowBounds {
  const width = Math.min(collapsed ? 64 : 260, area.width)
  const height = Math.min(collapsed ? 24 : 46, area.height)
  return { x: Math.round(area.x + (area.width - width) / 2),
    y: Math.max(area.y, area.y + area.height - height - 16), width, height }
}
