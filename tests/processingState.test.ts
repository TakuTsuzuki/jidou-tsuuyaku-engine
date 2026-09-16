/**
 * S61 / S32-4(v11): 処理状態の投影(processingPresentation / boostAvailability)。
 * 状態の導出は src/main/boost/derive.ts が唯一の正本で、tests/boost/derive.test.ts が検査する。
 * ここでは合法状態を literal に与えて、表示が root 状態モデル §7 の表どおりかだけを見る。
 */
import { describe, expect, it } from 'vitest'
import {
  IDLE_LOCAL_LANES,
  localProcessing,
  meetingScope,
  processingPresentation,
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
