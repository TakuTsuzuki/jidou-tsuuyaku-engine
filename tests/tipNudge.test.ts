import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { collection, decide, freshLedger, reduce, type HostFacts } from 'onedari'
import { CATALOG, PRODUCTS, patternsFor } from 'onedari/catalog'
import { UI_LANGUAGES } from '../src/shared/uiLanguage'
import { LEGAL_COPY_FORBIDDEN_TERMS, legalCopyViolations } from '../src/shared/billing/flexiblePricing'

const DAY = 86_400_000
const product = PRODUCTS['jido-tsuyaku']
const facts = (over: Partial<HostFacts> = {}): HostFacts => ({ now: 100 * DAY, moment: 'app_opened', busy: false, eligible: true, paid: { lastPaidAt: null, lastTicketAt: null, monthlyActive: false }, ...over })
const ready = { ...freshLedger(0), valueEvents: 3 }

describe('S70-1 おねだりの判定は onedari(O1)。engine が渡す製品設定が owner 裁定と一致する', () => {
  it('瞬間は app_opened / meeting_ended / minutes_opened、会議直後は遊び優先、会議2回まで出ない、未払い毎日・既払い3〜7日、真面目3回→沈黙7日、遊びは10回目から、また今度=14日', () => {
    expect([...product.moments].sort()).toEqual(['app_opened', 'meeting_ended', 'minutes_opened'])
    expect(product.schedule).toMatchObject({ minValueEvents: 2, intervalDays: { unpaid: { min: 1, max: 1 }, paid: { min: 3, max: 7 } }, sincereShows: 3, silenceDaysAfterSincere: 7, playfulFromShow: 10, snoozeDays: 14, preferPlayfulAt: ['meeting_ended'] })
  })
  it('会議中は出ない、会議を2回終えるまでは出ない、最初の一言は真面目な「コーヒー一杯」', () => {
    const ja = patternsFor(product, 'ja')
    expect(decide(product.schedule, ja, ready, facts({ busy: true }))).toEqual({ kind: 'quiet', reason: 'busy' })
    expect(decide(product.schedule, ja, { ...ready, valueEvents: 1 }, facts())).toEqual({ kind: 'quiet', reason: 'stranger' })
    const first = decide(product.schedule, ja, ready, facts())
    expect(first.kind === 'show' && first.pattern.id).toBe('sincere-coffee')
    for (let i = 10; i < 16; i++) {
      const after = decide(product.schedule, ja, { ...ready, shownCount: i }, facts({ moment: 'meeting_ended' }))
      expect(after.kind === 'show' && after.pattern.playful).toBe(true)
    }
  })
})

describe('S70-2 文言は onedari catalog(O5)。engine の12言語すべてに製品用の文言があり、engine の法的禁止語と一致する', () => {
  it('12言語それぞれ ≥14本(ja ≥100)、engine の禁止語で違反0、catalog の製品規約が engine の禁止語を全部含む', () => {
    for (const language of UI_LANGUAGES) {
      const patterns = patternsFor(product, language)
      expect(patterns.length, language).toBeGreaterThanOrEqual(language === 'ja' ? 100 : 14)
      for (const p of patterns) {
        expect(legalCopyViolations(p.text), `${language}:${p.id}`).toEqual([])
        if (p.decline) expect(legalCopyViolations(p.decline.text), `${language}:${p.id}:decline`).toEqual([])
        if (p.accept) expect(legalCopyViolations(p.accept.text), `${language}:${p.id}:accept`).toEqual([])
      }
      expect(CATALOG[language], language).toBeDefined()
    }
    // CORE-0b: the catalog's forbidden list is the engine's legal list (plus provider names). If one changes, the other must.
    for (const term of LEGAL_COPY_FORBIDDEN_TERMS) expect(product.editorial.forbidden, term).toContain(term)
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

describe('S71-5 おねだり資格の入口: pricingModelView.tipNudgeEligible が onedari の eligible', () => {
  it('tiers の有料 tier は eligible=false → ineligible(preference=on でも)、free は既存判定', () => {
    const ja = patternsFor(product, 'ja')
    expect(decide(product.schedule, ja, { ...ready, preference: 'on' }, facts({ eligible: false }))).toEqual({ kind: 'quiet', reason: 'ineligible' })
    expect(decide(product.schedule, ja, ready, facts({ eligible: false, busy: true }))).toEqual({ kind: 'quiet', reason: 'ineligible' })
    // pricingModelView(...).tipNudgeEligible per tier is fixed in pricingModel.test.ts (S71-2/S71-5)
  })
})

describe('S70-7 分岐と図鑑: 断った分岐は断った直後に出る、払った分岐は支払い完了で図鑑に入る(onedari O2-4)', () => {
  it('ギャルゲー20本は断った分岐を持つ。払った分岐は現状0本([OPEN] 別スレッドで投入)。図鑑は製品の文言集に対して collectible/collected を返す', () => {
    const ja = patternsFor(product, 'ja')
    const galge = ja.filter((p) => p.visual.kind === 'galge')
    expect(galge.length).toBeGreaterThanOrEqual(20)
    for (const p of galge) expect(p.decline?.text, p.id).toBe('……そっか。また今度ね。')
    expect(ja.filter((p) => p.accept).length).toBe(0)
    let ledger = reduce(product.schedule, ready, { type: 'shown', id: 'galge-coffee', at: 10, moment: 'meeting_ended', paid: false, roll: 0.5 })
    ledger = reduce(product.schedule, ledger, { type: 'declined', id: 'galge-coffee', at: 11, moment: 'meeting_ended' })
    const view = collection(ja, ledger)
    expect(view).toMatchObject({ collectible: 0, collected: 0 })
    expect(view.entries.find((e) => e.pattern.id === 'galge-coffee')).toMatchObject({ ask: 10, decline: 11, accept: null })
  })
})
