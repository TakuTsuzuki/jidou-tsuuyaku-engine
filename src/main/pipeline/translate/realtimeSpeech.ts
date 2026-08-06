/**
 * S8: リアルタイム通訳レーン(gpt-realtime-translate)。
 * 実マイク音声を音声→音声で直接翻訳し、仮想マイクへストリーミングする。
 * 参考実装: epistra/EpiAgent(feeder/src/macos_openai_translation.mm)
 */

import WebSocket from 'ws'
import type { Lang } from '@shared/types'
import { config } from '../../config'

/** S8-1: OpenAIキーがあればrealtime、なければローカル段階パイプライン(whisper→LLM→TTS) */
export function chooseSpeakLane(hasOpenAiKey: boolean): 'realtime' | 'local' {
  return hasOpenAiKey ? 'realtime' : 'local'
}

/** R12: Realtime Translationのセッション設定。文脈なしではinstructions自体を送らない。 */
export function buildSessionUpdate(targetLang: Lang, context?: string): object {
  return {
    type: 'session.update',
    session: {
      audio: { output: { language: targetLang } },
      ...(context
        ? {
            instructions:
              'あなたは同時通訳者です。以下の会議文脈を踏まえ、代名詞・省略・専門用語を正しく解決して訳してください。\n\n' +
              context
          }
        : {})
    }
  }
}

/** S8-2: 16kHz PCM16 → 24kHz PCM16(線形補間) */
export function resample16to24(input: Int16Array): Int16Array {
  const outLen = Math.floor((input.length * 3) / 2)
  const out = new Int16Array(outLen)
  const last = input.length - 1
  for (let i = 0; i < outLen; i++) {
    const pos = (i * 2) / 3
    const i0 = Math.floor(pos)
    const i1 = Math.min(i0 + 1, last)
    const frac = pos - i0
    out[i] = Math.round(input[i0] * (1 - frac) + input[i1] * frac)
  }
  return out
}

export type RealtimeEvent =
  | { kind: 'audio'; pcm: Buffer } // 24kHz PCM16
  | { kind: 'inputTranscript'; delta: string }
  | { kind: 'outputTranscript'; delta: string }
  | { kind: 'error'; message: string }

/** S8-3: サーバイベントのパース。未知タイプ・壊れたJSONはnull(セッションを止めない) */
export function parseRealtimeEvent(text: string): RealtimeEvent | null {
  let obj: Record<string, unknown>
  try {
    obj = JSON.parse(text)
  } catch {
    return null
  }
  switch (obj.type) {
    case 'session.output_audio.delta':
      return typeof obj.delta === 'string'
        ? { kind: 'audio', pcm: Buffer.from(obj.delta, 'base64') }
        : null
    case 'session.input_transcript.delta':
      return typeof obj.delta === 'string' ? { kind: 'inputTranscript', delta: obj.delta } : null
    case 'session.output_transcript.delta':
      return typeof obj.delta === 'string' ? { kind: 'outputTranscript', delta: obj.delta } : null
    case 'error': {
      const err = obj.error as { message?: string } | undefined
      return { kind: 'error', message: err?.message ?? 'realtime error' }
    }
    default:
      return null
  }
}

export interface RealtimeCallbacks {
  onEvent(ev: RealtimeEvent): void
}

export interface RealtimeTranslateOptions {
  context?: string
}

/** 通訳モード1回分のWSセッション。入力言語は自動判定、出力言語のみ指定 */
export class RealtimeTranslateSession {
  private ws: WebSocket
  private open = false
  private queue: string[] = [] // open前に届いたフレームを保持
  private context: string
  private contextDegraded = false
  private lastUpdateIncludedInstructions = false

  constructor(
    apiKey: string,
    private targetLang: Lang,
    private cb: RealtimeCallbacks,
    opts: RealtimeTranslateOptions = {}
  ) {
    this.context = opts.context ?? ''
    const { url, model } = config.speak.realtime
    this.ws = new WebSocket(`${url}?model=${model}`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    })
    this.ws.on('open', () => {
      this.sendSessionUpdate()
      this.open = true
      for (const m of this.queue) this.ws.send(m)
      this.queue = []
    })
    this.ws.on('message', (data) => {
      const ev = parseRealtimeEvent(String(data))
      if (!ev) return

      /*
       * translationsエンドポイントがinstructions未対応の場合がある。該当する
       * サーバエラーだけを握りつぶし、instructionsなしの設定を一度だけ再送して
       * セッションを文脈なしで継続する。以後の文脈更新もinstructionsを送らない。
       */
      if (
        ev.kind === 'error' &&
        this.lastUpdateIncludedInstructions &&
        !this.contextDegraded &&
        /instructions|unknown|invalid/i.test(ev.message)
      ) {
        this.contextDegraded = true
        this.sendSessionUpdate()
        return
      }

      this.cb.onEvent(ev)
    })
    this.ws.on('error', (err) => this.cb.onEvent({ kind: 'error', message: err.message }))
  }

  /** 会議進行中の文脈を更新する。open前なら開始時のsession.updateへ反映する。 */
  updateContext(context: string): void {
    this.context = context
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.sendSessionUpdate()
  }

  /** S11-3: Listen中の相手言語変更を稼働中セッションの出力言語へ即時反映する */
  setTargetLang(lang: Lang): void {
    if (lang === this.targetLang) return
    this.targetLang = lang
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.sendSessionUpdate()
  }

  /** 16kHz PCM16フレームを送る(内部で24kHzへ) */
  sendAudio(frame: ArrayBuffer): void {
    const up = resample16to24(new Int16Array(frame))
    const msg = JSON.stringify({
      type: 'session.input_audio_buffer.append',
      audio: Buffer.from(up.buffer, up.byteOffset, up.byteLength).toString('base64')
    })
    if (this.open && this.ws.readyState === WebSocket.OPEN) this.ws.send(msg)
    else if (!this.open) this.queue.push(msg)
  }

  close(): void {
    this.open = false
    this.queue = []
    try {
      this.ws.close()
    } catch {
      // already closed
    }
  }

  private sendSessionUpdate(): void {
    const context = this.contextDegraded ? undefined : this.context || undefined
    this.lastUpdateIncludedInstructions = context !== undefined
    this.ws.send(JSON.stringify(buildSessionUpdate(this.targetLang, context)))
  }
}
