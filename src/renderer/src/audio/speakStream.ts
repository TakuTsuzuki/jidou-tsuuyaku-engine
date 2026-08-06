/**
 * S8-4: リアルタイム通訳音声(24kHz PCM16チャンク)のストリーム再生。
 * BlackHole 16ch(=会議アプリのマイク)へ、プリロール付きジッタバッファで連続再生する。
 * EpiAgent の --output-preroll-ms 相当(既定500ms)
 */

import { findBlackhole16 } from './playback'

const PREROLL_S = 0.5

let ctx: AudioContext | null = null
let nextTime = 0
let routed = false
let initing: Promise<void> | null = null

async function ensureCtx(): Promise<void> {
  if (ctx) return
  if (!initing) {
    initing = (async () => {
      const c = new AudioContext({ sampleRate: 24000 })
      const sink = await findBlackhole16()
      routed = !!sink
      if (sink) await c.setSinkId(sink)
      ctx = c
      nextTime = 0
      initing = null
    })()
  }
  await initing
}

export async function pushSpeakChunk(pcm: ArrayBuffer): Promise<{ routedToMeeting: boolean }> {
  await ensureCtx()
  const c = ctx
  if (!c) return { routedToMeeting: false }
  const i16 = new Int16Array(pcm)
  if (i16.length === 0) return { routedToMeeting: routed }

  const f32 = new Float32Array(i16.length)
  for (let i = 0; i < i16.length; i++) f32[i] = i16[i] / 32768
  const buf = c.createBuffer(1, f32.length, 24000)
  buf.copyToChannel(f32, 0)
  const src = c.createBufferSource()
  src.buffer = buf
  src.connect(c.destination)

  // キューが空(初回/枯渇後)はプリロール分待ってから再生開始し、途切れを防ぐ
  const startAt = nextTime > c.currentTime ? nextTime : c.currentTime + PREROLL_S
  src.start(startAt)
  nextTime = startAt + buf.duration
  return { routedToMeeting: routed }
}

/** ストリーム終了。abort=trueは即停止、falseはキュー残りを再生しきってから閉じる */
export function endSpeakStream(abort: boolean): void {
  const c = ctx
  ctx = null
  initing = null
  if (!c) return
  if (abort) {
    void c.close()
    return
  }
  const waitMs = Math.max(0, (nextTime - c.currentTime) * 1000) + 200
  setTimeout(() => void c.close(), waitMs)
}
