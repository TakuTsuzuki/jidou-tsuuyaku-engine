import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { decideTipNudge, snoozeUntil, TIP_NUDGE_RULES, tipNudgeHidden, tipNudgeOptInAvailable, type TipNudgeFacts } from '../src/shared/tipNudge'
import { TIP_NUDGE_PATTERNS, TIP_NUDGE_PATTERNS_BY_LANGUAGE } from '../src/shared/tipNudgeCopy'
import { UI_LANGUAGES } from '../src/shared/uiLanguage'
import { legalCopyViolations } from '../src/shared/billing/flexiblePricing'

const DAY = 86_400_000
const base = (over: Partial<TipNudgeFacts> = {}): TipNudgeFacts => ({
  nowMs: 100 * DAY, installedAtMs: 0, lastPaidAtMs: null, lastTicketAtMs: null, lastShownAtMs: null, snoozedUntilMs: null,
  shownCount: 0, meetingActive: false, moment: 'app_opened', optIn: 'default', monthlySupportActive: false, cumulativePaidJpy: 0, completedMeetings: 3, ...over
})

describe('S70-1 おねだりは会議を邪魔せず、会議2回までは出ず、払った人には週1回', () => {
  it('会議中は絶対に出ない', () => {
    expect(decideTipNudge(base({ meetingActive: true }))).toEqual({ kind: 'quiet', reason: 'meeting' })
  })
  it('黙る月は無いが、会議を2回終えるまでは他人扱いで出ない(価値を受け取ってから)', () => {
    expect(decideTipNudge(base({ nowMs: 0 })).kind).toBe('show')
    expect(TIP_NUDGE_RULES.quietDaysAfterInstall).toBe(0)
    expect(decideTipNudge(base({ completedMeetings: 0 }))).toEqual({ kind: 'quiet', reason: 'stranger' })
    expect(decideTipNudge(base({ completedMeetings: 1 }))).toEqual({ kind: 'quiet', reason: 'stranger' })
    expect(decideTipNudge(base({ completedMeetings: 2 })).kind).toBe('show')
  })
  it('距離感(rev5): 最初の3回は真面目、そのあと1週間黙り、戻ってきたら名言と猫。10回目からゲームとギャルゲーが混ざる', () => {
    const at = (n: number, extra: Partial<Parameters<typeof base>[0]> = {}) => { const d = decideTipNudge(base({ shownCount: n, ...extra })); return d.kind === 'show' ? d.pattern : null }
    expect(at(0)!.id).toBe('sincere-coffee'); expect(at(1)!.id).toBe('sincere-free'); expect(at(2)!.id).toBe('sincere-hitori')
    // the week of silence after the third ask (the only foreshadowing)
    expect(decideTipNudge(base({ shownCount: 3, lastShownAtMs: 100 * DAY - 2 * DAY }))).toEqual({ kind: 'quiet', reason: 'cooling' })
    expect(decideTipNudge(base({ shownCount: 3, lastShownAtMs: 100 * DAY - 8 * DAY })).kind).toBe('show')
    // shows 4–9: quotes, cats, the odd polite line or confession — never a game or the dating-sim, at any moment
    for (let i = 3; i < 10; i++) for (const moment of ['app_opened', 'meeting_ended', 'minutes_opened'] as const) {
      const p = at(i, { moment })!
      expect(p.stage, `${i}/${moment}`).not.toBe(0)
      expect(['game', 'galge']).not.toContain(p.pose)
    }
    const seen = new Set(Array.from({ length: 140 }, (_, i) => at(3 + i)!.id))
    expect(seen.has('bridge-anote')).toBe(true)
    expect(seen.has('polite-senjitsu')).toBe(true)
    expect(seen.has('sincere-coffee')).toBe(false)
  })
  it('10回目から: 会議直後は遊び(ゲーム・ギャルゲー)、起動時は挨拶(名言・猫)を優先する', () => {
    for (let i = 10; i < 22; i++) {
      const after = decideTipNudge(base({ shownCount: i, moment: 'meeting_ended' }))
      expect(after.kind === 'show' && (after.pattern.pose === 'game' || after.pattern.pose === 'galge')).toBe(true)
      const launch = decideTipNudge(base({ shownCount: i, moment: 'app_opened' }))
      expect(launch.kind === 'show' && launch.pattern.pose !== 'game' && launch.pattern.pose !== 'galge').toBe(true)
    }
  })
  it('rev6: 払った人(投げ銭・チケット・月額)には週1回。チェックを入れると二度と出ない。月額は最初から入っているが外せる', () => {
    // one-time payers: weekly, not daily
    expect(decideTipNudge(base({ lastPaidAtMs: 0, lastShownAtMs: 100 * DAY - 3 * DAY, shownCount: 12 }))).toEqual({ kind: 'quiet', reason: 'too_soon' })
    expect(decideTipNudge(base({ lastPaidAtMs: 0, lastShownAtMs: 100 * DAY - 8 * DAY, shownCount: 12 })).kind).toBe('show')
    expect(decideTipNudge(base({ lastTicketAtMs: 99 * DAY, lastShownAtMs: 100 * DAY - 3 * DAY, shownCount: 12 }))).toEqual({ kind: 'quiet', reason: 'too_soon' })
    expect(decideTipNudge(base({ lastPaidAtMs: 99 * DAY })).kind).toBe('show')
    // non-payers stay daily
    expect(decideTipNudge(base({ lastShownAtMs: 100 * DAY - 3 * DAY, shownCount: 12 })).kind).toBe('show')
    // the tick: never again, for anyone who paid; ignored for non-payers (no switch)
    expect(decideTipNudge(base({ lastPaidAtMs: 0, optIn: 'off' }))).toEqual({ kind: 'quiet', reason: 'opted_out' })
    expect(decideTipNudge(base({ lastTicketAtMs: 0, optIn: 'off' }))).toEqual({ kind: 'quiet', reason: 'opted_out' })
    expect(decideTipNudge(base({ monthlySupportActive: true, optIn: 'off' }))).toEqual({ kind: 'quiet', reason: 'opted_out' })
    expect(decideTipNudge(base({ optIn: 'off' })).kind).toBe('show')
    // monthly plan: ticked by default (quiet); untick ('on') and they come back, weekly
    expect(decideTipNudge(base({ monthlySupportActive: true }))).toEqual({ kind: 'quiet', reason: 'monthly_supporter' })
    expect(decideTipNudge(base({ monthlySupportActive: true, optIn: 'on', shownCount: 12 })).kind).toBe('show')
    expect(decideTipNudge(base({ monthlySupportActive: true, optIn: 'on', shownCount: 12, lastShownAtMs: 100 * DAY - 3 * DAY }))).toEqual({ kind: 'quiet', reason: 'too_soon' })
    expect(tipNudgeHidden('default', true)).toBe(true); expect(tipNudgeHidden('default', false)).toBe(false)
    expect(tipNudgeHidden('on', true)).toBe(false); expect(tipNudgeHidden('off', false)).toBe(true)
    expect(tipNudgeOptInAvailable(null, null, true)).toBe(true); expect(tipNudgeOptInAvailable(null, null)).toBe(false)
    expect(decideTipNudge(base({ meetingActive: true, optIn: 'on' }))).toEqual({ kind: 'quiet', reason: 'meeting' })
  })
  it('「また今度」は14日黙り、間隔は毎日1回', () => {
    expect(decideTipNudge(base({ snoozedUntilMs: snoozeUntil(100 * DAY - DAY) }))).toEqual({ kind: 'quiet', reason: 'snoozed' })
    expect(TIP_NUDGE_RULES.intervalDays(false)).toBe(1); expect(TIP_NUDGE_RULES.intervalDays(true)).toBe(7)
    expect(decideTipNudge(base({ lastShownAtMs: 100 * DAY - DAY / 2, shownCount: 1 }))).toEqual({ kind: 'quiet', reason: 'too_soon' })
    expect(decideTipNudge(base({ lastShownAtMs: 99 * DAY, shownCount: 12 })).kind).toBe('show')
  })
  it('文言は回り持ちで、会議直後だけの文言は起動時には出ない', () => {
    const first = decideTipNudge(base({ shownCount: 0 })); const second = decideTipNudge(base({ shownCount: 1 }))
    expect(first.kind === 'show' && second.kind === 'show' && first.pattern.id !== second.pattern.id).toBe(true)
    for (let i = 0; i < 120; i++) {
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
      expect(patterns.length, language).toBeGreaterThanOrEqual(language === 'ja' ? 100 : 14)
      expect(patterns.filter((p) => p.pose === 'quote').length, language).toBeGreaterThanOrEqual(language === 'ja' ? 60 : 2)
      if (language === 'ja') {
        expect(patterns.filter((p) => p.pose === 'cat').length).toBeGreaterThanOrEqual(10)
        expect(patterns.filter((p) => p.pose === 'game').length).toBeGreaterThanOrEqual(5)
        expect(patterns.filter((p) => p.pose === 'galge').length).toBeGreaterThanOrEqual(20)
        for (const p of patterns) if (p.pose === 'game') expect(p.game, p.id).toBeTruthy()
        for (const p of patterns) expect(p.text, `${language}:${p.id}`).not.toMatch(/寄付|贈与|プレゼント|景品/u)
        for (const p of patterns) if (p.pose === 'quote') expect(p.portrait, `${language}:${p.id}`).toBeTruthy()
      }
      expect(new Set(patterns.map((p) => p.id)).size, language).toBe(patterns.length)
      for (const p of patterns) {
        const cjk = language === 'ja' || language === 'zh-Hans' || language === 'ko'
        expect(p.text.length, `${language}:${p.id}`).toBeLessThanOrEqual(p.pose === 'quote' || p.pose === 'galge' ? (cjk ? 90 : 160) : (cjk ? 70 : 130))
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

describe('S70-6 累計5万円の相談特典は料金画面に明記し、法的禁止語を含まない', () => {
  it('投げ銭カードの文面に特典・後日連絡・乗れない場合の断りがあり、寄付/景品の語がない', () => {
    const source = readFileSync(resolve(__dirname, '../src/renderer/src/billing/SmallSheets.tsx'), 'utf8')
    expect(source).toMatch(/累計5万円以上で、開発者が1時間、何でも相談に乗ります/u)
    expect(source).toMatch(/後日ご連絡します/u)
    expect(source).toMatch(/乗れない・連絡しないこともあります/u)
    expect(legalCopyViolations(source.match(/累計5万円以上[^']*/u)?.[0] ?? '')).toEqual([])
  })
})


import { decideEligibleTipNudge } from '../src/shared/tipNudge'
describe('S71-5 おねだり資格の入口', () => {
  it('paid_tierはoptIn=onでもquiet、対象者の既存判定は不変', () => {
    expect(decideEligibleTipNudge(false, base({ optIn: 'on' }))).toEqual({ kind: 'quiet', reason: 'paid_tier' })
    expect(decideEligibleTipNudge(true, base())).toEqual(decideTipNudge(base()))
    expect(decideEligibleTipNudge(true, base({ meetingActive: true }))).toEqual({ kind: 'quiet', reason: 'meeting' })
  })
})
