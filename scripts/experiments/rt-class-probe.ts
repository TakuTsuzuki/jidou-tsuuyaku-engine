/**
 * アプリの RealtimeTranslator クラスをそのままnodeで駆動するプローブ。
 * (rt-audio-probe=生WSは正常、アプリ=無音のため、クラス実装かElectron環境かを二分する)
 * usage: tsx scripts/experiments/rt-class-probe.ts [targetLang=en]
 */
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { RealtimeTranslateSession } from '../../src/main/pipeline/translate/realtimeSpeech'

const root = resolve(__dirname, '..', '..')
const target = (process.argv[2] ?? 'en') as 'en' | 'ja' | 'zh'
const fixture = join(root, 'scripts/e2e/fixtures/mic-ja.wav')

const settings = JSON.parse(
  readFileSync(join(homedir(), 'Library/Application Support/自動通訳くん/settings.json'), 'utf8')
)

const raw = readFileSync(fixture).subarray(44)
const pcm = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer

let audioBytes = 0
let peak = 0
let outTr = ''
let lastEventAt = Date.now()

const rt = new RealtimeTranslateSession(settings.openaiApiKey, target, {
  onEvent: (ev) => {
    lastEventAt = Date.now()
    if (ev.kind === 'audio') {
      audioBytes += ev.pcm.byteLength
      const s = new Int16Array(ev.pcm.buffer.slice(ev.pcm.byteOffset, ev.pcm.byteOffset + ev.pcm.byteLength))
      for (const v of s) if (Math.abs(v) > peak) peak = Math.abs(v)
    } else if (ev.kind === 'outputTranscript') outTr += ev.delta
    else if (ev.kind === 'error') console.log('[probe] error:', ev.message)
  }
})

// アプリと同じ50ms/16kフレームで送る(open前キュー経由も再現)
const frameBytes = 1600 // 50ms @16k PCM16
for (let off = 0; off < pcm.byteLength; off += frameBytes) {
  rt.sendAudio(pcm.slice(off, Math.min(off + frameBytes, pcm.byteLength)))
}
// finishRealtimeと同じドレイン: 50msゼロを150ms間隔で送る
const silence = new ArrayBuffer(frameBytes)
const drain = setInterval(() => rt.sendAudio(silence), 150)

const start = Date.now()
const timer = setInterval(() => {
  if (Date.now() - lastEventAt > 6000 || Date.now() - start > 40_000) {
    clearInterval(timer)
    clearInterval(drain)
    rt.close()
    console.log(`[probe] out-transcript: ${outTr}`)
    console.log(`[probe] audio: ${audioBytes}B (${(audioBytes / 48000).toFixed(2)}s) peak=${peak} (int16)`)
    process.exit(0)
  }
}, 500)
