// 12言語主張の実機確認(2026-09-14): 相手言語 vi / id / zh-Hans、自分 ja。
// 製品の実クラスだけを使い、(a) readiness (b) STT (c) ja訳 を 端末内 / Boost の両経路で測る。
// 実行: npx tsx scripts/experiments/lang12-pair-probe.ts <audioDir> <outDir> [--route local|cloud|both] [--lang vi,id,zh]
//   audioDir: <lang>-16k.wav(PCM16/16kHz/mono)と script.json({lang:{text}})
//   outDir  : results-<route>.json を書く(原文=合成音声の台本なので内容は非個人)
// 経路規則(S62/S69-2): 端末内=Apple SpeechAnalyzer優先→whisper縮退。Boost=Apple非対応言語だけcloud STT。
// 字幕翻訳は両経路ともApple MT(listen lane)。cloud LLM訳は参考値として別列に出す。
// APIキー(.env)は値を出力しない。
import 'dotenv/config'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { config } from '../../src/main/config'
import { readPcm16 } from '../lib/fixtures'
import {
  AppleSpeechStt,
  probeAppleSpeechReadiness,
  type AppleSpeechReadiness
} from '../../src/main/pipeline/stt/appleSpeech'
import { LocalWhisperStt, stopWhisperServer } from '../../experimental/whisper/localWhisper'
import { whisperConfig } from '../../experimental/whisper/config'
import { OpenAiRealtimeStt } from '../../experimental/cloud-stt/openaiSpeech'
import type { SttEvent, SttProvider } from '../../src/main/pipeline/stt/SttProvider'
import { AppleTranslator, probeApplePairReadiness } from '../../src/main/pipeline/translate/appleMt'
import { LlmTranslator } from '../../src/main/pipeline/translate/openai'
import { usesLocalBoostStt } from '../../src/shared/boostSttPolicy'
import type { Lang } from '../../src/shared/types'

/**
 * 実験専用: Apple 資産が無い言語を Whisper で測るための振り分け。製品の認識は Apple だけ(S62-1)で、
 * この判断は製品コードに置かない(監査 2026-09-24 C3 で src/main から移した)。
 */
function decideLocalSttEngine(input: {
  engine: 'auto' | 'appleSpeech' | 'localWhisper'
  language: string
  appleReadiness: AppleSpeechReadiness
}): 'appleSpeech' | 'localWhisper' {
  if (input.engine === 'appleSpeech') return 'appleSpeech'
  if (input.engine === 'localWhisper') return 'localWhisper'
  return input.language !== 'auto' && input.appleReadiness === 'installed'
    ? 'appleSpeech'
    : 'localWhisper'
}

type Route = 'local' | 'cloud'
type Probe = 'vi' | 'id' | 'zh'

interface FinalRecord {
  utteranceId: string
  text: string
  lang?: string
  audioEndMs: number | null
  /** 最終audio送信からfinalまで(ms)。音声全体の末尾からの遅延=体感の指標 */
  finalAfterAudioEndMs: number
  translation: { text: string; ms: number; error?: string }
  cloudLlm?: { text: string; ms: number; error?: string }
}

interface PairResult {
  lang: Probe
  route: Route
  sttEngine: string
  appleSttReadiness: string
  appleMtReadiness: string
  cloudSttPolicy: 'local' | 'cloud'
  scriptText: string
  sessionStartMs: number
  audioDurationMs: number
  partials: number
  finals: FinalRecord[]
  errors: string[]
}

const args = process.argv.slice(2)
const audioDir = args[0]
const outDir = args[1]
if (!audioDir || !outDir) {
  console.error('usage: lang12-pair-probe.ts <audioDir> <outDir> [--route local|cloud|both] [--lang vi,id,zh]')
  process.exit(2)
}
const flag = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const routes: Route[] = flag('route', 'both') === 'both' ? ['local', 'cloud'] : [flag('route', 'both') as Route]
const langs = flag('lang', 'vi,id,zh').split(',') as Probe[]
const script = JSON.parse(readFileSync(join(audioDir, 'script.json'), 'utf8')) as Record<Probe, { text: string }>

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function translateWith(
  translator: { translateStream(req: any): AsyncIterable<string> },
  text: string,
  source: Lang
): Promise<{ text: string; ms: number; error?: string }> {
  const t0 = performance.now()
  try {
    let out = ''
    for await (const d of translator.translateStream({
      text, targetLang: 'ja', sourceLang: source, mode: 'subtitle', context: ''
    })) out += d
    return { text: out.trim(), ms: Math.round(performance.now() - t0) }
  } catch (e) {
    return { text: '', ms: Math.round(performance.now() - t0), error: (e as Error).message }
  }
}

