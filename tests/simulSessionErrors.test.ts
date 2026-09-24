import { describe, expect, it, vi } from 'vitest'
import { SimulSession } from '../src/main/pipeline/simul/SimulSession'
import type { SttProvider, SttSessionOptions, SttSession } from '../src/main/pipeline/stt/SttProvider'
import type { StreamingTtsProvider } from '../src/main/pipeline/tts/StreamingTtsProvider'
import type { LiveInterpreterEvent } from '../src/main/pipeline/simul/types'

/**
 * S16-7: SimulSessionのエラー等級。
 * - 単発の実行時エラーは非fatal(上位はセッションを破棄しない)
 * - STT起動失敗(terminal)はセッションが二度と確立しないため即fatal
 */

const cfg = {
  commit: { agreementN: 2, guardTailChars: 6, maxHoldMs: 2_500, minCommitChars: 6 },
  translate: { debounceMs: 0 },
  tts: { minChunkChars: 12, maxChunkWaitMs: 800 }
}

const noopTts: StreamingTtsProvider = {
  name: 'noop',
  openStream: () => ({ append: () => {}, flush: () => {}, cancel: () => {} })
}

// eslint-disable-next-line @typescript-eslint/require-await
const noopTranslate = async function* (): AsyncIterable<string> {}

function makeSession(stt: SttProvider): { events: LiveInterpreterEvent[]; session: SimulSession } {
  const events: LiveInterpreterEvent[] = []
  const session = new SimulSession(
    { stt, translate: noopTranslate, tts: noopTts },
    cfg,
    { sourceLang: 'ja', targetLang: 'en', context: '' },
    { onEvent: (ev) => events.push(ev) }
  )
  return { events, session }
}

describe('S16-7: SimulSessionのエラー等級', () => {
  it('STT起動失敗(terminal)は1回目でも即fatal', async () => {
    const stt: SttProvider = {
      name: 'failing',
      start: async () => {
        throw new Error('whisper-server not found')
      }
    }
    const { events, session } = makeSession(stt)
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0))
    expect(events[0]).toMatchObject({ kind: 'error', fatal: true })
    expect((events[0] as { message: string }).message).toContain('STT失敗')
    session.close()
  })

  it('STTセッション確立後の単発実行時エラーは非fatal(連続3回でfatal)', async () => {
    let emitError!: (err: Error) => void
    const stt: SttProvider = {
      name: 'runtime-error',
      start: async (opts: SttSessionOptions): Promise<SttSession> => {
        emitError = opts.onError
        return { sendAudio: () => {}, close: async () => {} }
      }
    }
    const { events, session } = makeSession(stt)
    await vi.waitFor(() => expect(emitError).toBeDefined())

    emitError(new Error('inference timeout'))
    expect(events).toEqual([expect.objectContaining({ kind: 'error', fatal: false })])

    emitError(new Error('inference timeout'))
    emitError(new Error('inference timeout'))
    expect(events[2]).toMatchObject({ kind: 'error', fatal: true })
    session.close()
  })
})
