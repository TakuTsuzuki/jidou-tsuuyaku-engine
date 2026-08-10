/**
 * S16/W3: SimulEngine段別レイテンシベンチ(DESIGN-AUDIO-ENGINE-V4 §5.3の予算表の実測)。
 * Electron不要。各段を独立に計測する:
 *   1. whisper partial推論(ローカル, ch='my')
 *   2. LLM逐次翻訳 first token(OpenAI fastモデル。キー無しはSKIP)
 *   3. TTS 1文合成(OpenAI TTS。キー無しはSKIP / CARTESIA_API_KEYがあればCartesiaも)
 *   4. local llama翻訳 first token/全文 + Kokoro合成 + プロセス別RSS
 * 実行: npx tsx scripts/experiments/simul-bench.ts
 * キーは環境変数 > userData/settings.json の順で解決する。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { config } from '../../src/main/config'
import { getLlm, setProcessingMode } from '../../src/main/pipeline/llm'
import { managedLlamaServerPid, stopLlamaServer } from '../../src/main/pipeline/llamaServer'
import { ensureServer, managedServerPid, stopAllServers } from '../../src/main/pipeline/stt/serverPool'
import { inferWav } from '../../src/main/pipeline/stt/whisperClient'
import { OpenAiStreamTts } from '../../src/main/pipeline/tts/openaiStream'
import { CartesiaStreamTts } from '../../src/main/pipeline/tts/cartesia'
import type { StreamingTtsProvider } from '../../src/main/pipeline/tts/StreamingTtsProvider'
import { KokoroTts } from '../../src/main/pipeline/tts/kokoro/KokoroTts'
import type { TtsProvider } from '../../src/main/pipeline/tts/TtsProvider'
import type { Lang } from '../../src/shared/types'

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

const localTranslationCases: Array<{
  label: string
  sourceLang: Lang
  targetLang: Lang
  text: string
}> = [
  { label: 'ja→en', sourceLang: 'ja', targetLang: 'en', text: '来週の金曜日に予算のレビューを行います。' },
  { label: 'en→ja', sourceLang: 'en', targetLang: 'ja', text: 'We will review the budget next Friday.' },
  { label: 'ja→zh', sourceLang: 'ja', targetLang: 'zh', text: '来週の金曜日に予算のレビューを行います。' }
]

const languageName: Record<Lang, string> = {
  ja: 'Japanese',
  en: 'English',
  zh: 'Simplified Chinese'
}

/** S20-11: llama-serverのストリームを完走し、first tokenと全文完了を同時に測る。 */
async function benchLocalLlama(): Promise<void> {
  process.env.JIDO_PROCESSING_MODE = 'local'
  setProcessingMode('local')
  const llm = await getLlm(true)
  if (!llm || llm.provider !== 'llama') {
    throw new Error('local llama LLM is unavailable (run npm run setup:llama)')
  }

  console.log(`--- local llama translation (${llm.label}) ---`)
  for (const testCase of localTranslationCases) {
    const firstTokenMs: number[] = []
    const fullTextMs: number[] = []
    let lastText = ''
    for (let i = 0; i < 3; i++) {
      const startedAt = performance.now()
      const stream = await llm.client.chat.completions.create({
        model: llm.fastModel,
        stream: true,
        messages: [
          {
            role: 'system',
            content: `Translate from ${languageName[testCase.sourceLang]} to ${languageName[testCase.targetLang]}. Output only the translation. /no_think`
          },
          { role: 'user', content: testCase.text }
        ]
      })
      let firstAt: number | null = null
      let text = ''
      for await (const chunk of stream) {
        const delta = chunk.choices[0]?.delta?.content
        if (!delta) continue
        if (firstAt === null) firstAt = performance.now()
        text += delta
      }
      const completedAt = performance.now()
      if (firstAt === null || !text.trim()) {
        throw new Error(`local llama returned no translation for ${testCase.label}`)
      }
      firstTokenMs.push(Math.round(firstAt - startedAt))
      fullTextMs.push(Math.round(completedAt - startedAt))
      lastText = text.replace(/\s+/g, ' ').trim()
    }
    console.log(
      `llama ${testCase.label}: first-token ${avg(firstTokenMs)}ms (${firstTokenMs.join('/')}); full ${avg(fullTextMs)}ms (${fullTextMs.join('/')}); ${lastText}`
    )
  }
}

