import { describe, expect, it } from 'vitest'
import {
  DeliveryTracker,
  resolveDelivery,
  DELIVERY_NOTE_INTERRUPTED,
  DELIVERY_NOTE_PARTIAL,
  DELIVERY_NOTE_UNDELIVERED
} from '@shared/speakDelivery'
import type { SpeakMarker } from '@shared/playbackPosition'

const mk = (id: number, text: string, endByteOffset: number): SpeakMarker => ({
  id,
  text,
  endByteOffset
})

/**
 * S4-6: 送達確認。発言ログ・議事録のme行を「実際に相手へ流れた内容」へ事後補正する。
 *
 * ライティング(ログ記録)と発話(再生)は並行で走り同期していない。記録された訳文は
 * 「再生キューへ入れた全文」であって、barge-in中断や再生停滞(AP-19)では実際に相手が
 * 聞いた内容と食い違う。再生の決着(排水完了/中断/停滞)を待って記録を補正する。
 */
describe('S4-6 resolveDelivery: 再生決着→ログ本文の補正', () => {
  const markers = [mk(0, 'First sentence.', 48_000), mk(1, 'Second sentence.', 96_000)]

  it('排水完了なら全文のまま(補正不要)', () => {
    const r = resolveDelivery({
      end: 'drained',
      playedBytes: 96_000,
      markers,
      spoken: 'First sentence. Second sentence.'
    })
    expect(r).toEqual({ status: 'playback-completed', text: 'First sentence. Second sentence.' })
  })

  it('中断時はマーカーで実送出分へ切り詰め、中断注記を付ける', () => {
    const r = resolveDelivery({
      end: 'aborted',
      playedBytes: 50_000, // 1文目の終端(48000)は再生済み、2文目は未達
      markers,
      spoken: 'First sentence. Second sentence.'
    })
    expect(r.status).toBe('interrupted')
    expect(r.text).toBe(`First sentence.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('マーカー終端ちょうどまで再生された文は「送出済み」に含める(境界)', () => {
    const r = resolveDelivery({
      end: 'aborted',
      playedBytes: 96_000,
      markers,
      spoken: 'First sentence. Second sentence.'
    })
    expect(r.text).toBe(`First sentence. Second sentence.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('マーカーが無いレーン(ローカルTTS)の中断は全文+注記(粒度を捏造しない)', () => {
    const r = resolveDelivery({
      end: 'aborted',
      playedBytes: 10_000,
      markers: [],
      spoken: 'Full translated text.'
    })
    expect(r.status).toBe('interrupted')
    expect(r.text).toBe(`Full translated text.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('1文目の途中で中断(どのマーカーも未達)は全文+注記へフォールバック', () => {
    const r = resolveDelivery({
      end: 'aborted',
      playedBytes: 10_000,
      markers,
      spoken: 'First sentence. Second sentence.'
    })
    expect(r.text).toBe(`First sentence. Second sentence.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('1バイトも再生されずに決着したら未送出の注記(AP-19の可視化)', () => {
    for (const end of ['aborted', 'stalled'] as const) {
      const r = resolveDelivery({ end, playedBytes: 0, markers, spoken: 'Never played.' })
      expect(r.status).toBe('undelivered')
      expect(r.text).toBe(`Never played.${DELIVERY_NOTE_UNDELIVERED}`)
    }
  })

  it('停滞(watchdog)でも一部再生済みなら中断として扱う', () => {
    const r = resolveDelivery({
      end: 'stalled',
      playedBytes: 48_000,
      markers,
      spoken: 'First sentence. Second sentence.'
    })
    expect(r.status).toBe('interrupted')
    expect(r.text).toBe(`First sentence.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('CORE-5: 中国語の訳文でも切り詰めが成立する(言語非依存)', () => {
    const zh = [mk(0, '第一句话。', 24_000), mk(1, '第二句话。', 48_000)]
    const r = resolveDelivery({
      end: 'aborted',
      playedBytes: 30_000,
      markers: zh,
      spoken: '第一句话。第二句话。'
    })
    expect(r.status).toBe('interrupted')
    expect(r.text).toBe(`第一句话。${DELIVERY_NOTE_INTERRUPTED}`)
  })
})

describe('S4-6 DeliveryTracker: 発話1件の追跡と決着(一度だけ)', () => {
  const begin = (t: DeliveryTracker): void =>
    t.begin({
      id: 'me-u1',
      source: 'こんにちは',
      spoken: 'First sentence. Second sentence.',
      markers: [mk(0, 'First sentence.', 48_000), mk(1, 'Second sentence.', 96_000)]
    })

  it('完了かつ全文一致なら補正イベントを出さない(表示を張り替えない)', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.notePosition(96_000)
    expect(t.settle('drained')).toBeNull()
  })

  it('中断の決着は同一IDで補正本文を返し、2回目の決着は何も返さない', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.notePosition(50_000)
    const first = t.settle('aborted')
    expect(first).toEqual({
      id: 'me-u1',
      source: 'こんにちは',
      text: `First sentence.${DELIVERY_NOTE_INTERRUPTED}`
    })
    // barge-in後にwatchdog等が重ねて決着させても二重補正しない
    expect(t.settle('stalled')).toBeNull()
  })

  it('C9: 途中の背圧で一部を送出できなかった発話は、後の再生完了で「完了」に上書きせず一部未送出として決着する', () => {
    for (const completion of [
      { kind: 'playback-completed', playbackGeneration: 1, playedFrames: 48_000, routeProof: 'diagnostics-unavailable' },
      {
        kind: 'driver-progress-observed', playbackGeneration: 1, playedFrames: 48_000, ownerClientId: 1, ownerGeneration: 1,
        ownerProcessId: 1, committedFrameCounterBefore: '0', committedFrameCounterAfter: '48000',
        committedFramesObserved: '48000', confirmation: 'payload-uncorrelated'
      }
    ] as const) {
      const t = new DeliveryTracker()
      begin(t)
      t.notePosition(96_000)
      t.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
      t.noteTerminal(completion)
      expect(t.settle('drained')).toEqual({
        id: 'me-u1',
        source: 'こんにちは',
        text: `First sentence. Second sentence.${DELIVERY_NOTE_PARTIAL}`
      })
      expect(t.takeTerminalPublication()?.outcome).toEqual({
        effectKey: 'me-u1', kind: 'undelivered', lastFact: 'playback-completed', reason: 'backpressure'
      })
    }
  })

  it('C7: 経路が無い・閉じたと分かっている発話は、完了通知の経路(drained)で決着しても未送出として注記する', () => {
    for (const reason of ['no-route', 'route-closed'] as const) {
      const t = new DeliveryTracker()
      begin(t)
      t.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason })
      expect(t.settle('drained')).toEqual({
        id: 'me-u1',
        source: 'こんにちは',
        text: `First sentence. Second sentence.${DELIVERY_NOTE_UNDELIVERED}`
      })
      expect(t.takeTerminalPublication()?.outcome).toMatchObject({ kind: 'undelivered', reason })
    }
  })

  it('C9 negative control: 背圧の無い発話の再生完了は完了のまま(補正しない)', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.notePosition(96_000)
    t.noteTerminal({ kind: 'playback-completed', playbackGeneration: 1, playedFrames: 48_000, routeProof: 'diagnostics-unavailable' })
    expect(t.settle('drained')).toBeNull()
    expect(t.takeTerminalPublication()?.outcome.kind).toBe('playback-completed')
  })

  it('C9: 前の発話の背圧は次の発話へ持ち越さない', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
    t.settle('drained')
    begin(t)
    t.notePosition(96_000)
    t.noteTerminal({ kind: 'playback-completed', playbackGeneration: 2, playedFrames: 48_000, routeProof: 'diagnostics-unavailable' })
    expect(t.settle('drained')).toBeNull()
  })

  it('再生位置は単調最大で保持する(プレイヤー世代交代の0リセットで後退しない)', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.notePosition(50_000)
    t.notePosition(100) // abortで世代が進み位置カウンタが巻き戻った
    const r = t.settle('aborted')
    expect(r?.text).toBe(`First sentence.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('追跡開始前の位置イベントは無視する(前の発話・liveレーンの残骸)', () => {
    const t = new DeliveryTracker()
    t.notePosition(999_999)
    begin(t)
    const r = t.settle('aborted')
    // 位置未観測=1バイトも再生されていない扱い
    expect(r?.text).toBe(`First sentence. Second sentence.${DELIVERY_NOTE_UNDELIVERED}`)
  })

  it('追跡が無い状態の決着はnull(liveレーンの排水完了に反応しない)', () => {
    const t = new DeliveryTracker()
    expect(t.settle('drained')).toBeNull()
  })

  it('新しい発話のbeginは前の追跡を破棄する(交差汚染しない)', () => {
    const t = new DeliveryTracker()
    begin(t)
    t.notePosition(96_000)
    t.begin({ id: 'me-u2', source: '次', spoken: 'Next.', markers: [] })
    const r = t.settle('aborted')
    expect(r?.id).toBe('me-u2')
    // 前発話の96000バイトを引き継がない=未送出として決着
    expect(r?.text).toBe(`Next.${DELIVERY_NOTE_UNDELIVERED}`)
  })
})

describe('Astra V1: Realtimeの先行追跡は同じ発話だけに束縛する', () => {
  it('同じIDの本文補充は先着位置と背圧を保持する', () => {
    const tracker = new DeliveryTracker()
    tracker.open('rt-1')
    tracker.notePosition(48_000)
    tracker.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
    tracker.begin({ id: 'rt-1', source: '原文', spoken: 'First. Second.', markers: [mk(0, 'First.', 48_000)] })
    expect(tracker.settle('aborted')?.text).toBe(`First.${DELIVERY_NOTE_INTERRUPTED}`)
  })

  it('未確定の取消は空ログを作らず、次のTTS/liveへ事実を持ち越さない', () => {
    const tracker = new DeliveryTracker()
    tracker.open('rt-1')
    tracker.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
    expect(tracker.settle('aborted')).toBeNull()
    expect(tracker.takeTerminalPublication()).toBeNull()
    tracker.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'no-route' })
    tracker.open('rt-2')
    tracker.notePosition(99_999)
    tracker.noteTerminal({ kind: 'undelivered', lastFact: 'none', reason: 'backpressure' })
    tracker.begin({ id: 'tts-3', source: '次', spoken: 'Next.', markers: [] })
    expect(tracker.settle('aborted')?.text).toBe(`Next.${DELIVERY_NOTE_UNDELIVERED}`)
  })
})
