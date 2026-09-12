/** S70 prototype persistence (per-viewer, never money state). Moves to the main settings store when productised. */
export interface TipNudgeRecord {
  installedAtMs: number
  lastPaidAtMs: number | null
  lastTicketAtMs: number | null
  lastShownAtMs: number | null
  snoozedUntilMs: number | null
  shownCount: number
  dismissedCount: number
  optIn: 'default' | 'on' | 'off'
  monthlySupportActive: boolean
  cumulativePaidJpy: number
  completedMeetings: number
}
const KEY = 'jido.tipNudge.v1'

export function readTipNudgeRecord(nowMs: number): TipNudgeRecord {
  try {
    const raw = window.localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TipNudgeRecord>
      if (typeof parsed.installedAtMs === 'number') {
        return {
          installedAtMs: parsed.installedAtMs,
          lastPaidAtMs: typeof parsed.lastPaidAtMs === 'number' ? parsed.lastPaidAtMs : null,
          lastTicketAtMs: typeof parsed.lastTicketAtMs === 'number' ? parsed.lastTicketAtMs : null,
          lastShownAtMs: typeof parsed.lastShownAtMs === 'number' ? parsed.lastShownAtMs : null,
          snoozedUntilMs: typeof parsed.snoozedUntilMs === 'number' ? parsed.snoozedUntilMs : null,
          shownCount: typeof parsed.shownCount === 'number' ? parsed.shownCount : 0,
          dismissedCount: typeof parsed.dismissedCount === 'number' ? parsed.dismissedCount : 0,
          optIn: parsed.optIn === 'on' || parsed.optIn === 'off' ? parsed.optIn : 'default',
          monthlySupportActive: parsed.monthlySupportActive === true,
          cumulativePaidJpy: typeof parsed.cumulativePaidJpy === 'number' ? parsed.cumulativePaidJpy : 0,
          completedMeetings: typeof parsed.completedMeetings === 'number' ? parsed.completedMeetings : 0
        }
      }
    }
  } catch { /* storage unavailable: behave as a fresh install */ }
  const fresh: TipNudgeRecord = { installedAtMs: nowMs, lastPaidAtMs: null, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null, shownCount: 0, dismissedCount: 0, optIn: 'default', monthlySupportActive: false, cumulativePaidJpy: 0, completedMeetings: 0 }
  writeTipNudgeRecord(fresh)
  return fresh
}

/** Debug/capture only: force a pattern id at the next evaluation (`jido.tipNudge.force`). Cleared after use. */
export function takeTipNudgeForce(): string | null {
  try { const id = window.localStorage.getItem('jido.tipNudge.force'); if (id) window.localStorage.removeItem('jido.tipNudge.force'); return id } catch { return null }
}

export function writeTipNudgeRecord(record: TipNudgeRecord): void {
  try { window.localStorage.setItem(KEY, JSON.stringify(record)) } catch { /* ignore */ }
}
