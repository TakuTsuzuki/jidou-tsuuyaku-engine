/**
 * S4-7 / AP-128: 発話アシストと本体の発話ドックが共有する「逐次通訳を始められるか」の投影。
 */
import { describe, expect, it } from 'vitest'
import { consecutiveStartView } from '@shared/consecutiveStart'
import { TRANSLATION_GUARD_REASONS, translationGuardText } from '@shared/translationGuard'
import { UI_LANGUAGES } from '@shared/uiLanguage'
import type { SpeakState } from '@shared/types'

const SAME = { available: false, reason: 'same_language_pair', action: 'select_other_language' } as const
const NINJA = { available: false, reason: 'ninjamic_unavailable', action: 'rerun_ninjamic_diagnostics' } as const
const view = (state: SpeakState | null, guard?: Parameters<typeof consecutiveStartView>[0]['guard'], meetingActive = false) =>
  consecutiveStartView({ state, guard, language: 'ja', meetingActive })

describe('S4-7 押す前に分かる拒否(consecutiveGuard)', () => {
  it('待機中は押せなくし、理由と「相手の言語を選ぶ」を常時の注記として出す', () => {
    expect(view({ phase: 'idle' }, SAME)).toEqual({
      blocked: true,
      preparing: false,
      notice: { text: '相手の言語と自分の言語が同じため通訳は不要です(議事録モード)。', action: 'select_other_language', pressed: false }
    })
  })

  it('会議中だけ「録音と文字起こしは継続します」を付ける', () => {
    expect(view({ phase: 'idle' }, SAME, true).notice?.text).toBe(translationGuardText('same_language_pair', 'ja'))
    expect(view({ phase: 'idle' }, SAME, true).notice?.text).toContain('録音と文字起こしは継続します')
  })

  it('収録中・翻訳中・送出中・同時通訳中は押せなくしない(確定・中断の操作を奪わない)', () => {
    for (const state of [
      { phase: 'recording', partial: '' },
      { phase: 'translating', source: '', partial: '' },
      { phase: 'speaking', text: '' },
      { phase: 'live', text: '' }
    ] as const) {
      expect(view(state, SAME)).toEqual({ blocked: false, preparing: false, notice: null })
    }
  })

  it('押し直しで解決しうる理由(retryable)では押せなくしない', () => {
    expect(view({ phase: 'idle' }, { available: false, reason: 'start_failed', action: 'retry', retryable: true }).blocked).toBe(false)
  })

  it('状態の読込前・通る判定・未計算では押せる', () => {
    expect(view(null, SAME).blocked).toBe(false)
    expect(view({ phase: 'idle' }, { available: true }).blocked).toBe(false)
    expect(view({ phase: 'idle' }, undefined).blocked).toBe(false)
  })
})

describe('S4-7 押した後の拒否(terminal not_started)', () => {
  it('理由があれば理由を出す(「もう一度お話しください」にしない)', () => {
    const result = view({ phase: 'idle', terminal: { kind: 'not_started', guard: NINJA } })
    expect(result).toEqual({
      blocked: false,
      preparing: false,
      notice: { text: 'NinjaMicの送出診断を確認できないため逐次通訳を開始できません。', action: 'rerun_ninjamic_diagnostics', pressed: true }
    })
    expect(result.notice?.text).not.toContain('お話しください')
  })

  it('理由を特定できない開始失敗は「開始できませんでした。もう一度お試しください」', () => {
    expect(view({ phase: 'idle', terminal: { kind: 'not_started' } }).notice).toEqual({
      text: '逐次通訳を開始できませんでした。もう一度お試しください。', action: 'retry', pressed: true
    })
  })

  it('準備中は前回の拒否を出さない(準備中が前面)', () => {
    expect(view({ phase: 'idle', preparing: true, terminal: { kind: 'not_started', guard: NINJA } })).toEqual({
      blocked: false, preparing: true, notice: null
    })
  })

  it('事前の拒否があれば、押した結果より事前の理由を出す(ボタンは押せない)', () => {
    expect(view({ phase: 'idle', terminal: { kind: 'not_started' } }, SAME).notice).toMatchObject({ pressed: false, action: 'select_other_language' })
  })

  it('収録後の失敗・取消・送出結果はここでは扱わない(画面が従来の文を出す)', () => {
    expect(view({ phase: 'idle', terminal: { kind: 'failed' } }).notice).toBeNull()
    expect(view({ phase: 'idle', terminal: { kind: 'cancelled' } }).notice).toBeNull()
  })
})

describe('S4-7 会議外の理由文', () => {
  it('会議外では、どの理由・どの UI 言語でも「継続します」の一文を付けない。会議中は従来の文と同じ', () => {
    const suffixes = ['録音と文字起こしは継続します', 'Recording and transcription continue']
    for (const reason of TRANSLATION_GUARD_REASONS) {
      if (reason === 'model_missing') continue // 現行の開始ゲートは返さない理由(旧 Whisper)
      for (const language of UI_LANGUAGES) {
        const outside = translationGuardText(reason, language, { meetingActive: false })
        const inside = translationGuardText(reason, language, { meetingActive: true })
        expect(inside).toBe(translationGuardText(reason, language))
        expect(inside.startsWith(outside), `${reason}/${language}`).toBe(true)
        for (const suffix of suffixes) expect(outside, `${reason}/${language}`).not.toContain(suffix)
      }
    }
  })
})
