import { describe, expect, it, vi } from 'vitest'
import { connectTranscript } from '../src/renderer/src/transcriptConnection'
import { TranscriptState } from '../src/renderer/src/transcriptState'
import { IPC } from '../src/shared/ipc'
import type { AppStatus, TranscriptSegment } from '../src/shared/types'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const row = (text = 'old'): TranscriptSegment => ({ id: 'a', text, speaker: 'S1', lang: 'en', startMs: 0, isFinal: true })
const status = (listening: boolean, noteStamp: string | null = listening ? 'note-1' : null): AppStatus => ({
  listening, recordingEnabled: false, sttEngine: 'test', sttReady: true, translatorReady: true,
  note: noteStamp ? { stamp: noteStamp, meetingId: `${noteStamp}-id`, startedAtMs: 0, runs: 1 } : null
} as AppStatus)
function bridge() {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  return {
    listeners,
    on: vi.fn((channel: string, listener: (...args: unknown[]) => void) => {
      listeners.set(channel, listener)
      return () => { listeners.delete(channel) }
    }),
    getStatus: vi.fn().mockResolvedValue(status(true)),
    getTranscript: vi.fn().mockResolvedValue([row()])
  }
}

describe('frozen round 2: shared transcript connection', () => {
  it('subscribes before reading and restores history without starting or stopping capture', async () => {
    const api = bridge()
    api.getTranscript.mockImplementation(async () => {
      expect(api.listeners.has(IPC.M2R.TRANSCRIPT_REMOVE)).toBe(true)
      expect(api.listeners.has(IPC.M2R.TRANSLATION)).toBe(true)
      return [row()]
    })
    const state = new TranscriptState()
    const close = connectTranscript(state, api)
    await vi.waitFor(() => expect(state.getSnapshot()).toEqual([row()]))
    close()
    expect(api.listeners.size).toBe(0)
  })
  it('does not restore a deleted row or overwrite translation during a deferred read', async () => {
    const api = bridge()
    const read = deferred<TranscriptSegment[]>()
    api.getTranscript.mockReturnValue(read.promise)
    const state = new TranscriptState()
    const close = connectTranscript(state, api)
    await vi.waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    api.listeners.get(IPC.M2R.TRANSCRIPT_REMOVE)?.({ id: 'a' })
    api.listeners.get(IPC.M2R.TRANSLATION)?.({ segmentId: 'b', lang: 'ja', text: '新訳', done: true })
    read.resolve([row(), { ...row(), id: 'b' }])
    await vi.waitFor(() => expect(state.getSnapshot().map(s => s.id)).toEqual(['b']))
    expect(state.getSnapshot()[0].translations?.ja).toBe('新訳')
    close()
  })
  it('ignores late reads and queued callbacks after disposal', async () => {
    const api = bridge()
    const read = deferred<TranscriptSegment[]>()
    api.getTranscript.mockReturnValue(read.promise)
    const state = new TranscriptState()
    const close = connectTranscript(state, api)
    await vi.waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    const queued = api.listeners.get(IPC.M2R.TRANSCRIPT)!
    close()
    queued(row('queued after close'))
    read.resolve([row()])
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(state.getSnapshot()).toEqual([])
  })
  it('S72-5: discards old note hydration after a new note and obtains the new note', async () => {
    const api = bridge()
    const read = deferred<TranscriptSegment[]>()
    api.getTranscript.mockReturnValueOnce(read.promise).mockResolvedValue([{ ...row('new meeting'), id: 'new' }])
    const state = new TranscriptState()
    const close = connectTranscript(state, api)
    await vi.waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    api.listeners.get(IPC.M2R.STATUS)?.(status(false, 'note-1'))
    api.listeners.get(IPC.M2R.STATUS)?.(status(true, 'note-2'))
    read.resolve([row()])
    await vi.waitFor(() => expect(state.getSnapshot().map(s => s.text)).toEqual(['new meeting']))
    expect(api.getTranscript).toHaveBeenCalledTimes(2)
    close()
  })
  it('S72-5: keeps the transcript across stop/resume of the same note and across Boost scope changes', async () => {
    const api = bridge()
    const state = new TranscriptState()
    const onReset = vi.fn()
    const close = connectTranscript(state, api, { onReset })
    await vi.waitFor(() => expect(state.getSnapshot()).toEqual([row()]))
    api.listeners.get(IPC.M2R.STATUS)?.(status(false, 'note-1'))
    api.listeners.get(IPC.M2R.STATUS)?.({ ...status(true, 'note-1'), processingState: { scope: { generation: 7, meetingId: 'note-1-id' } } } as unknown as AppStatus)
    api.listeners.get(IPC.M2R.STATUS)?.({ ...status(true, 'note-1'), note: { stamp: 'note-1', meetingId: 'note-1-id', startedAtMs: 0, runs: 2 } })
    expect(onReset).not.toHaveBeenCalled()
    expect(state.getSnapshot()).toEqual([row()])
    // 新しいノート(停止中)= note が null になる → 空にする
    api.listeners.get(IPC.M2R.STATUS)?.(status(false, null))
    expect(onReset).toHaveBeenCalledOnce()
    expect(state.getSnapshot()).toEqual([])
    close()
  })
  it('does not roll pushed status back with a late initial pull', async () => {
    const api = bridge()
    const initial = deferred<AppStatus>()
    api.getStatus.mockReturnValue(initial.promise)
    const onStatus = vi.fn()
    const close = connectTranscript(new TranscriptState(), api, { onStatus })
    api.listeners.get(IPC.M2R.STATUS)?.(status(true))
    initial.resolve(status(false))
    await vi.waitFor(() => expect(api.getTranscript).toHaveBeenCalledOnce())
    expect(onStatus.mock.calls.map(([s]) => s.listening)).toEqual([true])
    close()
  })
  it('reports read failure while keeping live events usable and releases the replay buffer', async () => {
    const api = bridge()
    const onReadError = vi.fn()
    api.getTranscript.mockRejectedValue(new Error('synthetic read failure'))
    const state = new TranscriptState()
    const close = connectTranscript(state, api, { onReadError })
    await vi.waitFor(() => expect(onReadError).toHaveBeenCalledOnce())
    api.listeners.get(IPC.M2R.TRANSCRIPT)?.(row('live after failure'))
    expect(state.getSnapshot()[0].text).toBe('live after failure')
    expect(api.getTranscript).toHaveBeenCalledOnce()
    close()
  })
})
