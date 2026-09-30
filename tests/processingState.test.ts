/**
 * S61 / S32-4(v11): 処理状態の投影(processingPresentation / boostAvailability)。
 * 状態の導出は src/main/boost/derive.ts が唯一の正本で、tests/boost/derive.test.ts が検査する。
 * ここでは合法状態を literal に与えて、表示が root 状態モデル §7 の表どおりかだけを見る。
 */
import { describe, expect, it } from 'vitest'
import { TRANSLATION_GUARD_REASONS, liveLostGuard, startFailureGuard, translationGuardText } from '../src/shared/translationGuard'
import { resolveTranslationFeatureAvailability } from '../src/main/language/translationFeatureAvailability'
import {
  IDLE_LOCAL_LANES,
  localProcessing,
  meetingScope,
  processingPresentation,
  simultaneousMenuState,
  type MeetingProcessingState
} from '../src/shared/processingState'

const scope = meetingScope(7, 'meeting-7')

describe('S61 処理状態の投影(root §7)', () => {
  it('未認証・利用枠不足・確認不能の local は Boost 未選択で、entry 別の action を持つ', () => {
    for (const [entry, action] of [
      [{ kind: 'action_required', action: 'login' }, 'login'],
      [{ kind: 'action_required', action: 'add_time', secondaryAction: 'view_plans' }, 'add_time'],
      [{ kind: 'unavailable', reason: 'verification_failed', retry: 'manual' }, 'retry']
    ] as const) {
      const view = processingPresentation(localProcessing(entry as never, scope, 'active'))
      expect(view.boostPressed).toBe(false)
      expect(view.boostAction).toBe(action)
    }
  })

  it('会議前の boost_ready は準備済みで、利用枠使用中とは言わない', () => {
    const state: MeetingProcessingState = {
      kind: 'boost_ready', scope: meetingScope(7, null), meeting: 'idle', proof: { revision: 'p', checkedAt: 'now' },
      intentId: 'i', lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
    }
    const view = processingPresentation(state)
    expect(view.boostPressed).toBe(true)
    expect(view.status).not.toContain('使用中')
  })

  it('S69-2: 議事録だけの縮退は同時通訳を維持し、端末内継続を偽装しない', () => {
    const state: MeetingProcessingState = {
      kind: 'boost_degraded', scope, meeting: 'active', reason: 'minutes_unavailable',
      lanes: { remoteStt: 'cloud', myStt: 'cloud', translation: 'cloud', minutes: 'unavailable' },
      simultaneous: 'on', recovery: 'automatic_bounded', intentId: 'i'
    }
    const view = processingPresentation(state)
    expect(view.status).toBe('クラウドに問題があります・議事録を現在利用できません')
    expect(view.status).not.toContain('端末内処理で継続中')
    expect(view.simultaneousEnabled).toBe(true)
  })

  it('AP-97: provider 失敗の縮退は「再接続」を提示し、サポート導線は account_blocked だけ', () => {
    const base = {
      kind: 'boost_degraded' as const, scope: { generation: 1, meetingId: 'm' }, meeting: 'active' as const,
      lanes: { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'local' } as const,
      simultaneous: 'off' as const, intentId: 'i'
    }
    const provider = processingPresentation({ ...base, reason: 'provider_unavailable', recovery: 'after_user_action' } as MeetingProcessingState)
    expect(provider.boostReason).toMatchObject({ action: 'retry', actionLabel: '再接続', blocker: { stage: 'degraded', reason: 'provider_unavailable' } })
    const account = processingPresentation({ ...base, reason: 'account_blocked', recovery: 'none' } as MeetingProcessingState)
    expect(account.boostReason).toMatchObject({ action: 'contact_support' })
  })

  it('idle の boost_degraded は処理が無いので「継続中」と言わない', () => {
    const state: MeetingProcessingState = {
      kind: 'boost_degraded', scope: meetingScope(7, null), meeting: 'idle', reason: 'connection_failed',
      lanes: IDLE_LOCAL_LANES, simultaneous: 'off', recovery: 'automatic_bounded', intentId: 'i'
    }
    const view = processingPresentation(state)
    expect(view.status).toContain('準備をやり直しています')
    expect(view.status).not.toContain('継続中')
  })

  it('停止の後始末を確認できない boost_leaving は Local を名乗らず、再試行を操作可能にする', () => {
    const state: MeetingProcessingState = {
      kind: 'boost_leaving', scope, meeting: 'ending', cause: 'meeting_ended', cleanup: 'retry_required',
      pending: ['audio_route', 'cloud_session'], lanes: IDLE_LOCAL_LANES, simultaneous: 'off'
    }
    const view = processingPresentation(state)
    expect(view.boostPressed).toBe(true)
    expect(view.boostBusy).toBe(false)
    expect(view.boostAction).toBe('leave')
  })
})

