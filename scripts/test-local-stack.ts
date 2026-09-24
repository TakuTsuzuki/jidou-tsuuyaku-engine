import { whisperConfig } from '../experimental/whisper/config'
/**
 * S30 local完結パイプラインの結合スモーク(Electron不要)。
 * Apple純正スタック(whisper STT+Apple Translation+Apple FM+Apple TTS)を実際に叩くため、
 * PMが `npm run test:listen:local` で実行する。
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
  const { LocalWhisperStt, stopWhisperServer } = await import(
    '../experimental/whisper/localWhisper'
  )
  const { AppleTranslator } = await import('../src/main/pipeline/translate/appleMt')
  const { AppleTts } = await import('../src/main/pipeline/tts/appleTts')

  let whisperSession: Awaited<ReturnType<InstanceType<typeof LocalWhisperStt>['start']>> | null = null
  const appleMt = new AppleTranslator(config.appleMt)
  const appleTts = new AppleTts(config.appleTts)
  try {
    for (const [label, path] of [
      ['whisper-server', whisperConfig.serverBin],
      ['whisper model', whisperConfig.modelPath]
    ] as const) {
      if (!existsSync(path)) throw new Error(`${label}がありません: ${path}\n先に npm run setup:models を実行してください`)
    }

    // S30-1: 議事録・整形レーン(Apple Foundation Models)
    const llm = await getLlm('minutes', true)
    if (!llm) throw new Error('Apple Intelligenceを利用できません(システム設定で有効化を確認)')
    console.log(`LLM: ${llm.label}`)
    const res = (await llm.client.chat.completions.create({
      model: llm.fastModel,
      messages: [
        { role: 'system', content: '1行で答えてください。' },
        { role: 'user', content: '「おはようございます」を英語にすると?' }
      ]
    })) as { choices: Array<{ message?: { content?: string } }> }
    const fmText = res.choices[0]?.message?.content?.trim() ?? ''
    if (!fmText) throw new Error('Apple FMの応答が空です')
    console.log(`FM応答: ${fmText}`)

    // S30-3: 字幕翻訳レーン(Apple Translation、非既定ペア含む=R23)
    for (const [source, targetLang] of [
      ['en', 'ja'],
      ['en', 'zh']
    ] as const) {
      const started = Date.now()
      const text = await translate(appleMt, 'Please send the revised budget by Friday.', source, targetLang)
      if (!text) throw new Error(`en→${targetLang} の訳文が空です`)
      console.log(`apple-mt en→${targetLang} ${Date.now() - started}ms: ${text}`)
    }

    const wavPath = ensureFixture(
      join(tmpdir(), 'jido-tsuyaku-fixtures'),
      'test-local-stack-en.wav',
      'Samantha',
      'The quarterly budget review is scheduled for next Friday.'
    )
    const pcm = readPcm16(wavPath)
    let finalText = ''
    whisperSession = await new LocalWhisperStt(whisperConfig).start({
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

    // S30-4: STT→Apple翻訳→Apple TTSの結合
    const translated = await translate(appleMt, finalText, 'en', 'ja')
    if (!translated) throw new Error('STT finalのApple翻訳が空です')
    const wav = await appleTts.synthesize(translated, { lang: 'ja' })
    if (wav.length <= 0) throw new Error('Apple TTSのWAVが空です')
    console.log(`STT→apple-mt→apple-tts: ${wav.length} WAV bytes ✅`)
  } finally {
    await whisperSession?.close().catch(() => {})
    stopWhisperServer()
    appleMt.dispose()
  }
}

async function translate(
  translator: InstanceType<typeof import('../src/main/pipeline/translate/appleMt').AppleTranslator>,
  text: string,
  sourceLang: Lang,
  targetLang: Lang
): Promise<string> {
  let out = ''
  for await (const delta of translator.translateStream({
    text,
    targetLang,
    sourceLang,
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

void main()
  .then(() => {
    // llm-apple等の常駐子プロセスがイベントループを握るため明示終了する
    process.exit(0)
  })
  .catch((err) => {
    console.error(`local stack smoke failed: ${(err as Error).message}`)
    process.exit(1)
  })
