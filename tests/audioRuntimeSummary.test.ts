import { describe, expect, it } from 'vitest'
import { audioRuntimeSummary } from '../src/shared/audioRuntimeSummary'
import type { AppStatus } from '../src/shared/types'
import {
  activateBoost,
  beginBoostAdmission,
  degradeBoost,
  effectiveProcessingMode,
  localProcessing,
  meetingScope,
  readyBoost,
  startBoost,
  type MeetingProcessingState
} from '../src/shared/processingState'

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const boostEntry = {
  kind: 'ready' as const,
  proofRevision: 'entry-1',
  checkedAt: '2026-09-04T00:00:00.000Z'
}

const boostReadyState = (): MeetingProcessingState => readyBoost(
  beginBoostAdmission(localProcessing(boostEntry), 'checking', 'intent-1'),
  proof
)
const boostActiveState = (): MeetingProcessingState => activateBoost(
  startBoost(boostReadyState(), proof, meetingScope(1, 'meeting-1'))
)

const base = (processingState: MeetingProcessingState = boostActiveState()): AppStatus => ({
  listening: false,
  sttEngine: '-',
  sttReady: false,
  translatorReady: true,
  processingState,
  llmLocal: effectiveProcessingMode(processingState) === 'local'
})

describe('音声セットアップのruntime表示', () => {
  it('クラウド待機中はOpenAI Realtimeを主経路、Whisperを縮退経路として表示する', () => {
    const summary = audioRuntimeSummary(base())
    expect(summary.stt.title).toBe('OpenAI Realtime transcription')
    expect(summary.stt.state).toBe('standby')
    expect(summary.stt.note).toContain('接続できない場合のみ')
    expect(summary.stt.note).toContain('Whisper')
  })

  it('Boost縮退中はクラウドSTT成功と誤表示せず実効localとして表示する', () => {
    const degraded = degradeBoost(boostActiveState(), 'stt_forced_local')
    expect(effectiveProcessingMode(degraded)).toBe('local')
    const summary = audioRuntimeSummary({
      ...base(degraded),
      listening: true,
      sttReady: true,
      sttEngine: 'local whisper.cpp (large-v3-turbo, Metal)'
    })
    expect(summary.stt.title).toMatch(/whisper/iu)
    expect(summary.stt.state).toBe('degraded')
    expect(summary.stt.note).toContain('ブースト')
    expect(summary.stt.note).toContain('ローカルで継続中')
    expect(summary.translation.note).toContain('クラウド文字起こし')
  })

  it('クラウド稼働中の実OpenAI STTをそのまま表示する', () => {
    const summary = audioRuntimeSummary({
      ...base(),
      listening: true,
      sttReady: true,
      sttEngine: 'OpenAI Realtime transcription (gpt-4o-mini-transcribe)'
    })
    expect(summary.stt.state).toBe('ready')
    expect(summary.stt.title).toContain('OpenAI Realtime')
  })

  it('ローカルモードはWhisperを主経路として表示する', () => {
    const summary = audioRuntimeSummary(base(localProcessing(boostEntry)))
    expect(summary.stt.title).toContain('Whisper')
    expect(summary.stt.state).toBe('standby')
    expect(summary.translation.title).toContain('macOS')
  })

  it('英語UIでは状態説明を英語だけで提示する', () => {
    const degraded = degradeBoost(boostActiveState(), 'stt_forced_local')
    const summary = audioRuntimeSummary({
      ...base(degraded),
      listening: true,
      sttReady: true,
      sttEngine: 'local whisper.cpp (large-v3-turbo, Metal)'
    }, 'en')
    expect(summary.stt.title).toMatch(/whisper/iu)
    expect(summary.stt.note).toContain('Boost paused')
    expect(summary.translation.title).toBe('Built-in macOS AI (Boost paused)')
    expect(summary.translation.note).toContain('Cloud transcription is disabled')
    expect(`${summary.stt.note}${summary.translation.note}`).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/u)
  })
})
