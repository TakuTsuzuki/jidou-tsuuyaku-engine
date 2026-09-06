import { describe, expect, it } from 'vitest'

import {
  initialBillingState,
  purchaseStatusEventFromWire,
  reduceBillingState,
  type BillingEvent
} from '../src/renderer/src/billing/reducer'
import {
  SERVER_ERROR_CODES,
  billingErrorCopy
} from '../src/renderer/src/billing/copy'
import {
  balancePresentation,
  billingModeForSpeakPhase,
  createCommercialPurchaseAction,
  createPersonalPurchaseAction,
  formatInstant,
  formatMoneySnapshot,
  quotaBadgePresentation,
  warningForMode
} from '../src/renderer/src/billing/format'
import {
  parseMoneySnapshot,
  type MoneySnapshot,
  type PurchaseActionPresentation
} from '../src/renderer/src/billing/types'

const commercialSnapshot: MoneySnapshot = {
  kind: 'commercial_balance',
  balanceJpy: 1_234,
  heldSen: 0,
  estimatedSecondsByMode: { listen: 5_400, consecutive: 1_200, simul: 300 },
  warnLevelByMode: { listen: 90, consecutive: 20, simul: 5 },
  freshness: { kind: 'fresh', computedAt: '2026-08-20T12:34:56Z' }
}

