/**
 * S16/W3: SimulEngine段別レイテンシベンチ(DESIGN-AUDIO-ENGINE-V4 §5.3の予算表の実測)。
 * Electron不要。各段を独立に計測する:
 *   1. whisper partial推論(ローカル, ch='my')
 *   2. LLM逐次翻訳 first token(OpenAI fastモデル。キー無しはSKIP)
 *   3. TTS 1文合成(OpenAI TTS。キー無しはSKIP / CARTESIA_API_KEYがあればCartesiaも)
 * 実行: npx tsx scripts/experiments/simul-bench.ts
 * キーは環境変数 > userData/settings.json の順で解決する。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { config } from '../../src/main/config'
import { ensureServer, stopAllServers } from '../../src/main/pipeline/stt/serverPool'
import { inferWav } from '../../src/main/pipeline/stt/whisperClient'
import { OpenAiStreamTts } from '../../src/main/pipeline/tts/openaiStream'
import { CartesiaStreamTts } from '../../src/main/pipeline/tts/cartesia'
import type { StreamingTtsProvider } from '../../src/main/pipeline/tts/StreamingTtsProvider'

const root = resolve(__dirname, '../..')
const fixturesDir = join(root, 'scripts/e2e/fixtures')

function loadKeysFromSettings(): void {
  if (process.env.OPENAI_API_KEY) return
  try {
    const p = join(homedir(), 'Library/Application Support/自動通訳くん/settings.json')
    const s = JSON.parse(readFileSync(p, 'utf8')) as { openaiApiKey?: string }
    if (s.openaiApiKey?.trim()) process.env.OPENAI_API_KEY = s.openaiApiKey.trim()
  } catch {
    // 設定なし=SKIP
  }
}

function fixtureJaWav(): Buffer {
  mkdirSync(fixturesDir, { recursive: true })
  const aiff = join(fixturesDir, 'bench-ja.aiff')
  const wav = join(fixturesDir, 'bench-ja.wav')
  if (!existsSync(wav)) {
    execFileSync('/usr/bin/say', ['-v', 'Kyoko', '-o', aiff, '来週の金曜日に予算のレビューを行います'])
    execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  }
  return readFileSync(wav)
}

async function benchWhisper(): Promise<void> {
  const wav = fixtureJaWav()
  await ensureServer(config.localWhisper, 'my')
  const times: number[] = []
  for (let i = 0; i < 4; i++) {
    const t0 = Date.now()
    await inferWav(config.localWhisper, 'my', wav, 'auto')
    times.push(Date.now() - t0)
  }
  times.shift() // ウォームアップを除外
  console.log(`whisper partial(${((wav.length - 44) / 32000).toFixed(1)}s音声): ${avg(times)}ms (${times.join('/')})`)
}

async function benchLlmFirstToken(): Promise<void> {
  if (!process.env.OPENAI_API_KEY) {
    console.log('LLM first token: SKIP(OPENAI_API_KEYなし)')
    return
  }
  const { default: OpenAI } = await import('openai')
  const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY })
  const times: number[] = []
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now()
    const stream = await client.chat.completions.create({
      model: config.listen.translator.model,
      stream: true,
      messages: [
        { role: 'system', content: 'あなたはプロの同時通訳者です。確定済み訳の続きだけを出力します。' },
        { role: 'user', content: '<source>来週の金曜日に予算のレビューを行います</source><committed_translation></committed_translation><mode>continue</mode>' }
      ]
    })
    for await (const chunk of stream) {
      if (chunk.choices[0]?.delta?.content) break
    }
    times.push(Date.now() - t0)
    stream.controller.abort()
  }
  console.log(`LLM first token(${config.listen.translator.model}): ${avg(times)}ms (${times.join('/')})`)
}

async function benchTts(provider: StreamingTtsProvider, label: string): Promise<void> {
  const times: number[] = []
  for (let i = 0; i < 2; i++) {
    const t0 = Date.now()
    await new Promise<void>((resolvePromise, reject) => {
      let ttfa: number | null = null
      const stream = provider.openStream(
        { lang: 'en', voice: config.speak.simul.tts.voice, sampleRate: 24000 },
        {
          onAudio: () => {
            if (ttfa === null) {
              ttfa = Date.now() - t0
              times.push(ttfa)
            }
          },
          onDone: () => resolvePromise(),
          onError: (err) => reject(err)
        }
      )
      stream.append('We will review the budget next Friday.')
      stream.flush()
      setTimeout(() => reject(new Error('timeout 15s')), 15_000)
    })
  }
  console.log(`TTS TTFA(${label}): ${avg(times)}ms (${times.join('/')})`)
}

function avg(xs: number[]): number {
  return Math.round(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length))
}

async function main(): Promise<void> {
  loadKeysFromSettings()
  console.log('=== SimulEngine 段別レイテンシベンチ ===')
  await benchWhisper()
  await benchLlmFirstToken()
  if (process.env.OPENAI_API_KEY) {
    await benchTts(new OpenAiStreamTts(), 'openai gpt-4o-mini-tts').catch((e) =>
      console.log(`TTS TTFA(openai): FAIL ${(e as Error).message}`)
    )
  } else {
    console.log('TTS TTFA(openai): SKIP(キーなし)')
  }
  if (process.env.CARTESIA_API_KEY) {
    await benchTts(new CartesiaStreamTts(), 'cartesia sonic-2').catch((e) =>
      console.log(`TTS TTFA(cartesia): FAIL ${(e as Error).message}`)
    )
  } else {
    console.log('TTS TTFA(cartesia): SKIP(CARTESIA_API_KEYなし)')
  }
  stopAllServers()
}

void main().then(
  () => process.exit(0),
  (err) => {
    console.error((err as Error).message)
    process.exit(1)
  }
)
