import { IPC } from '@shared/ipc'
import type { AppStatus, TranscriptSegment, TranslationUpdate } from '@shared/types'
import { TranscriptState } from './transcriptState'

/** Read-only window connection. Capture lifetime stays with main. */
export function connectTranscript(
  state: TranscriptState,
  bridge: {
    on: (channel: string, listener: (...args: unknown[]) => void) => () => void
    getStatus?: () => Promise<AppStatus>
    getTranscript?: () => Promise<TranscriptSegment[]>
  },
  callbacks: {
    onStatus?: (status: AppStatus) => void
    onSegment?: (segment: TranscriptSegment, isNew: boolean) => void
    onReset?: () => void
    onReadError?: (error: unknown) => void
  } = {}
): () => void {
  let alive = true
  let statusPushSeen = false
  let previous: AppStatus | undefined
  let hydration = state.beginHydration()
  const report = (error: unknown): void => {
    if (!alive) return
    if (callbacks.onReadError) callbacks.onReadError(error)
    else console.warn('Transcript restoration unavailable; live subscription remains active.')
  }
  const receiveStatus = (status: AppStatus): void => {
    const before = previous?.processingState?.scope
    const after = status.processingState?.scope
    if (previous && status.listening && (!previous.listening ||
      (before && after && (before.generation !== after.generation || before.meetingId !== after.meetingId)))) {
      state.reset()
      callbacks.onReset?.()
    }
    previous = status
    callbacks.onStatus?.(status)
  }
  const subscribe = (channel: string, receive: (value: unknown) => void): (() => void) =>
    bridge.on(channel, value => { if (alive) receive(value) })
  const offs = [
    subscribe(IPC.M2R.TRANSCRIPT, value => {
      const segment = value as TranscriptSegment
      const isNew = !state.getSnapshot().some(row => row.id === segment.id)
      state.upsert(segment)
      callbacks.onSegment?.(segment, isNew)
    }),
    subscribe(IPC.M2R.TRANSCRIPT_REMOVE, value => {
      const id = (value as { id?: unknown })?.id
      if (typeof id === 'string') state.remove(id)
    }),
    subscribe(IPC.M2R.TRANSLATION, value => state.translate(value as TranslationUpdate)),
    subscribe(IPC.M2R.STATUS, value => {
      statusPushSeen = true
      receiveStatus(value as AppStatus)
    })
  ]
  const restore = async (): Promise<void> => {
    try {
      const status = await bridge.getStatus?.()
      if (!alive) return
      if (status && !statusPushSeen) receiveStatus(status)
    } catch (error) { report(error) }
    try {
      if (!alive || !bridge.getTranscript) return
      // ponytail: one fresh read after reset/overflow; continuous churn keeps
      // live events usable. Revision-based gap recovery is outside this IPC.
      for (let attempt = 0; attempt < 2 && alive; attempt++) {
        const snapshot = await bridge.getTranscript()
        if (!alive) return
        if (hydration.commit(snapshot)) return
        if (attempt === 0) hydration = state.beginHydration()
        else report(new Error('Transcript changed during restoration'))
      }
    } catch (error) { report(error) }
    finally { hydration.cancel() }
  }
  void restore()
  return () => {
    alive = false
    hydration.cancel()
    for (const off of offs) off()
  }
}
