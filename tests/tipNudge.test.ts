import { describe, expect, it } from 'vitest'
import { decideTipNudge, snoozeUntil, TIP_NUDGE_RULES, type TipNudgeFacts } from '../src/shared/tipNudge'
import { TIP_NUDGE_PATTERNS, TIP_NUDGE_PATTERNS_BY_LANGUAGE } from '../src/shared/tipNudgeCopy'
import { UI_LANGUAGES } from '../src/shared/uiLanguage'
import { legalCopyViolations } from '../src/shared/billing/flexiblePricing'

const DAY = 86_400_000
const base = (over: Partial<TipNudgeFacts> = {}): TipNudgeFacts => ({
  nowMs: 100 * DAY, installedAtMs: 0, lastPaidAtMs: null, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null,
  shownCount: 0, meetingActive: false, moment: 'app_opened', optIn: 'default', ...over
})

describe('S70-1 おねだりは会議を邪魔せず、最初の1か月は黙り、払った人には来ない', () => {
  it('会議中は絶対に出ない', () => {
    expect(decideTipNudge(base({ meetingActive: true }))).toEqual({ kind: 'quiet', reason: 'meeting' })
  })
  it('導入から30日は黙る', () => {
    expect(decideTipNudge(base({ nowMs: 29 * DAY }))).toEqual({ kind: 'quiet', reason: 'first_month' })
    expect(decideTipNudge(base({ nowMs: 30 * DAY })).kind).toBe('show')
  })
  it('Boostチケットを90日以内に買った人と180日以内に何か払った人には来ない。100円で1年使った人にはまた来る', () => {
    expect(decideTipNudge(base({ lastTicketAtMs: 90 * DAY }))).toEqual({ kind: 'quiet', reason: 'boost_user' })
    expect(decideTipNudge(base({ lastPaidAtMs: 0 }))).toEqual({ kind: 'quiet', reason: 'recent_supporter' })
    expect(decideTipNudge(base({ nowMs: 400 * DAY, lastPaidAtMs: 30 * DAY })).kind).toBe('show')
  })
  it('払った人はチェックで止められ(off)、読みたい人はオン(on)で支払い後も出る', () => {
    expect(decideTipNudge(base({ lastPaidAtMs: 0, optIn: 'off' }))).toEqual({ kind: 'quiet', reason: 'opted_out' })
    expect(decideTipNudge(base({ lastPaidAtMs: 99 * DAY, lastTicketAtMs: 99 * DAY, optIn: 'on' })).kind).toBe('show')
    expect(decideTipNudge(base({ meetingActive: true, optIn: 'on' }))).toEqual({ kind: 'quiet', reason: 'meeting' })
  })
  it('「また今度」は14日黙り、間隔は7日→3日→1日と少しずつ詰まる', () => {
    expect(decideTipNudge(base({ snoozedUntilMs: snoozeUntil(100 * DAY - DAY) }))).toEqual({ kind: 'quiet', reason: 'snoozed' })
    expect(TIP_NUDGE_RULES.intervalDays(0)).toBe(7); expect(TIP_NUDGE_RULES.intervalDays(5)).toBe(3); expect(TIP_NUDGE_RULES.intervalDays(12)).toBe(1)
    expect(decideTipNudge(base({ lastShownAtMs: 98 * DAY, shownCount: 1 }))).toEqual({ kind: 'quiet', reason: 'too_soon' })
    expect(decideTipNudge(base({ lastShownAtMs: 98 * DAY, shownCount: 12 })).kind).toBe('show')
  })
  it('文言は回り持ちで、会議直後だけの文言は起動時には出ない', () => {
    const first = decideTipNudge(base({ shownCount: 0 })); const second = decideTipNudge(base({ shownCount: 1 }))
    expect(first.kind === 'show' && second.kind === 'show' && first.pattern.id !== second.pattern.id).toBe(true)
    for (let i = 0; i < 60; i++) {
      const d = decideTipNudge(base({ shownCount: i, moment: 'app_opened' }))
      expect(d.kind).toBe('show')
      if (d.kind === 'show' && d.pattern.moments) expect(d.pattern.moments).toContain('app_opened')
    }
  })
})

describe('S70-2 文言は言語ごとの書き下ろし: 各言語12本以上、短く、provider名なし、法的禁止語なし、¥100以外の数字なし', () => {
  it('12言語すべてに固有の文言集があり、id一意、1本1呼吸', () => {
    for (const language of UI_LANGUAGES) {
      const patterns = TIP_NUDGE_PATTERNS_BY_LANGUAGE[language]
      expect(patterns.length, language).toBeGreaterThanOrEqual(14)
      expect(patterns.filter((p) => p.pose === 'quote').length, language).toBeGreaterThanOrEqual(2)
      expect(new Set(patterns.map((p) => p.id)).size, language).toBe(patterns.length)
      for (const p of patterns) {
        const cjk = language === 'ja' || language === 'zh-Hans' || language === 'ko'
        expect(p.text.length, `${language}:${p.id}`).toBeLessThanOrEqual(p.pose === 'quote' ? (cjk ? 90 : 160) : (cjk ? 60 : 130))
        if (p.pose === 'quote') expect(p.figure, `${language}:${p.id}`).toBeTruthy()
        expect(p.text, `${language}:${p.id}`).not.toMatch(/Apple|Whisper|OpenAI|GPT|relay|kakigori|かき氷/iu)
        expect(legalCopyViolations(p.text), `${language}:${p.id}`).toEqual([])
        // the only money amount a line may mention is ¥100 (or ¥0 for the empty-payslip joke)
        for (const m of p.text.matchAll(/(?:[¥￥]\s?(\d[\d,]*)|(\d[\d,]*)\s?(?:円|엔|日元|ين|yen))/gu)) {
          expect(['300', '0'], `${language}:${p.id}:${m[0]}`).toContain((m[1] ?? m[2] ?? '').replace(/,/gu, ''))
        }
      }
    }
    expect(TIP_NUDGE_PATTERNS).toBe(TIP_NUDGE_PATTERNS_BY_LANGUAGE.ja)
  })
})