describe('S38-4/T103 Phase A billing reducer', () => {
  it('全state/eventを直交軸で遷移し、未知eventはstate不変+developer telemetryだけにfail-closeする', () => {
    let state = initialBillingState()
    let transition = reduceBillingState(state, { type: 'OPEN', surface: 'open_summary' })
    expect(transition.state).toMatchObject({ surface: 'open_summary', purchaseUi: { kind: 'loading_snapshot' } })

    state = transition.state
    transition = reduceBillingState(state, { type: 'SNAPSHOT_OK' })
    expect(transition.state.purchaseUi).toEqual({ kind: 'idle' })
    transition = reduceBillingState(transition.state, { type: 'SELECT_PACK', snapshotId: 'snap_A' })
    expect(transition.state.purchaseUi).toEqual({ kind: 'confirming', snapshotId: 'snap_A' })
    transition = reduceBillingState(transition.state, { type: 'CONFIRM' })
    expect(transition.state.purchaseUi).toEqual({ kind: 'opening_checkout', attemptId: null })
    expect(reduceBillingState(transition.state, { type: 'CONFIRM' }).state).toEqual(transition.state)

    transition = reduceBillingState(transition.state, { type: 'POST_RESPONSE_LOST' })
    expect(transition.state.purchaseUi).toEqual({ kind: 'opening_checkout', attemptId: null })
    transition = reduceBillingState(transition.state, { type: 'CATALOG_CHANGED', snapshotId: 'snap_B' })
    expect(transition.state.purchaseUi).toEqual({ kind: 'confirming', snapshotId: 'snap_B' })
    transition = reduceBillingState(
      { ...transition.state, purchaseUi: { kind: 'opening_checkout', attemptId: null } },
      { type: 'CHECKOUT_READY_NEW', attemptId: 'pur_A' }
    )
    expect(transition.state).toMatchObject({
      purchaseUi: { kind: 'checkout_open', attemptId: 'pur_A' },
      activeAttemptId: 'pur_A',
      serverPurchase: 'checkout_ready',
      watcher: 'active'
    })

    transition = reduceBillingState(transition.state, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: 'payment_processing', watcher: 'active',
      supportReference: null, localSupportReference: null
    })!)
    expect(transition.state).toMatchObject({ serverPurchase: 'payment_processing', watcher: 'active' })
    transition = reduceBillingState(transition.state, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: 'payment_processing', watcher: 'delayed',
      supportReference: null, localSupportReference: null
    })!)
    expect(transition.state).toMatchObject({ serverPurchase: 'payment_processing', watcher: 'delayed' })
    transition = reduceBillingState(transition.state, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: 'payment_processing', watcher: 'monitoring_paused',
      supportReference: null, localSupportReference: null
    })!)
    expect(transition.state).toMatchObject({ serverPurchase: 'payment_processing', watcher: 'monitoring_paused' })

    const beforeUnknown = transition.state
    const unknown = reduceBillingState(beforeUnknown, { type: 'PROVIDER_RAW_SUCCESS', raw: 'secret' })
    expect(unknown.state).toBe(beforeUnknown)
    expect(unknown.effects).toEqual([{ type: 'DEVELOPER_UNKNOWN_EVENT', eventType: 'PROVIDER_RAW_SUCCESS' }])
  })

  it('invalid snapshotを0残高にせず、Personal N/Aも0円にしない', () => {
    expect(parseMoneySnapshot({ kind: 'commercial_balance' })).toBeNull()
    expect(parseMoneySnapshot({
      ...commercialSnapshot,
      balanceJpy: Number.NaN
    })).toBeNull()
    expect(parseMoneySnapshot({
      ...commercialSnapshot,
      estimatedSecondsByMode: { listen: -1, consecutive: 0, simul: 0 }
    })).toBeNull()
    expect(parseMoneySnapshot({
      ...commercialSnapshot,
      estimatedSecondsByMode: { listen: 1, consecutive: 1, simul: 1, experimental: 1 }
    })).toBeNull()

    const invalid = reduceBillingState(
      { ...initialBillingState(), surface: 'open_summary', purchaseUi: { kind: 'loading_snapshot' } },
      { type: 'SNAPSHOT_INVALID' }
    )
    expect(invalid.state.purchaseUi).toEqual({ kind: 'snapshot_unavailable' })

    const personal = parseMoneySnapshot({
      kind: 'personal_direct_billing',
      balance: 'not_applicable',
      providerBillingLabel: '設定したproviderから直接請求'
    })
    expect(personal).not.toBeNull()
    const formatted = formatMoneySnapshot(personal!, 'ja-JP')
    expect(formatted).toEqual({ visual: '対象外', accessible: '残高は対象外です', applicable: false })
    expect(JSON.stringify(formatted)).not.toMatch(/[¥￥$£€]|0円/u)
  })

  it('90/20/10/5/nullをmode別に保持し、Listenの値を他modeへ流用しない', () => {
    const snapshots: MoneySnapshot[] = [90, 20, 10, 5, null].map((level) => ({
      ...commercialSnapshot,
      warnLevelByMode: { listen: level as 90 | 20 | 10 | 5 | null, consecutive: null, simul: 5 }
    }))
    expect(snapshots.map((snapshot) => warningForMode(snapshot, 'listen'))).toEqual([90, 20, 10, 5, null])
    expect(snapshots.map((snapshot) => warningForMode(snapshot, 'consecutive'))).toEqual([null, null, null, null, null])
    expect(warningForMode(snapshots[0]!, 'simul')).toBe(5)
  })

  it('creditedとrelay ready、server needs_reviewとlocal monitoring_pausedを別状態に保つ', () => {
    const active = {
      ...initialBillingState(),
      activeAttemptId: 'pur_A',
      purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' } as const,
      watcher: 'active' as const
    }
    const credited = reduceBillingState(active, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: 'credited', watcher: 'idle',
      supportReference: null, localSupportReference: null
    })!)
    expect(credited.state).toMatchObject({ serverPurchase: 'credited', watcher: 'idle', relay: 'idle' })

    const needsReview = reduceBillingState(active, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: 'needs_review', watcher: 'idle',
      supportReference: 'psr_safe_1', localSupportReference: null
    })!)
    expect(needsReview.state).toMatchObject({
      serverPurchase: 'needs_review', watcher: 'idle',
      purchaseUi: { kind: 'failed', localSupportReference: 'psr_safe_1' }
    })
    const paused = reduceBillingState(active, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_A', state: null, watcher: 'monitoring_paused',
      supportReference: null, localSupportReference: null
    })!)
    expect(paused.state).toMatchObject({ serverPurchase: null, watcher: 'monitoring_paused' })
  })

  it('surface closeとwire同期はsurfaceと同じattemptを保持する', () => {
    const state = {
      ...initialBillingState(),
      surface: 'open_recovery' as const,
      activeAttemptId: 'pur_same',
      purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_same' } as const,
      serverPurchase: 'payment_processing' as const,
      watcher: 'delayed' as const
    }
    const closed = reduceBillingState(state, { type: 'SURFACE_CLOSED' })
    expect(closed.state).toEqual({ ...state, surface: 'closed' })
    expect(closed.effects).toEqual([])

    const rechecked = reduceBillingState(closed.state, purchaseStatusEventFromWire({
      purchaseAttemptId: 'pur_same', state: 'payment_processing', watcher: 'active',
      supportReference: null, localSupportReference: null
    })!)
    expect(rechecked.state).toMatchObject({
      surface: 'closed', serverPurchase: 'payment_processing', activeAttemptId: 'pur_same', watcher: 'active'
    })
    expect(rechecked.effects).toEqual([])
  })

  it('terminal/status/not-found/personal eventsも決定表どおりで、server stateを捏造しない', () => {
    const active = {
      ...initialBillingState(),
      activeAttemptId: 'pur_A',
      purchaseUi: { kind: 'awaiting_payment', attemptId: 'pur_A' } as const,
      watcher: 'active' as const
    }
    const event = (state: 'checkout_ready' | 'expired' | null, watcher: 'active' | 'idle' | 'transport_error') =>
      purchaseStatusEventFromWire({
        purchaseAttemptId: state === null ? null : 'pur_A', state, watcher,
        supportReference: null, localSupportReference: watcher === 'transport_error' ? 'loc_safe' : null
      })!
    expect(reduceBillingState(active, event('checkout_ready', 'active')).state.serverPurchase).toBe('checkout_ready')
    expect(reduceBillingState(active, event('expired', 'idle')).state).toMatchObject({ serverPurchase: 'expired', watcher: 'idle' })
    expect(reduceBillingState(active, event(null, 'transport_error')).state)
      .toMatchObject({ serverPurchase: null, watcher: 'transport_error' })

    const confirming = {
      ...initialBillingState(),
      purchaseUi: { kind: 'confirming', snapshotId: 'personal-fixture' } as const
    }
    const unsupported = reduceBillingState(confirming, { type: 'PERSONAL_UNSUPPORTED' })
    expect(unsupported.state.purchaseUi).toEqual({ kind: 'unsupported_in_personal' })
    expect(unsupported.effects).toEqual([])
  })
})

