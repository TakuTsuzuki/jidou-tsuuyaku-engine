import { describe, expect, it, vi } from 'vitest'
import { ContextStore } from '../src/main/pipeline/context/ContextStore'
import {
  buildSessionUpdate,
  RealtimeTranslateSession
} from '../src/main/pipeline/translate/realtimeSpeech'
import type { TranscriptSegment } from '../src/shared/types'

const wsMock = vi.hoisted(() => {
  class MockWebSocket {
    static readonly OPEN = 1
    readonly sent: string[] = []
    readonly handlers = new Map<string, (...args: unknown[]) => void>()
    readyState = MockWebSocket.OPEN

    constructor() {
      instances.push(this)
    }

    on(event: string, handler: (...args: unknown[]) => void): this {
      this.handlers.set(event, handler)
      return this
    }

    send(message: string): void {
      this.sent.push(message)
    }

    close(): void {
      this.readyState = 3
    }

    emit(event: string, ...args: unknown[]): void {
      this.handlers.get(event)?.(...args)
    }
  }

  const instances: MockWebSocket[] = []
  return { MockWebSocket, instances }
})

vi.mock('ws', () => ({ default: wsMock.MockWebSocket }))

// 上限保証の検証はproductionと同じ推定器で行う(独立再実装だと係数変更時にザル化する)
import { estimateTokens as estimatedTokens } from '../src/main/pipeline/profile/tokens'

function segment(id: string, text: string, isFinal = true): TranscriptSegment {
  return {
    id,
    speaker: 'me',
    lang: 'ja',
    text,
    isFinal,
    startMs: Number(id.replace(/\D/g, '')) || 0
  }
}

describe('R12/R14 buildSessionUpdate: translationsエンドポイントへの更新(S8-6v2)', () => {
  it('instructionsは決して送らない(contextを渡しても)', () => {
    // 実測(2026-08): translationsエンドポイントはinstructionsをunknown_parameterで拒否し、
    // **session.update全体(言語設定含む)が無効化**される。さらに音声送信後の再送更新が
    // in-flight応答を汚し、以後の出力音声が合成無音になる(V3逐次が全コンボ無音の根本原因)
    const context = '# 用語集\nCodex = コーデックス'
    const update = buildSessionUpdate('en', context) as {
      session: Record<string, unknown> & { audio: { output: { language: string } } }
    }

    expect(update.session).not.toHaveProperty('instructions')
    expect(update.session.audio.output.language).toBe('en')
  })
})

describe('R12/R14 RealtimeTranslateSession: 接続時の更新は1回だけ・instructionsなし(S8-6v2)', () => {
  it('contextを渡してもinstructionsなしのsession.updateを1回だけ送る', () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent }, { context: '会議文脈' })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    expect(socket.sent).toHaveLength(1)
    expect(JSON.parse(socket.sent[0]).session).not.toHaveProperty('instructions')

    // updateContextも追加のsession.updateを発生させない(音声送信後の更新は応答を無音化する)
    session.updateContext('新しい文脈')
    expect(socket.sent).toHaveLength(1)

    // サーバエラーはそのまま通知する(握りつぶさない)
    socket.emit('message', JSON.stringify({ type: 'error', error: { message: 'boom' } }))
    expect(onEvent).toHaveBeenCalledWith({ kind: 'error', message: 'boom' })
    session.close()
  })

})

describe('S11-3 setTargetLang: 稼働中セッションの出力言語切替', () => {
  it('open後の言語変更をsession.updateで即時再送する(実地バグ: live中の切替が旧言語のままだった)', () => {
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')
    expect(JSON.parse(socket.sent[0]).session.audio.output.language).toBe('en')

    session.setTargetLang('zh')

    expect(socket.sent).toHaveLength(2)
    expect(JSON.parse(socket.sent[1]).session.audio.output.language).toBe('zh')
    session.close()
  })

  it('同一言語なら再送しない', () => {
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    session.setTargetLang('en')

    expect(socket.sent).toHaveLength(1)
    session.close()
  })

  it('open前の言語変更は開始時のsession.updateへ反映される', () => {
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!

    session.setTargetLang('ja')
    socket.emit('open')

    expect(JSON.parse(socket.sent[0]).session.audio.output.language).toBe('ja')
    session.close()
  })
})

describe('R12/R14 ContextStore.compressedContext: 上限付き会議文脈', () => {
  it('長い偽ログでも推定トークン上限を必ず守る', () => {
    const store = new ContextStore()
    for (let i = 0; i < 200; i += 1) {
      store.addSegment(segment(`s${i}`, `発言${i}-${'context'.repeat(12)}`))
    }

    const context = store.compressedContext(120)

    expect(context).not.toBe('')
    expect(estimatedTokens(context)).toBeLessThanOrEqual(120)
  })

  it('確定発言は新しいものを優先し、未確定発言は含めない', () => {
    const store = new ContextStore()
    store.addSegment(segment('s1', `oldest-${'a'.repeat(80)}`))
    store.addSegment(segment('s2', `interim-${'b'.repeat(80)}`, false))
    store.addSegment(segment('s3', `newest-${'c'.repeat(80)}`))

    const context = store.compressedContext(40)

    expect(context).toContain('newest-')
    expect(context).not.toContain('oldest-')
    expect(context).not.toContain('interim-')
  })

  it('内容が空なら空文字を返す', () => {
    expect(new ContextStore().compressedContext(600)).toBe('')
  })
})
