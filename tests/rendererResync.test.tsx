import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { App } from '../src/renderer/src/App'
import { IPC } from '../src/shared/ipc'
import type { AppStatus, LiveMinutes, SpeakState, TranscriptSegment } from '../src/shared/types'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import {
  localProcessing,
  meetingScope
} from '../src/shared/processingState'
import {
  activateBoost,
  beginBoostAdmission,
  readyBoost,
  startBoost
} from './helpers/legacyProcessingTransitions'

vi.mock('../src/renderer/src/language/LanguagePreferencesProvider', () => ({
  useLanguagePreferences: () => ({
    snapshot: {
      hydration: 'ready',
      preferences: {
        schemaVersion: 2,
        revision: 1,
        selfLanguage: 'ja',
        otherLanguage: 'en',
        selfLanguageSource: 'user',
        v1MtimeAtMigration: null
      },
      selectableLanguages: ['en', 'ja', 'zh-Hans', 'ko'],
      pending: false,
      issue: 'none'
    },
    command: vi.fn()
  })
}))

const proof = { revision: 'proof-1', checkedAt: '2026-09-04T00:00:00.000Z' }
const boostEntry = {
  kind: 'ready' as const,
  proofRevision: 'entry-1',
  checkedAt: '2026-09-04T00:00:00.000Z'
}
const boostActiveState = () => activateBoost(startBoost(
  readyBoost(beginBoostAdmission(localProcessing(boostEntry), 'checking', 'intent-1'), proof),
  proof,
  meetingScope(1, 'meeting-1')
))

const status = (listening: boolean): AppStatus => ({
  listening,
  recordingEnabled: false,
  sttEngine: 'test-stt',
  sttReady: true,
  translatorReady: true,
  processingState: boostActiveState(),
  pttReady: true
})

const segment: TranscriptSegment = {
  id: 'seg-after-reload',
  speaker: 'S1',
  lang: 'en',
  text: 'keep this caption',
  isFinal: true,
  startMs: 0
}

const liveMinutes: LiveMinutes = {
  currentIssue: '再同期の確認',
  points: [{ speaker: 'S1', text: 'pullで現在値を復元する' }],
  decisions: [],
  openQuestions: []
}

function installCockpit(initialStatus: AppStatus, initialSpeak: SpeakState = { phase: 'idle' }) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const { openaiApiKey: _secret, ...safeSettings } = DEFAULT_SETTINGS
  window.cockpit = {
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const channelListeners = listeners.get(channel) ?? new Set()
      channelListeners.add(listener)
      listeners.set(channel, channelListeners)
      return () => channelListeners.delete(listener)
    }),
    getStatus: vi.fn().mockResolvedValue(initialStatus),
    getSpeakState: vi.fn().mockResolvedValue(initialSpeak),
    getLiveMinutes: vi.fn().mockResolvedValue(liveMinutes),
    getSettings: vi.fn().mockResolvedValue({ ...safeSettings, hasOpenaiKey: false }),
    historyList: vi.fn().mockResolvedValue({ entries: [], folders: [] })
  } as never
  return listeners
}

async function push(
  listeners: Map<string, Set<(...args: unknown[]) => void>>,
  channel: string,
  payload: unknown
): Promise<void> {
  await act(async () => listeners.get(channel)?.forEach((listener) => listener(payload)))
}

describe('T124 / S43-5 renderer state resync', () => {
  beforeEach(() => {
    window.cockpit = undefined
  })

  it('listening=trueのpull後に無関係なSTATUS pushが来ても再読込後の字幕を消さない', async () => {
    const listeners = installCockpit(status(true))
    render(<App />)
    await screen.findByRole('button', { name: '■ 停止' })

    await push(listeners, IPC.M2R.TRANSCRIPT, segment)
    expect(screen.getByText(segment.text)).toBeVisible()

    await push(listeners, IPC.M2R.STATUS, { ...status(true), message: 'unrelated update' })
    await waitFor(() => expect(screen.getByText(segment.text)).toBeVisible())
  })

  it('live中の再読込相当ではpullからSpeakStateとLiveMinutesを復元する', async () => {
    installCockpit(status(true), { phase: 'live', text: 'translated live audio' })
    render(<App />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /その他の操作（同時通訳中）/u })).toBeVisible()
    })
    expect(screen.getByText(/同時通訳中/u)).toBeVisible()
    expect(screen.getByText(liveMinutes.currentIssue)).toBeVisible()
  })

  it('S72-5: 同じノートの再開では字幕を保ち、別ノートへの遷移でリセットする', async () => {
    const note = { stamp: 'meeting-1', meetingId: 'meeting-1-id', startedAtMs: 0, runs: 1 }
    const listeners = installCockpit({ ...status(false), note, message: 'idle pull complete' })
    render(<App />)
    await screen.findByText('idle pull complete')

    await push(listeners, IPC.M2R.TRANSCRIPT, segment)
    expect(screen.getByText(segment.text)).toBeVisible()

    // 再開(同じstamp、runsだけ進む)= 保持
    await push(listeners, IPC.M2R.STATUS, { ...status(true), note: { ...note, runs: 2 } })
    await screen.findByRole('button', { name: '■ 停止' })
    expect(screen.getByText(segment.text)).toBeVisible()

    // 新しいノート(別stamp)= リセット
    await push(listeners, IPC.M2R.STATUS, { ...status(true), note: { ...note, stamp: 'meeting-2', meetingId: 'meeting-2-id' } })
    await waitFor(() => expect(screen.queryByText(segment.text)).toBeNull())
  })
})
