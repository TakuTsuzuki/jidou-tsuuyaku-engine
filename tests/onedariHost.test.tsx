import { beforeEach, describe, expect, it } from 'vitest'
import { freshLedger } from 'onedari'
import { LEGACY_KEY, NEVER_PAID, ONEDARI_FORCE_KEY, ONEDARI_LEDGER_KEY, PAID_FACTS_KEY, migrateLegacyRecord, onedariStore, readPaidFacts, takeForcedPatternId, writePaidFacts } from '../src/renderer/src/onedari/host'

const DAY = 86_400_000
const legacy = { installedAtMs: 5 * DAY, lastPaidAtMs: 50 * DAY, lastTicketAtMs: null, lastShownAtMs: 90 * DAY, snoozedUntilMs: 95 * DAY, shownCount: 7, dismissedCount: 3, optIn: 'off', monthlySupportActive: false, cumulativePaidJpy: 800, completedMeetings: 4 }

beforeEach(() => window.localStorage.clear())

describe('S70-3 記録は onedari の台帳(jido.onedari.v1)+ host の支払い事実(jido.tipNudge.paid.v1)。S70 プロトタイプの記録は一度だけ移行する', () => {
  it('migrateLegacyRecord: 判定に要る値(表示数・最終表示・snooze・設定・会議数)を引き継ぎ、履歴と図鑑は空、支払い事実は host 側へ', () => {
    const m = migrateLegacyRecord(legacy, 100 * DAY)!
    expect(m.ledger).toEqual({ ...freshLedger(100 * DAY), installedAt: 5 * DAY, valueEvents: 4, shownCount: 7, lastShownAt: 90 * DAY, snoozedUntil: 95 * DAY, preference: 'off' })
    expect(m.paid).toEqual({ lastPaidAt: 50 * DAY, lastTicketAt: null, monthlyActive: false, cumulativePaidJpy: 800 })
    expect(migrateLegacyRecord(null, 0)).toBeNull(); expect(migrateLegacyRecord({ shownCount: 3 }, 0)).toBeNull()
    expect(migrateLegacyRecord({ installedAtMs: 1, optIn: 'weird', shownCount: 'x' }, 9)!.ledger).toEqual({ ...freshLedger(9), installedAt: 1 })
  })
  it('onedariStore: 新 key があればそれを読む。無ければ旧 key から移行して新 key と支払い key を書く。旧 key は残す(再移行しない)', () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(legacy))
    const store = onedariStore(() => 100 * DAY)
    const ledger = store.read()!
    expect(ledger.shownCount).toBe(7); expect(ledger.preference).toBe('off')
    expect(JSON.parse(window.localStorage.getItem(ONEDARI_LEDGER_KEY)!).shownCount).toBe(7)
    expect(readPaidFacts().lastPaidAt).toBe(50 * DAY)
    expect(window.localStorage.getItem(LEGACY_KEY)).not.toBeNull()
    store.write({ ...ledger, shownCount: 8 })
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify({ ...legacy, shownCount: 99 }))
    expect(onedariStore().read()!.shownCount).toBe(8)
  })
  it('何も無ければ null(hook が fresh に倒す)。支払い事実は書いた通りに読める。壊れた値は fresh 扱い', () => {
    expect(onedariStore().read()).toBeNull(); expect(readPaidFacts()).toEqual(NEVER_PAID)
    writePaidFacts({ lastPaidAt: 1, lastTicketAt: 2, monthlyActive: true, cumulativePaidJpy: 300 })
    expect(readPaidFacts()).toEqual({ lastPaidAt: 1, lastTicketAt: 2, monthlyActive: true, cumulativePaidJpy: 300 })
    window.localStorage.setItem(PAID_FACTS_KEY, '{oops'); expect(readPaidFacts()).toEqual(NEVER_PAID)
    window.localStorage.setItem(ONEDARI_LEDGER_KEY, JSON.stringify({ v: 9 })); expect(onedariStore().read()).toBeNull()
  })
  it('支払い事実だけ無く台帳がある状態で旧 key を読んでも、台帳は上書きされない', () => {
    window.localStorage.setItem(LEGACY_KEY, JSON.stringify(legacy))
    window.localStorage.setItem(ONEDARI_LEDGER_KEY, JSON.stringify({ ...freshLedger(1), shownCount: 42 }))
    expect(readPaidFacts().lastPaidAt).toBe(50 * DAY)
    expect(onedariStore().read()!.shownCount).toBe(42)
  })
  it('撮影用の force は一度だけ取れる', () => {
    window.localStorage.setItem(ONEDARI_FORCE_KEY, 'soseki-wagahai')
    expect(takeForcedPatternId()).toBe('soseki-wagahai'); expect(takeForcedPatternId()).toBeNull()
  })
})
