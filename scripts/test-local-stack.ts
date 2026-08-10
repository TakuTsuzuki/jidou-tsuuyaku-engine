/**
 * S20 local完結パイプラインの結合スモーク(Electron不要)。
 * llama-server/モデルを実際に使うため、PMが `npm run test:listen:local` で実行する。
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Lang } from '../src/shared/types'
import { PCM_FRAME_BYTES, PCM_SAMPLE_RATE } from '../src/shared/pcm'
import { ensureFixture, readPcm16 } from './lib/fixtures'

process.env.JIDO_PROCESSING_MODE = 'local'

async function main(): Promise<void> {
  const { config } = await import('../src/main/config')
  const { getLlm } = await import('../src/main/pipeline/llm')
  const { stopLlamaServer } = await import('../src/main/pipeline/llamaServer')
  const { LocalWhisperStt, stopWhisperServer } = await import(
    '../src/main/pipeline/stt/localWhisper'
  )
  const { LlmTranslator } = await import('../src/main/pipeline/translate/openai')
  const { SayTts } = await import('../src/main/pipeline/tts/say')

  let whisperSession: Awaited<ReturnType<InstanceType<typeof LocalWhisperStt>['start']>> | null = null
  try {
    for (const [label, path] of [
      ['llama-server', config.localLlm.serverBin],
      ['Qwen3 GGUF', config.localLlm.modelPath],
      ['whisper-server', config.localWhisper.serverBin],
      ['whisper model', config.localWhisper.modelPath]
    ] as const) {
      if (!existsSync(path)) throw new Error(`${label}がありません: ${path}\n先に npm run setup:llama / npm run setup:models を実行してください`)
    }

    const llm = await getLlm(true)
    if (!llm) throw new Error('ローカルLLMを起動できませんでした(llama-serverの/healthを確認)')
    console.log(`LLM: ${llm.label}`)
    const translator = new LlmTranslator(llm)
    for (const targetLang of ['ja', 'zh'] as const) {
      const started = Date.now()
      const text = await translate(translator, 'Please send the revised budget by Friday.', targetLang)
      if (!text) throw new Error(`en→${targetLang} の訳文が空です`)
      console.log(`en→${targetLang} ${Date.now() - started}ms: ${text}`)
    }

    const wavPath = ensureFixture(
      join(tmpdir(), 'jido-tsuyaku-fixtures'),
      'test-local-stack-en.wav',
      'Samantha',
      'The quarterly budget review is scheduled for next Friday.'
    )
    const pcm = readPcm16(wavPath)
    let finalText = ''
    whisperSession = await new LocalWhisperStt(config.localWhisper).start({
      language: 'en',
      sampleRate: PCM_SAMPLE_RATE,
      channel: 'remote',
      onEvent: (event) => {
        if (event.isFinal) finalText = event.text.trim()
      },
      onError: (err) => console.error(`whisper: ${err.message}`)
    })
    const all = Buffer.concat([pcm, Buffer.alloc(PCM_SAMPLE_RATE * 1.2 * 2)])
    for (let offset = 0; offset < all.length; offset += PCM_FRAME_BYTES) {
      whisperSession.sendAudio(all.subarray(offset, offset + PCM_FRAME_BYTES))
      await delay(12)
    }
    await waitFor(() => finalText.length > 0, 10_000)
    console.log(`STT final: ${finalText}`)

    const translated = await translate(translator, finalText, 'ja')
    if (!translated) throw new Error('STT finalのローカル翻訳が空です')
    const wav = await new SayTts().synthesize(translated, { lang: 'ja' })
    if (wav.length <= 0) throw new Error('SayTtsのWAVが空です')
    console.log(`STT→local翻訳→SayTts: ${wav.length} WAV bytes ✅`)
  } finally {
    await whisperSession?.close().catch(() => {})
    stopWhisperServer()
    stopLlamaServer()
  }
}

async function translate(
  translator: InstanceType<typeof import('../src/main/pipeline/translate/openai').LlmTranslator>,
  text: string,
  targetLang: Lang
): Promise<string> {
  let out = ''
  for await (const delta of translator.translateStream({
    text,
    targetLang,
    mode: 'subtitle',
    context: ''
  })) {
    out += delta
  }
  return out.trim()
}

async function waitFor(predicate: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(100)
  }
  throw new Error(`whisper finalが${timeoutMs}ms以内に得られませんでした`)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

void main().catch((err) => {
  console.error(`local stack smoke failed: ${(err as Error).message}`)
  process.exitCode = 1
})
