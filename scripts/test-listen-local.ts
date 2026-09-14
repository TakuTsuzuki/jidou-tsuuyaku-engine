import { whisperConfig } from '../experimental/whisper/config'
/**
 * LocalWhisperStt の結合テスト(Electron不要)。S1-3/S1-5 の検証手段(docs/SPECS.md)。
 * テスト音声を自動合成し、50msフレームで疑似リアルタイム投入して partial/final を表示する。
 * 実行: npm run test:listen
 */
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { LocalWhisperStt, stopWhisperServer } from '../experimental/whisper/localWhisper'
import { config } from '../src/main/config'
import { PCM_FRAME_BYTES, PCM_SAMPLE_RATE } from '../src/shared/pcm'
import { ensureFixture, readPcm16 } from './lib/fixtures'

async function main(): Promise<void> {
  // 旧実装は /tmp/test-speech.wav の手動配置が前提で、初回実行が必ずENOENTで落ちていた
  const wavPath = ensureFixture(
    join(tmpdir(), 'jido-tsuyaku-fixtures'),
    'test-speech-en.wav',
    'Samantha',
    'The quarterly budget review is scheduled for next Friday.'
  )
  const pcm = readPcm16(wavPath)

  const provider = new LocalWhisperStt(whisperConfig)

  console.log('starting whisper-server...')
  const t0 = Date.now()
  let sawFinal = false
  const session = await provider.start({
    language: 'en',
    sampleRate: PCM_SAMPLE_RATE,
    onEvent: (e) => {
      if (e.isFinal) sawFinal = true
      console.log(
        `[+${Date.now() - t0}ms] ${e.isFinal ? 'FINAL  ' : 'partial'} ${e.utteranceId}: ${e.text}`
      )
    },
    onError: (err) => console.error('ERROR:', err.message)
  })
  console.log(`server ready in ${Date.now() - t0}ms`)

  // 音声本体 + 1.2秒の無音(endpointing発火用)
  const silence = Buffer.alloc(PCM_SAMPLE_RATE * 1.2 * 2)
  const all = Buffer.concat([pcm, silence])
  for (let off = 0; off < all.length; off += PCM_FRAME_BYTES) {
    session.sendAudio(all.subarray(off, off + PCM_FRAME_BYTES))
    await new Promise((r) => setTimeout(r, 12)) // ~4倍速の疑似リアルタイム
  }
  await new Promise((r) => setTimeout(r, 1500))
  await session.close()
  stopWhisperServer()
  console.log(sawFinal ? 'done: final observed ✅' : 'done: NO FINAL OBSERVED ❌')
  process.exit(sawFinal ? 0 : 1)
}

void main()