describe('AP-103: 同時通訳スイッチの有効表示は開始ゲートと同じ正本から導く', () => {
  const active: MeetingProcessingState = {
    kind: 'boost_active', scope: { generation: 3, meetingId: 'm' }, meeting: 'active',
    lanes: { remoteStt: 'cloud', myStt: 'cloud', translation: 'cloud', minutes: 'cloud' },
    simultaneous: 'off', intentId: 'i', allowance: { remainingSeconds: null }
  } as MeetingProcessingState

  it('ゲートが未計算なら Boost 状態だけで決まる(起動直後の一瞬)', () => {
    expect(processingPresentation(active).simultaneousEnabled).toBe(true)
  })

  it('ゲートが available なら押せる', () => {
    const view = processingPresentation(active, 'ja', { available: true })
    expect(view.simultaneousEnabled).toBe(true)
    expect(view.simultaneousReason).toBeNull()
  })

  it.each(TRANSLATION_GUARD_REASONS)('ゲートが %s で拒否する間はスイッチを無効にし、注釈に同じ文言を出す', (reason) => {
    const guard = { available: false as const, reason, action: 'select_other_language' as const }
    for (const language of ['ja', 'en'] as const) {
      const view = processingPresentation(active, language, guard)
      expect(view.simultaneousVisible).toBe(true)
      expect(view.simultaneousEnabled).toBe(false)
      expect(view.simultaneousReason).toBe(translationGuardText(reason, language))
      expect(view.simultaneousReason).not.toBe('')
    }
  })

  it('監査 2026-09-29: 成立後の停止(live 喪失)は開始の失敗と取り違えず、経路/マイク/接続の理由で残す', () => {
    // 実画面(simul-guard): 既定入力は仮想マイクへ切り替わり live が約5秒続いた後、接続が切れて止まったのに、
    // 注釈は「仮想マイクへ切り替えられなかったため、通訳を開始できませんでした」だった
    const cases = [
      ['audio_route_external_drift', 'live_route_lost'],
      ['audio_route_lease_lost', 'live_route_lost'],
      ['live-input-lost', 'live_input_lost'],
      ['live-reconnect-exhausted', 'live_connection_lost']
    ] as const
    for (const [lostReason, expected] of cases) {
      const guard = liveLostGuard(lostReason)
      expect(guard).toEqual({ available: false, reason: expected, action: 'retry', retryable: true })
      for (const language of ['ja', 'en'] as const) {
        const view = processingPresentation(active, language, guard)
        expect(view.simultaneousEnabled).toBe(true) // 押し直しが対処
        expect(view.simultaneousReason).toBe(translationGuardText(expected, language))
      }
      expect(translationGuardText(expected, 'ja')).not.toMatch(/開始できませんでした|切り替えられなかった/)
      expect(translationGuardText(expected, 'en')).not.toMatch(/could not start|Could not switch/)
    }
  })

  it('押下後の失敗(retryable)はスイッチを押せるまま理由だけ残す(リース busy / driver 古い / 経路 / その他)', () => {
    const cases = [
      ['audio_route_lease_busy', 'route_lease_busy'],
      ['audio_route_driver_outdated', 'route_driver_outdated'],
      ['audio_route_deadline_exceeded', 'route_unavailable'],
      [null, 'start_failed']
    ] as const
    for (const [routeReason, expected] of cases) {
      const guard = startFailureGuard(routeReason)
      expect(guard).toEqual({ available: false, reason: expected, action: 'retry', retryable: true })
      for (const language of ['ja', 'en'] as const) {
        const view = processingPresentation(active, language, guard)
        expect(view.simultaneousEnabled).toBe(true) // 押し直しが対処
        expect(view.simultaneousGuardAction).toBe('retry')
        expect(view.simultaneousReason).toBe(translationGuardText(expected, language))
      }
    }
  })

  it('実地 2026-09-20: 自分=ja/相手=ja のとき同時通訳は「押せない + 相手の言語を選ぶ」と分かる', () => {
    const guard = resolveTranslationFeatureAvailability('simultaneous', { selfLanguage: 'ja', otherLanguage: 'ja' }, {
      hasPairCapability: true, path: 'cloud', localPairReadiness: 'installed', hasCredential: true,
      quotaState: { kind: 'available' }, ninjaMic: { device: 'ready', selfTest: 'ok' }, appleSpeechReady: true,
      preferencesReadable: true
    })
    expect(guard).toEqual({ available: false, reason: 'same_language_pair', action: 'select_other_language' })
    const view = processingPresentation(active, 'ja', guard)
    expect(view.simultaneousEnabled).toBe(false)
    expect(view.simultaneousGuardAction).toBe('select_other_language')
    expect(view.simultaneousReason).toContain('相手の言語と自分の言語が同じ')
  })
})

describe('D-4/CORE-7: オーバーフローメニューの同時通訳もヘッダーと同じ selector から導く', () => {
  const active: MeetingProcessingState = {
    kind: 'boost_active', scope: { generation: 3, meetingId: 'm' }, meeting: 'active',
    lanes: { remoteStt: 'local', myStt: 'local', translation: 'local', minutes: 'cloud' },
    simultaneous: 'off', intentId: 'i', allowance: { remainingSeconds: null }
  } as MeetingProcessingState

  it('開始ゲートが拒否する間は、ヘッダーのスイッチと同じくメニューも押せず、Boost 導線へも誘導しない', () => {
    const guard = { available: false as const, reason: 'other_language_missing' as const, action: 'select_other_language' as const }
    expect(processingPresentation(active, 'ja', guard).simultaneousEnabled).toBe(false)
    expect(simultaneousMenuState(active, guard, { listening: true, live: false }))
      .toEqual({ live: false, liveAvailable: false, liveRequiresBoost: false })
  })

  it('Boost 選択中でゲートが通れば開始でき、Boost 未選択なら Boost 導線を出す', () => {
    expect(simultaneousMenuState(active, { available: true }, { listening: true, live: false }))
      .toEqual({ live: false, liveAvailable: true, liveRequiresBoost: false })
    expect(simultaneousMenuState(localProcessing({ kind: 'checking' }), undefined, { listening: true, live: false }))
      .toEqual({ live: false, liveAvailable: false, liveRequiresBoost: true })
  })

  it('会議外は何もできず、live 中は停止だけ', () => {
    expect(simultaneousMenuState(active, { available: true }, { listening: false, live: false }))
      .toEqual({ live: false, liveAvailable: false, liveRequiresBoost: false })
    expect(simultaneousMenuState(active, { available: true }, { listening: true, live: true }))
      .toEqual({ live: true, liveAvailable: true, liveRequiresBoost: false })
  })
})
