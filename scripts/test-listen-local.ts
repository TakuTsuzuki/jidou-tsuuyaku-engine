/**
 * LocalWhisperStt の結合テスト(Electron不要)。
 * /tmp/test-speech.wav を50msフレームで疑似リアルタイム投入し、partial/finalイベントを表示する。
 * 実行: npx tsx scripts/test-listen-local.ts
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LocalWhisperStt, stopWhisperServer } from '../src/main/pipeline/stt/localWhisper'

const root = join(__dirname, '..')

async function main(): Promise<void> {
  const wav = readFileSync('/tmp/test-speech.wav')
  const pcm = wav.subarray(44) // ヘッダ除去(16kHz mono PCM16前提)

  const provider = new LocalWhisperStt({
    serverBin: join(root, 'vendor/whisper.cpp/build/bin/whisper-server'),
    modelPath: join(root, 'data/models/ggml-large-v3-turbo.bin')
  })

  console.log('starting whisper-server...')
  const t0 = Date.now()
  const session = await provider.start({
    language: 'en',
    sampleRate: 16000,
    onEvent: (e) =>
      console.log(
        `[+${Date.now() - t0}ms] ${e.isFinal ? 'FINAL  ' : 'partial'} ${e.utteranceId}: ${e.text}`
      ),
    onError: (err) => console.error('ERROR:', err.message)
  })
  console.log(`server ready in ${Date.now() - t0}ms`)

  const frameBytes = 800 * 2 // 50ms
  // 音声本体 + 1.2秒の無音(endpointing発火用)
  const silence = Buffer.alloc(16000 * 1.2 * 2)
  const all = Buffer.concat([pcm, silence])
  for (let off = 0; off < all.length; off += frameBytes) {
    session.sendAudio(all.subarray(off, off + frameBytes))
    await new Promise((r) => setTimeout(r, 12)) // ~4倍速の疑似リアルタイム
  }
  await new Promise((r) => setTimeout(r, 1500))
  await session.close()
  stopWhisperServer()
  console.log('done')
  process.exit(0)
}

void main()