async function runPair(lang: Probe, route: Route, appleMt: AppleTranslator, cloudLlm: LlmTranslator | null): Promise<PairResult> {
  const wire: Lang = lang // vi / id / zh はwire codeと同じ
  const pcm = readPcm16(join(audioDir, `${lang}-16k.wav`))
  const audioDurationMs = Math.round(pcm.length / 2 / 16)
  const appleStt = await probeAppleSpeechReadiness(config.appleStt, wire, { force: true })
  const appleMtReadiness = await probeApplePairReadiness(config.appleMt, wire, 'ja', { force: true })
  const cloudSttPolicy = usesLocalBoostStt(wire) ? 'local' : 'cloud'
  const errors: string[] = []
  let provider: SttProvider
  let sttEngine: string
  if (route === 'cloud' && cloudSttPolicy === 'cloud') {
    provider = new OpenAiRealtimeStt(config.openaiStt)
    sttEngine = `openai-realtime(${config.openaiStt.models[config.openaiStt.modelChoice]})`
  } else {
    const engine = decideLocalSttEngine({ engine: 'auto', language: wire, appleReadiness: appleStt })
    provider = engine === 'appleSpeech'
      ? new AppleSpeechStt(config.appleStt)
      : new LocalWhisperStt(whisperConfig)
    sttEngine = engine === 'appleSpeech' ? 'apple-speech' : whisperConfig.label
  }
  console.log(`\n=== ${lang}->ja route=${route} stt=${sttEngine} appleStt=${appleStt} appleMt=${appleMtReadiness}`)

  const result: PairResult = {
    lang, route, sttEngine, appleSttReadiness: appleStt, appleMtReadiness, cloudSttPolicy,
    scriptText: script[lang].text, sessionStartMs: 0, audioDurationMs, partials: 0, finals: [], errors
  }
  const finals: Array<{ e: SttEvent; at: number }> = []
  const t0 = performance.now()
  let audioEndAt = 0
  let session
  try {
    session = await provider.start({
      language: wire,
      sampleRate: 16000,
      channel: 'remote',
      onEvent: (e) => {
        const at = performance.now()
        if (e.isFinal) {
          finals.push({ e, at })
          console.log(`[+${Math.round(at - t0)}ms] FINAL ${e.utteranceId} lang=${e.lang ?? '-'}: ${e.text}`)
        } else {
          result.partials++
        }
      },
      onError: (err) => { errors.push(`stt:${err.message}`); console.error('stt onError', err.message) }
    })
  } catch (e) {
    errors.push(`stt-start:${(e as Error).message}`)
    console.error('stt start failed', (e as Error).message)
    return result
  }
  result.sessionStartMs = Math.round(performance.now() - t0)
  console.log(`session ready in ${result.sessionStartMs}ms; streaming ${audioDurationMs}ms of audio at 1x`)
  // 実会議相当: 100msフレームを実時間で送り、末尾に2秒の無音
  const frame = 3200
  const silence = Buffer.alloc(frame)
  const streamStart = performance.now()
  let sent = 0
  for (let off = 0; off < pcm.length; off += frame) {
    session.sendAudio(pcm.subarray(off, off + frame))
    sent++
    const due = streamStart + sent * 100
    const wait = due - performance.now()
    if (wait > 0) await sleep(wait)
  }
  audioEndAt = performance.now()
  for (let i = 0; i < 20; i++) { session.sendAudio(silence); await sleep(100) }
  await sleep(2500)
  await session.flush?.()
  await sleep(3000)
  await session.close()

  for (const { e, at } of finals) {
    const tr = await translateWith(appleMt, e.text, wire)
    console.log(`  apple-mt(${tr.ms}ms): ${tr.error ? 'ERROR ' + tr.error : tr.text}`)
    const rec: FinalRecord = {
      utteranceId: e.utteranceId, text: e.text, lang: e.lang,
      audioEndMs: e.endMs ?? null,
      finalAfterAudioEndMs: Math.round(at - audioEndAt),
      translation: tr
    }
    if (route === 'cloud' && cloudLlm) {
      rec.cloudLlm = await translateWith(cloudLlm, e.text, wire)
      console.log(`  openai-llm(${rec.cloudLlm.ms}ms): ${rec.cloudLlm.error ? 'ERROR ' + rec.cloudLlm.error : rec.cloudLlm.text}`)
    }
    result.finals.push(rec)
  }
  return result
}

async function main(): Promise<void> {
  const appleMt = new AppleTranslator({ ...config.appleMt, lane: 'listen' })
  let cloudLlm: LlmTranslator | null = null
  if (routes.includes('cloud')) {
    const { getLlm, setProcessingMode } = await import('../../src/main/pipeline/llm')
    setProcessingMode('cloud')
    const llm = await getLlm('subtitle')
    if (llm && !llm.local) cloudLlm = new LlmTranslator(llm)
    console.log('cloud llm:', llm?.label ?? 'none', llm?.fastModel ?? '')
  }
  for (const route of routes) {
    const results: PairResult[] = []
    for (const lang of langs) results.push(await runPair(lang, route, appleMt, cloudLlm))
    const out = join(outDir, `results-${route}.json`)
    writeFileSync(out, JSON.stringify({ generatedAt: new Date().toISOString(), route, results }, null, 2), { mode: 0o600 })
    console.log(`\nwrote ${out}`)
  }
  appleMt.dispose()
  stopWhisperServer()
  process.exit(0)
}

void main().catch((e) => { console.error(e); process.exit(1) })
