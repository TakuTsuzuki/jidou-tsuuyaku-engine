import { act, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CaptionRail } from '../src/renderer/src/components/CaptionRail'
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
const row = (text: string): TranscriptSegment => ({ id: 'a', text, speaker: 'S1', lang: 'zh', startMs: 0, isFinal: true })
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
    // D-3: 字幕の自分の言語は main・発言ログと同じ規則(listenLanguagePair)。読込前の既定には頼らない
    languagePreferencesSnapshot: vi.fn().mockResolvedValue({ ok: true, snapshot: {
      hydration: 'ready', preferences: { schemaVersion: 2, revision: 1, selfLanguage: 'ja', otherLanguage: 'zh-Hans', selfLanguageSource: 'user', v1MtimeAtMigration: null },
      selectableLanguages: ['ja', 'zh-Hans'], pending: false, issue: 'none'
    } }),
    listenStart: vi.fn(), listenStop: vi.fn(),
    captionClose: vi.fn(), captionOpenMain: vi.fn()
  }
  window.captionRail = api as never
  return { api, push: async (channel: string, value: unknown) => {
    await act(async () => { listeners.get(channel)?.forEach(fn => fn(value)) })
  } }
}
describe('frozen round 4: CaptionRail restoration', () => {
  beforeEach(() => { window.captionRail = undefined })
  it('restores already spoken text on mount without a capture command', async () => {
    const { api } = install(Promise.resolve([row('恢复的记录')]))
    const view = render(<CaptionRail />)
    expect(await screen.findByText('恢复的记录')).toBeVisible()
    view.unmount()
    expect(api.listenStart).not.toHaveBeenCalled()
    expect(api.listenStop).not.toHaveBeenCalled()
  })
  it('keeps a live correction when the older snapshot arrives afterwards', async () => {
    const pending = deferred<TranscriptSegment[]>()
    const { api, push } = install(pending.promise)
    render(<CaptionRail />)
    await waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    await push(IPC.M2R.TRANSCRIPT, row('修正后的原文'))
    await act(async () => pending.resolve([row('旧的原文')]))
    expect(await screen.findByText('修正后的原文')).toBeVisible()
    expect(screen.queryByText('旧的原文')).toBeNull()
  })
  it('does not resurrect a removed row and keeps translation received before hydration', async () => {
    const pending = deferred<TranscriptSegment[]>()
    const { api, push } = install(pending.promise)
    render(<CaptionRail />)
    await waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    await push(IPC.M2R.TRANSCRIPT_REMOVE, { id: 'a' })
    await push(IPC.M2R.TRANSLATION, { segmentId: 'b', lang: 'ja', text: '先に届いた翻訳', done: true })
    await act(async () => pending.resolve([row('已删除的原文'), { ...row('保留的原文'), id: 'b' }]))
    expect(await screen.findByText('先に届いた翻訳')).toBeVisible()
    expect(screen.queryByText('已删除的原文')).toBeNull()
  })
})
