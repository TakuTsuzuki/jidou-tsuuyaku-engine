import { describe, expect, it } from 'vitest'
import { audioRuntimeSummary } from '../src/shared/audioRuntimeSummary'
import type { AppStatus } from '../src/shared/types'
import {
  effectiveProcessingMode,
  localProcessing,
  meetingScope,
  type MeetingProcessingState
} from '../src/shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  degradeBoost,
  readyBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'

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
  it.each([localProcessing(boostEntry), boostActiveState(), degradeBoost(boostActiveState(), 'provider_unavailable')])('処理モードを変えてもApple音声認識を表示する', processingState => {
    for (const language of ['ja', 'en'] as const) {
      const summary = audioRuntimeSummary({ ...base(processingState), listening: true, sttReady: true, sttEngine: 'Apple SpeechAnalyzer' }, language)
      expect(summary.stt.title).toBe('Apple SpeechAnalyzer')
      expect(summary.stt.state).toBe('ready')
      expect(JSON.stringify(summary)).not.toMatch(/whisper/iu)
    }
  })
  it('待機・未準備を成功と表示しない', () => {
    expect(audioRuntimeSummary(base()).stt.state).toBe('standby')
    expect(audioRuntimeSummary({ ...base(), listening: true }).stt.state).toBe('unavailable')
  })
})
