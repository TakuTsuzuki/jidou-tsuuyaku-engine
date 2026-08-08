/**
 * translations APIの応答ペーシング実測プローブ(EpiAgentとの残差分A/B用)。
 * 音声をリアルタイムペースで送り、output_audio.deltaの到着タイムラインを記録する。
 *
 * 変数:
 *   --gate    : NS模擬(閾値未満のサンプルをゼロ化=Chromiumノイズ抑制の単語間デジタル無音)
 *   --chunk=N : 送信チャンクms(既定20=EpiAgent / 50=現行アプリ)
 *   --noise   : 低レベルピンクノイズを混ぜる(実マイクのノイズ床模擬)
 * usage: tsx scripts/experiments/rt-pacing-probe.ts <wav16k> [--gate] [--noise] [--chunk=50]
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import WebSocket from 'ws'
import { resample16to24 } from '../../src/shared/pcm'

const wavPath = process.argv[2]
if (!wavPath) throw new Error('usage: rt-pacing-probe <wav16k> [--gate] [--noise] [--chunk=N]')
const args = process.argv.slice(3)
const useGate = args.includes('--gate')
const useNoise = args.includes('--noise')
const chunkMs = Number((args.find((a) => a.startsWith('--chunk=')) ?? '--chunk=20').split('=')[1])

const settings = JSON.parse(
  readFileSync(join(homedir(), 'Library/Application Support/自動通訳くん/settings.json'), 'utf8')
)

const raw = readFileSync(wavPath).subarray(44)
const pcm16k = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
const pcm = resample16to24(pcm16k) // 24k

// 前処理バリアント
if (useNoise) {
  let seed = 12345
  for (let i = 0; i < pcm.length; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    pcm[i] = Math.max(-32768, Math.min(32767, pcm[i] + ((seed % 61) - 30))) // ±30 ≈ -60dB床
  }
}
if (useGate) {
  // 50ms窓RMS<300をゼロ化(ソフトNSの単語間デジタル無音を模擬)
  const win = 1200
  for (let off = 0; off < pcm.length; off += win) {
    let s = 0
    const end = Math.min(off + win, pcm.length)
    for (let i = off; i < end; i++) s += pcm[i] * pcm[i]
    if (Math.sqrt(s / (end - off)) < 300) pcm.fill(0, off, end)
  }
}

const ws = new WebSocket(
  'wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate',
  { headers: { Authorization: `Bearer ${settings.openaiApiKey}` } }
)

const t0 = Date.now()
const rel = (): string => `+${((Date.now() - t0) / 1000).toFixed(2)}s`
let audioBytes = 0
let lastDeltaAt = 0
let outTr = ''
const deltaLog: Array<{ at: number; bytes: number }> = []

ws.on('open', () => {
  console.log(`[probe] open. gate=${useGate} noise=${useNoise} chunk=${chunkMs}ms audio=${(pcm.length / 24000).toFixed(1)}s`)
  ws.send(JSON.stringify({ type: 'session.update', session: { audio: { output: { language: 'en' } } } }))
  const samplesPerChunk = Math.round((24000 * chunkMs) / 1000)
  let off = 0
  const timer = setInterval(() => {
    if (off >= pcm.length) {
      // 送信後も無音を1分継続(サーバVADの確定を待つ実運用と同じ)
      ws.send(
        JSON.stringify({
          type: 'session.input_audio_buffer.append',
          audio: Buffer.alloc(samplesPerChunk * 2).toString('base64')
        })
      )
      return
    }
    const slice = pcm.subarray(off, off + samplesPerChunk)
    off += samplesPerChunk
    ws.send(
      JSON.stringify({
        type: 'session.input_audio_buffer.append',
        audio: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('base64')
      })
    )
  }, chunkMs)
  setTimeout(() => {
    clearInterval(timer)
    finish()
  }, (pcm.length / 24000) * 1000 + 15_000)
})

ws.on('message', (data) => {
  const obj = JSON.parse(String(data)) as { type?: string; delta?: string }
  if (obj.type === 'session.output_audio.delta' && obj.delta) {
    const bytes = Buffer.from(obj.delta, 'base64').byteLength
    const now = Date.now()
    if (lastDeltaAt && now - lastDeltaAt > 1000) {
      console.log(`[probe] ${rel()} …デルタ途絶 ${(now - lastDeltaAt) / 1000}s`)
    }
    if (!lastDeltaAt || now - lastDeltaAt > 1000) console.log(`[probe] ${rel()} ▶ 音声デルタ開始/再開`)
    lastDeltaAt = now
    audioBytes += bytes
    deltaLog.push({ at: now - t0, bytes })
  } else if (obj.type === 'session.output_transcript.delta') outTr += obj.delta ?? ''
})

ws.on('error', (e) => console.error('[probe] ws error:', e.message))

function finish(): void {
  ws.close()
  console.log(`[probe] out: ${outTr.slice(0, 160)}`)
  console.log(`[probe] audio ${audioBytes}B (${(audioBytes / 48000).toFixed(1)}s) deltas=${deltaLog.length}`)
  // 入力に対する翻訳開始遅延と途絶の要約
  const stalls: number[] = []
  for (let i = 1; i < deltaLog.length; i++) {
    const gap = deltaLog[i].at - deltaLog[i - 1].at
    if (gap > 1000) stalls.push(gap)
  }
  console.log(
    `[probe] 初回デルタ: +${deltaLog[0] ? (deltaLog[0].at / 1000).toFixed(2) : 'なし'}s / 1s超の途絶: ${stalls.map((s) => (s / 1000).toFixed(1) + 's').join(', ') || 'なし'}`
  )
  process.exit(0)
}