describe('S38-4/T103 Phase A fixed copy', () => {
  it('OpenAPI server code全件を固定copyへ写像し、未知raw detailを表示しない', () => {
    for (const code of SERVER_ERROR_CODES) {
      const copy = billingErrorCopy(code)
      expect(copy.title.length).toBeGreaterThan(0)
      expect(copy.action.length).toBeGreaterThan(0)
      expect(JSON.stringify(copy)).not.toContain(code)
    }
    const raw = 'stripe_card_declined account@example.test sk-secret'
    expect(JSON.stringify(billingErrorCopy(raw))).not.toContain(raw)
    expect(billingErrorCopy(raw)).toEqual({
      title: '操作を完了できません',
      action: '時間をおいてから状態を再確認してください。',
      retryable: true
    })
  })
})

describe('S38-4/T103 Phase A shared Intl formatter', () => {
  it.each(['ja-JP', 'en-US', 'ar-EG'] as const)('%sで通貨とRFC3339 instantをIntlから生成する', (locale) => {
    const money = formatMoneySnapshot(commercialSnapshot, locale)
    const expectedVisual = new Intl.NumberFormat(locale, {
      style: 'currency', currency: 'JPY', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 0
    }).format(1_234)
    const expectedAccessible = new Intl.NumberFormat(locale, {
      style: 'currency', currency: 'JPY', currencyDisplay: 'name', maximumFractionDigits: 0
    }).format(1_234)
    expect(money).toEqual({ visual: expectedVisual, accessible: expectedAccessible, applicable: true })
    expect(money.visual).not.toBe(`¥${commercialSnapshot.balanceJpy}`)

    const instant = formatInstant('2026-08-20T12:34:56Z', locale, 'Asia/Tokyo')
    expect(instant).not.toBeNull()
    expect(instant!.visual).toBe(new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium', timeStyle: 'medium', timeZone: 'Asia/Tokyo'
    }).format(new Date('2026-08-20T12:34:56Z')))
    expect(instant!.detailed).toContain(new Intl.DateTimeFormat(locale, {
      timeZone: 'Asia/Tokyo', timeZoneName: 'short'
    }).formatToParts(new Date()).find((part) => part.type === 'timeZoneName')?.value ?? 'GMT')
    expect(`${instant!.visual} ${instant!.detailed}`).not.toContain('2026-08-20T12:34:56Z')
  })

  it('invalid instantをepochやraw文字列へ丸めない', () => {
    expect(formatInstant('not-an-instant', 'ja-JP', 'Asia/Tokyo')).toBeNull()
    expect(formatInstant('2026-08-20', 'ja-JP', 'Asia/Tokyo')).toBeNull()
  })
})

