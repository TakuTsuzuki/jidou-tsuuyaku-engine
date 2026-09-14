import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../src/renderer/src/App'
import { localProcessing } from '../src/shared/processingState'
import { IPC } from '../src/shared/ipc'
import { DEFAULT_SETTINGS } from '../src/shared/types'
import type { AppStatus, TranscriptSegment } from '../src/shared/types'

vi.mock('../src/renderer/src/language/LanguagePreferencesProvider', () => ({
  useLanguagePreferences: () => ({
    snapshot: {
      hydration: 'ready', preferences: { schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'en', selfLanguageSource: 'user', v1MtimeAtMigration: null },
      selectableLanguages: ['ja', 'en'], pending: false, issue: 'none'
    }, command: vi.fn()
  })
}))
const row = (text: string): TranscriptSegment => ({ id: 'a', text, speaker: 'S1', lang: 'en', startMs: 0, isFinal: true })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(yes => { resolve = yes })
  return { promise, resolve }
}
function install(read: Promise<TranscriptSegment[]>) {
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>()
  const { openaiApiKey: _secret, ...settings } = DEFAULT_SETTINGS
  const api = {
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      const set = listeners.get(channel) ?? new Set()
      set.add(listener); listeners.set(channel, set)
      return () => { set.delete(listener) }
    }),
    getStatus: vi.fn().mockResolvedValue({ listening: true, recordingEnabled: false, sttEngine: 'test', sttReady: true, translatorReady: true, processingState: localProcessing({ kind: 'checking' }) } as AppStatus),
    getTranscript: vi.fn(() => read),
    getSpeakState: vi.fn().mockResolvedValue({ phase: 'idle' }),
    getLiveMinutes: vi.fn().mockResolvedValue(null),
    getSettings: vi.fn().mockResolvedValue({ ...settings, hasOpenaiKey: false }),
    historyList: vi.fn().mockResolvedValue({ entries: [], folders: [] }),
    languagePreferencesSnapshot: vi.fn().mockResolvedValue({ ok: false, reason: 'deadline_exceeded' }),
    listenStart: vi.fn(), listenStop: vi.fn(),
    captionClose: vi.fn(), captionOpenMain: vi.fn()
  }
  window.cockpit = api as never
  return { api, push: async (channel: string, value: unknown) => {
    await act(async () => { listeners.get(channel)?.forEach(fn => fn(value)) })
  } }
}
describe('frozen round 3: App restoration', () => {
  beforeEach(() => { window.cockpit = undefined })
  it('restores already spoken text on mount without a capture command', async () => {
    const { api } = install(Promise.resolve([row('restored history')]))
    const view = render(<App />)
    expect(await screen.findByText('restored history')).toBeVisible()
    view.unmount()
    expect(api.listenStart).not.toHaveBeenCalled()
    expect(api.listenStop).not.toHaveBeenCalled()
  })
  it('keeps a live correction when the older snapshot arrives afterwards', async () => {
    const pending = deferred<TranscriptSegment[]>()
    const { api, push } = install(pending.promise)
    render(<App />)
    await waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    await push(IPC.M2R.TRANSCRIPT, row('new correction'))
    await act(async () => pending.resolve([row('stale original')]))
    expect(await screen.findByText('new correction')).toBeVisible()
    expect(screen.queryByText('stale original')).toBeNull()
  })
  it('does not resurrect a removed row and keeps translation received before hydration', async () => {
    const pending = deferred<TranscriptSegment[]>()
    const { api, push } = install(pending.promise)
    render(<App />)
    await waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    await push(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'a' })
    await push(IPC.M2R.TRANSLATION, { segmentId: 'b', lang: 'ja', text: '先に届いた翻訳', done: true })
    await act(async () => pending.resolve([row('removed original'), { ...row('retained original'), id: 'b' }]))
    expect(await screen.findByText('先に届いた翻訳')).toBeVisible()
    expect(screen.queryByText('removed original')).toBeNull()
  })
})
