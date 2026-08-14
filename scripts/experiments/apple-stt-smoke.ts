// retired: Apple STT撤去(2026-08-14 S32-3)。appleSpeech.ts/stt-apple.swiftは撤去済みで
// import 先が消えているため実行できない(当時の手順の史料として残置)。
// クラウドSTTの疎通スモークは openai-stt-smoke.ts を使う。
//
// S21結合スモーク: AppleSpeechSttプロバイダ実体(ready/flush/close)の実機確認
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { AppleSpeechStt } from '../../src/main/pipeline/stt/appleSpeech'
import { config } from '../../src/main/config'

async function main(): Promise<void> {
const provider = new AppleSpeechStt(config.appleStt)
const pcm = readFileSync(join(__dirname, '../e2e/fixtures/seq-ja.wav')).subarray(44)
const events: string[] = []
const session = await provider.start({
  language: 'ja',
  sampleRate: 16000,
  onEvent: (e) => {
    events.push(`${e.isFinal ? 'FINAL' : 'partial'} ${e.utteranceId}: ${e.text}`)
    console.log(events[events.length - 1])
  },
  onError: (err) => console.error('onError:', err.message)
})
console.log('[smoke] session ready')
const half = pcm.subarray(0, Math.floor(pcm.length / 2))
for (let i = 0; i < half.length; i += 3200) session.sendAudio(half.subarray(i, i + 3200))
await new Promise((r) => setTimeout(r, 1500))
session.flush?.()
await new Promise((r) => setTimeout(r, 2500))
console.log('[smoke] after flush, finals=', events.filter((e) => e.startsWith('FINAL')).length)
await session.close()
console.log('[smoke] closed cleanly')
}

void main()