const localTtsCases: Array<{ lang: Lang; text: string }> = [
  { lang: 'ja', text: '来週の金曜日に予算のレビューを行います。' },
  { lang: 'en', text: 'We will review the budget next Friday.' },
  { lang: 'zh', text: '我们下周五进行预算审查。' }
]

const noTtsFallback: TtsProvider = {
  name: 'bench-no-fallback',
  synthesize: async () => {
    throw new Error('Kokoro synthesis failed; say fallback is disabled for this benchmark')
  },
  cancel: () => undefined
}

/** S20-11: Kokoroそのものを3言語×3回計測する(say縮退はベンチでは禁止)。 */
async function benchLocalKokoro(): Promise<void> {
  const required = [
    config.kokoro.modelPath,
    config.kokoro.vocabPath,
    ...Object.values(config.kokoro.voice).map((voice) => join(config.kokoro.voicesDir, `${voice}.bin`))
  ]
  const missing = required.filter((path) => !existsSync(path))
  if (missing.length > 0) {
    throw new Error(`Kokoro assets are missing:\n${missing.join('\n')}`)
  }

  const kokoro = new KokoroTts(config.kokoro, { fallback: noTtsFallback })
  console.log(`--- local Kokoro TTS (${config.kokoro.label}) ---`)
  for (const testCase of localTtsCases) {
    const times: number[] = []
    const audioSeconds: number[] = []
    for (let i = 0; i < 3; i++) {
      const startedAt = performance.now()
      const wav = await kokoro.synthesize(testCase.text, { lang: testCase.lang })
      times.push(Math.round(performance.now() - startedAt))
      audioSeconds.push(wavAudioSeconds(wav))
    }
    console.log(
      `Kokoro ${testCase.lang}: ${avg(times)}ms (${times.join('/')}); audio ${average(audioSeconds).toFixed(2)}s (${audioSeconds.map((value) => value.toFixed(2)).join('/')})`
    )
  }
}

function wavAudioSeconds(wav: Buffer): number {
  if (wav.length < 44 || wav.toString('ascii', 0, 4) !== 'RIFF') {
    throw new Error('Kokoro returned an invalid WAV')
  }
  const sampleRate = wav.readUInt32LE(24)
  const blockAlign = wav.readUInt16LE(32)
  const dataBytes = wav.readUInt32LE(40)
  return dataBytes / blockAlign / sampleRate
}

/** S20-11: 設定ポートで対象を絞り、RSS自体はps -o rss=で取得する。 */
async function benchMemory(): Promise<void> {
  await ensureServer(config.localWhisper, 'remote')
  const targets = [
    {
      label: `whisper remote(:${config.localWhisper.ports.remote})`,
      managedPid: managedServerPid(config.localWhisper, 'remote'),
      pattern: `whisper-server.*--port ${config.localWhisper.ports.remote}`
    },
    {
      label: `whisper my(:${config.localWhisper.ports.my})`,
      managedPid: managedServerPid(config.localWhisper, 'my'),
      pattern: `whisper-server.*--port ${config.localWhisper.ports.my}`
    },
    {
      label: `llama-server(:${config.localLlm.port})`,
      managedPid: managedLlamaServerPid(),
      pattern: `llama-server.*--port ${config.localLlm.port}`
    }
  ]
  console.log('--- local process RSS ---')
  for (const target of targets) {
    const pids = target.managedPid ? [target.managedPid] : pgrep(target.pattern)
    if (pids.length === 0) {
      console.log(`${target.label}: unavailable`)
      continue
    }
    for (const pid of pids) printRss(target.label, pid)
  }
  printRss('simul-bench', process.pid)
}

function pgrep(pattern: string): number[] {
  try {
    return execFileSync('/usr/bin/pgrep', ['-f', pattern], { encoding: 'utf8' })
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 0)
  } catch {
    return []
  }
}

function printRss(label: string, pid: number): void {
  try {
    const rssKb = Number(
      execFileSync('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    )
    console.log(`${label} pid=${pid}: ${(rssKb / 1024).toFixed(1)}MB`)
  } catch {
    console.log(`${label} pid=${pid}: unavailable`)
  }
}

function avg(xs: number[]): number {
  return Math.round(xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length))
}

function average(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length)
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
  await benchLocalLlama()
  await benchLocalKokoro()
  await benchMemory()
}

void main().then(
  () => {
    stopLlamaServer()
    stopAllServers()
    process.exit(0)
  },
  (err) => {
    stopLlamaServer()
    stopAllServers()
    console.error((err as Error).message)
    process.exit(1)
  }
)