describe('T103 QuotaBadge mode/freshness truthfulness', () => {
  it('実行中のSpeak phaseだけから実効課金modeを導く', () => {
    expect(billingModeForSpeakPhase('idle')).toBe('listen')
    expect(billingModeForSpeakPhase('recording')).toBe('consecutive')
    expect(billingModeForSpeakPhase('translating')).toBe('consecutive')
    expect(billingModeForSpeakPhase('speaking')).toBe('consecutive')
    expect(billingModeForSpeakPhase('live')).toBe('simul')
  })

  it('Personal/loading/healthy/warning/stale/exhaustedをmode別に表す', () => {
    expect(quotaBadgePresentation('personal', null, 'listen', false)).toMatchObject({ label: '料金と利用状況', tone: 'neutral' })
    expect(quotaBadgePresentation('commercial', null, 'listen', false)).toMatchObject({ label: '利用状況を確認中', tone: 'neutral' })
    expect(quotaBadgePresentation('commercial', commercialSnapshot, 'listen', false)).toMatchObject({ label: '残り約90分', tone: 'healthy' })
    expect(quotaBadgePresentation('commercial', commercialSnapshot, 'simul', false)).toMatchObject({ label: 'チャージ 残り約5分', tone: 'warning' })
    expect(quotaBadgePresentation('commercial', {
      ...commercialSnapshot, freshness: { kind: 'stale', computedAt: '2026-08-20T12:34:56Z' }
    }, 'consecutive', false).label).toContain('更新待ち')
    expect(quotaBadgePresentation('commercial', commercialSnapshot, 'listen', true)).toMatchObject({ label: 'チャージ', tone: 'danger' })
  })
})

describe('T103 PurchaseActionPresentation closed union compile fixture', () => {
  it('CommercialとPersonalのaction/copyを型で混在不可にする', () => {
    const commercial = createCommercialPurchaseAction(1_000, 'ja-JP')
    const personal = createPersonalPurchaseAction()
    expect(commercial.kind).toBe('commercial_checkout')
    expect(commercial.visibleLabel).toContain('Stripeを開く')
    expect(personal).toEqual({
      kind: 'personal_billing_explanation',
      visibleLabel: 'Personal版の請求方法を確認',
      accessibleDescription: '自動通訳くん内のチャージは実行されません'
    })

    const accepted = [commercial, personal] satisfies readonly PurchaseActionPresentation[]
    expect(accepted).toHaveLength(2)

    // @ts-expect-error Personal variant cannot carry a Commercial label.
    const invalidPersonal: PurchaseActionPresentation = {
      kind: 'personal_billing_explanation',
      visibleLabel: '¥1,000チャージ — Stripeを開く',
      accessibleDescription: '自動通訳くん内のチャージは実行されません'
    }
    // @ts-expect-error Commercial variant cannot carry the Personal action label.
    const invalidCommercial: PurchaseActionPresentation = {
      kind: 'commercial_checkout',
      visualAmount: '￥1,000',
      accessibleAmount: '1,000円',
      visibleLabel: 'Personal版の請求方法を確認',
      accessibleDescription: 'Stripeの外部ブラウザを開きます。会議はこのまま続きます'
    }
    expect([invalidPersonal, invalidCommercial]).toHaveLength(2)
  })

  it('BillingEventは既知eventだけをcompile-timeで受ける', () => {
    const event = { type: 'SURFACE_CLOSED' } satisfies BillingEvent
    expect(event.type).toBe('SURFACE_CLOSED')
    // @ts-expect-error raw provider success is deliberately not a public BillingEvent.
    const invalidEvent: BillingEvent = { type: 'PROVIDER_RAW_SUCCESS' }
    expect(invalidEvent).toBeTruthy()
  })
})

