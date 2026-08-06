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

describe('R12/R14 buildSessionUpdate: リアルタイム通訳への文脈注入', () => {
  it('contextなしではinstructionsキーを送らない', () => {
    const update = buildSessionUpdate('en') as { session: Record<string, unknown> }

    expect(update.session).not.toHaveProperty('instructions')
  })

  it('contextありではinstructionsに会議文脈を含める', () => {
    const context = '# 用語集\nCodex = コーデックス'
    const update = buildSessionUpdate('en', context) as { session: Record<string, unknown> }

    expect(update.session.instructions).toContain(context)
  })
})

describe('R12/R14 RealtimeTranslateSession: 文脈更新と自動デグレード', () => {
  it('instructions拒否時はエラーを流さず、文脈なしの更新を1回だけ再送する', () => {
    const onEvent = vi.fn()
    const session = new RealtimeTranslateSession('test-key', 'en', { onEvent }, { context: '会議文脈' })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    expect(JSON.parse(socket.sent[0]).session.instructions).toContain('会議文脈')

    const rejection = JSON.stringify({
      type: 'error',
      error: { message: 'Unknown parameter: instructions' }
    })
    socket.emit('message', rejection)

    expect(socket.sent).toHaveLength(2)
    expect(JSON.parse(socket.sent[1]).session).not.toHaveProperty('instructions')
    expect(onEvent).not.toHaveBeenCalled()

    socket.emit('message', rejection)
    expect(socket.sent).toHaveLength(2)
    expect(onEvent).toHaveBeenCalledWith({
      kind: 'error',
      message: 'Unknown parameter: instructions'
    })
    session.close()
  })

  it('open後のupdateContextを新しいsession.updateへ反映する', () => {
    const session = new RealtimeTranslateSession('test-key', 'zh', { onEvent: vi.fn() })
    const socket = wsMock.instances.at(-1)!
    socket.emit('open')

    session.updateContext('更新された文脈')

    expect(JSON.parse(socket.sent[1]).session.instructions).toContain('更新された文脈')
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
