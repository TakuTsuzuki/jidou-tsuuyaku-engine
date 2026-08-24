import { describe, expect, it } from 'vitest'
import { audioRuntimeSummary } from '../src/shared/audioRuntimeSummary'
import type { AppStatus } from '../src/shared/types'

const base: AppStatus = {
  listening: false,
  sttEngine: '-',
  sttReady: false,
  translatorReady: true,
  processingMode: 'cloud',
  cloudActive: true,
  llmLocal: false
}

describe('音声セットアップのruntime表示', () => {
  it('クラウド待機中はOpenAI Realtimeを主経路、Whisperを縮退経路として表示する', () => {
    const summary = audioRuntimeSummary(base)
    expect(summary.stt.title).toBe('OpenAI Realtime transcription')
    expect(summary.stt.state).toBe('standby')
    expect(summary.stt.note).toContain('接続できない場合のみ')
    expect(summary.stt.note).toContain('Whisper')
  })

  it('クラウド表示中に実STTがWhisperなら、クラウドSTT成功と誤表示せず縮退を明示する', () => {
    const summary = audioRuntimeSummary({
      ...base,
      listening: true,
      sttReady: true,
      sttEngine: 'local whisper.cpp (large-v3-turbo, Metal)'
    })
    expect(summary.stt.title).toContain('Whisper')
    expect(summary.stt.state).toBe('degraded')
    expect(summary.stt.note).toContain('縮退')
  })

  it('クラウド稼働中の実OpenAI STTをそのまま表示する', () => {
    const summary = audioRuntimeSummary({
      ...base,
      listening: true,
      sttReady: true,
      sttEngine: 'OpenAI Realtime transcription (gpt-4o-mini-transcribe)'
    })
    expect(summary.stt.state).toBe('ready')
    expect(summary.stt.title).toContain('OpenAI Realtime')
  })

  it('ローカルモードはWhisperを主経路として表示する', () => {
    const summary = audioRuntimeSummary({ ...base, processingMode: 'local', cloudActive: false })
    expect(summary.stt.title).toContain('Whisper')
    expect(summary.stt.state).toBe('standby')
    expect(summary.translation.title).toContain('macOS')
  })
})