describe('S38-10 held_sen: 使用済み(確定)と保留中(未確定)を分けて投影する', () => {
  it('held_senが有るときだけ保留中を出し、上界(切り上げ円)と一文の説明を両言語で持つ', () => {
    const held: MoneySnapshot = { ...commercialSnapshot, heldSen: 1_250 }
    const ja = balancePresentation(held, 'ja-JP', 'ja')
    expect(ja.available).toEqual({ visual: '￥1,234', accessible: '1,234円', applicable: true })
    expect(ja.availableLabel).toBe('利用できる残高')
    expect(ja.pending).not.toBeNull()
    expect(ja.pending!.visual).toBe('最大￥13')
    expect(ja.pending!.accessible).toContain('13円')
    expect(ja.pending!.label).toBe('保留中')
    expect(ja.pending!.note).toMatch(/会議終了時/u)
    expect(ja.pending!.note).toMatch(/実際の利用を超えて請求されることはありません/u)

    const en = balancePresentation(held, 'en-US', 'en')
    expect(en.availableLabel).toBe('Available balance')
    expect(en.pending!.label).toBe('Pending')
    expect(en.pending!.visual).toBe('up to ¥13')
    expect(en.pending!.note).toMatch(/meeting ends/u)
    expect(en.pending!.note).toMatch(/never charged more than/u)
    // 1銭でも切り捨てで0円にせず、上界として切り上げる(保留額を過小表示しない)
    expect(balancePresentation({ ...commercialSnapshot, heldSen: 1 }, 'ja-JP', 'ja').pending!.visual).toBe('最大￥1')
  })

  it('held_sen=0 / 旧serverの欠落(=0) / Personalは保留中を出さない', () => {
    expect(balancePresentation(commercialSnapshot, 'ja-JP', 'ja').pending).toBeNull()
    const legacy = parseMoneySnapshot({
      kind: 'commercial_balance',
      balanceJpy: 1_234,
      estimatedSecondsByMode: { listen: 5_400, consecutive: 1_200, simul: 300 },
      warnLevelByMode: { listen: 90, consecutive: 20, simul: 5 },
      freshness: { kind: 'fresh', computedAt: '2026-08-20T12:34:56Z' }
    })
    expect(legacy).toMatchObject({ kind: 'commercial_balance', heldSen: 0 })
    expect(balancePresentation(legacy!, 'en-US', 'en').pending).toBeNull()
    const personal = parseMoneySnapshot({
      kind: 'personal_direct_billing', balance: 'not_applicable', providerBillingLabel: 'provider'
    })!
    const presentation = balancePresentation(personal, 'ja-JP', 'ja')
    expect(presentation.pending).toBeNull()
    expect(presentation.available.applicable).toBe(false)
  })

  it('不正なheldSenは0へ丸めずsnapshot全体を拒否する(S38-7と同じclass)', () => {
    for (const heldSen of [-1, 1.5, Number.NaN, '100', null, Number.MAX_SAFE_INTEGER + 1]) {
      expect(parseMoneySnapshot({ ...commercialSnapshot, heldSen })).toBeNull()
    }
    expect(parseMoneySnapshot({ ...commercialSnapshot, heldSen: 250 })).toMatchObject({ heldSen: 250 })
  })
})
