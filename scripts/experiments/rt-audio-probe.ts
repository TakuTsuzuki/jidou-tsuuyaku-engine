/**
 * Realtime translations APIの返り音声を単体で検証するプローブ(V3無音の切り分け)。
 * 固定フレーズWAVを送り、返ってきたoutput_audioのRMS/ピークを実測し、WAVに保存する。
 * usage: tsx scripts/experiments/rt-audio-probe.ts [targetLang=en]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import WebSocket from 'ws'
import { resample16to24 } from '../../src/shared/pcm'

const root = resolve(__dirname, '../..')
const target = process.argv[2] ?? 'en'
const fixture = join(root, 'scripts/e2e/fixtures/mic-ja.wav')
const outWav = join(root, 'scripts/e2e/fixtures/rt-probe-out.wav')

const settings = JSON.parse(
  readFileSync(join(homedir(), 'Library/Application Support/自動通訳くん/settings.json'), 'utf8')
)
const apiKey: string = settings.openaiApiKey
if (!apiKey) throw new Error('no openaiApiKey in settings')

const pcm16k = new Int16Array(
  readFileSync(fixture).subarray(44).buffer.slice(44) as ArrayBuffer
)
// subarrayの扱いを単純化: 生バイトから再構築
const raw = readFileSync(fixture).subarray(44)
const pcm = new Int16Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength))
void pcm16k

const ws = new WebSocket('wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate', {
  headers: { Authorization: `Bearer ${apiKey}` }
})

const audioChunks: Buffer[] = []
let inTr = ''
let outTr = ''
let lastEventAt = Date.now()

ws.on('open', () => {
  console.log('[probe] open. session.update →', target)
  ws.send(
    JSON.stringify({ type: 'session.update', session: { audio: { input: process.argv[3] === 'tr' ? { transcription: { model: 'gpt-realtime-whisper' } } : undefined, output: { language: target } }, ...(process.argv[3] === 'ctx' ? { instructions: 'あなたは同時通訳者です。以下の会議文脈を踏まえ、代名詞・省略・専門用語を正しく解決して訳してください。\n\n議題: 予算レビュー' } : {}) } })
  )
  const up = resample16to24(pcm)
  // 50ms(=1200サンプル@24k)ずつ送る
  for (let off = 0; off < up.length; off += 1200) {
    const slice = up.subarray(off, off + 1200)
    ws.send(
      JSON.stringify({
        type: 'session.input_audio_buffer.append',
        audio: Buffer.from(slice.buffer, slice.byteOffset, slice.byteLength).toString('base64')
      })
    )
  }
  // 2秒の無音でサーバVADの確定を促す
  const silence = Buffer.alloc(2400)
  const sendSilence = setInterval(() => {
    ws.send(
      JSON.stringify({
        type: 'session.input_audio_buffer.append',
        audio: silence.toString('base64')
      })
    )
  }, 100)
  setTimeout(() => clearInterval(sendSilence), 4000)
})

ws.on('message', (data) => {
  lastEventAt = Date.now()
  const obj = JSON.parse(String(data)) as { type?: string; delta?: string; message?: string; error?: unknown }
  if (obj.type === 'session.output_audio.delta' && typeof obj.delta === 'string') {
    audioChunks.push(Buffer.from(obj.delta, 'base64'))
  } else if (obj.type === 'session.input_transcript.delta') inTr += obj.delta ?? ''
  else if (obj.type === 'session.output_transcript.delta') outTr += obj.delta ?? ''
  else console.log('[probe] event:', obj.type, JSON.stringify(obj).slice(0, 700))
})

ws.on('error', (e) => console.error('[probe] ws error:', e.message))

const timer = setInterval(() => {
  if (Date.now() - lastEventAt > 6000 || Date.now() - start > 40_000) {
    clearInterval(timer)
    ws.close()
    finish()
  }
}, 500)
const start = Date.now()

function finish(): void {
  const all = Buffer.concat(audioChunks)
  const samples = new Int16Array(all.buffer.slice(all.byteOffset, all.byteOffset + all.byteLength))
  let peak = 0
  let sum = 0
  for (const v of samples) {
    const a = Math.abs(v)
    if (a > peak) peak = a
    sum += v * v
  }
  const rms = samples.length ? Math.sqrt(sum / samples.length) : 0
  console.log(`[probe] in-transcript : ${inTr}`)
  console.log(`[probe] out-transcript: ${outTr}`)
  console.log(
    `[probe] audio: ${all.byteLength}B (${(samples.length / 24000).toFixed(2)}s) peak=${peak} rms=${rms.toFixed(1)} (int16)`
  )
  // 24kHz mono WAVで保存(耳で確認可能に)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + all.byteLength, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(24000, 24)
  header.writeUInt32LE(48000, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(all.byteLength, 40)
  writeFileSync(outWav, Buffer.concat([header, all]))
  console.log(`[probe] saved: ${outWav}`)
  process.exit(0)
}
