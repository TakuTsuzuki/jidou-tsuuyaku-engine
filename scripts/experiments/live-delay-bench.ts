import { whisperConfig } from '../../experimental/whisper/config'
import { execFile } from 'node:child_process'
import { access, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import OpenAI from 'openai'
import WebSocket from 'ws'
import { config } from '../../src/main/config'
import {
  buildSessionUpdate,
  parseRealtimeEvent,
  resample16to24
} from '../../src/main/pipeline/translate/realtimeSpeech'
import { SilenceGate } from '../../src/shared/silenceGate'

const execFileAsync = promisify(execFile)
const FRAME_MS = 50
const SAMPLE_RATE = 16_000
const FRAME_BYTES = (SAMPLE_RATE * FRAME_MS * Int16Array.BYTES_PER_ELEMENT) / 1000
const SEND_INTERVAL_MS = FRAME_MS / 2
const FINAL_SILENCE_MS = 5_000
const TRANSCRIPT_BURST_GAP_MS = 750
const DEFAULT_HOLDS = [0, 0.5, 1, 2]
const DEFAULT_MAX_SEC = 90
const USER_DATA = join(homedir(), 'Library/Application Support/自動通訳くん')
const RECORDINGS_DIR = join(USER_DATA, 'recordings')
const SETTINGS_PATH = join(USER_DATA, 'settings.json')

interface CliOptions {
  wav?: string
  holds: number[]
  maxSec: number
  help: boolean
}

interface Grade {
  adequacy: number
  fluency: number
  comment: string
}

interface TimedDelta {
  at: number
  delta: string
}

interface StopMark {
  at: number
  latencyMs?: number
}

interface BenchResult extends Grade {
  hold: number
  segmentCount: number
  averageDelaySec: number
  outputChars: number
  audioBytes: number
  outputTranscript: string
}

let secretForRedaction = ''

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    printUsage()
    return
  }

  const wavPath = options.wav ? resolve(options.wav) : await latestWav(RECORDINGS_DIR)
  const apiKey = await loadApiKey()
  secretForRedaction = apiKey
  if (!apiKey) {
    throw new Error('OPENAI_API_KEYまたはuserData/settings.jsonのopenaiApiKeyが必要です')
  }

  await Promise.all([
    access(wavPath),
    access(whisperConfig.serverBin.replace(/whisper-server$/, 'whisper-cli')),
    access(whisperConfig.modelPath)
  ])

  const sourcePcm = readPcm16Wav(await readFile(wavPath))
  const maxBytes = Math.floor(options.maxSec * SAMPLE_RATE) * Int16Array.BYTES_PER_ELEMENT
  const pcm = Buffer.from(sourcePcm.subarray(0, Math.min(sourcePcm.length, maxBytes)))
  if (pcm.length === 0) throw new Error('対象区間に音声サンプルがありません')

  const workDir = await mkdtemp(join(tmpdir(), 'jido-live-delay-bench-'))
  const clippedWav = join(workDir, 'input.wav')
  const client = new OpenAI({ apiKey })
  try {
    await writeFile(clippedWav, pcm16ToWav(pcm))
    console.error(`対象: ${basename(wavPath)} (${(pcm.length / 2 / SAMPLE_RATE).toFixed(1)}秒)`)
    console.error('ゴールド用の日本語全文をwhisper.cppで転写中…')
    const sourceTranscript = await transcribeJapanese(clippedWav)
    console.error(`qualityモデル(${config.listen.translator.qualityModel})でゴールド英訳を作成中…`)
    const goldTranslation = await makeGoldTranslation(client, sourceTranscript)

    const results: BenchResult[] = []
    for (let index = 0; index < options.holds.length; index++) {
      const hold = options.holds[index]
      console.error(`[${index + 1}/${options.holds.length}] hold=${hold}s を計測中…`)
      const measured = await runRealtimeBench(apiKey, pcm, hold)
      console.error(
        `hold=${hold}s 完了: transcript=${characterCount(measured.outputTranscript)}文字, audio=${measured.audioBytes} bytes`
      )
      const grade = await gradeTranslation(
        client,
        sourceTranscript,
        goldTranslation,
        measured.outputTranscript
      )
      results.push({ hold, ...measured, ...grade })
    }

    printResults(results)
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
}

function parseArgs(args: string[]): CliOptions {
  const options: CliOptions = {
    holds: DEFAULT_HOLDS,
    maxSec: DEFAULT_MAX_SEC,
    help: false
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--help' || arg === '-h') {
      options.help = true
      continue
    }

    const [name, inlineValue] = arg.split('=', 2)
    if (!['--wav', '--holds', '--maxSec'].includes(name)) {
      throw new Error(`不明な引数です: ${arg}`)
    }
    const value = inlineValue ?? args[++i]
    if (!value || value.startsWith('--')) throw new Error(`${name}の値が必要です`)

    if (name === '--wav') {
      options.wav = value
    } else if (name === '--holds') {
      const holds = value.split(',').map(Number)
      if (
        holds.length === 0 ||
        holds.some((hold) => !Number.isFinite(hold) || hold < 0 || hold > 5)
      ) {
        throw new Error('--holdsは0〜5の数値をカンマ区切りで指定してください')
      }
      options.holds = [...new Set(holds)]
    } else {
      const maxSec = Number(value)
      if (!Number.isFinite(maxSec) || maxSec <= 0) {
        throw new Error('--maxSecは0より大きい数値で指定してください')
      }
      options.maxSec = maxSec
    }
  }
  return options
}

async function latestWav(directory: string): Promise<string> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    throw new Error(`録音フォルダを読めません: ${directory}`)
  }
  const paths = entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.wav'))
    .map((entry) => join(directory, entry.name))
  if (paths.length === 0) throw new Error(`WAVが見つかりません: ${directory}`)

  const candidates = await Promise.all(
    paths.map(async (path) => ({ path, mtimeMs: (await stat(path)).mtimeMs }))
  )
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs)
  return candidates[0].path
}

async function loadApiKey(): Promise<string> {
  const fromEnvironment = process.env.OPENAI_API_KEY?.trim()
  if (fromEnvironment) return fromEnvironment
  let raw: string
  try {
    raw = await readFile(SETTINGS_PATH, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw new Error(`settings.jsonを読めません: ${messageOf(error)}`)
  }
  try {
    const settings = JSON.parse(raw) as { openaiApiKey?: unknown }
    return typeof settings.openaiApiKey === 'string' ? settings.openaiApiKey.trim() : ''
  } catch {
    // JSON.parseの例外は入力断片を含むことがあるため、キー漏洩防止で詳細を出さない。
    throw new Error('settings.jsonのJSON形式が不正です')
  }
}

function readPcm16Wav(wav: Buffer): Buffer {
  if (wav.length < 12 || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('RIFF/WAVE形式ではありません')
  }

  let format: { encoding: number; channels: number; sampleRate: number; bits: number } | undefined
  let pcm: Buffer | undefined
  for (let offset = 12; offset + 8 <= wav.length; ) {
    const id = wav.toString('ascii', offset, offset + 4)
    const size = wav.readUInt32LE(offset + 4)
    const body = offset + 8
    if (body + size > wav.length) throw new Error(`壊れたWAVチャンクです: ${id}`)
    if (id === 'fmt ' && size >= 16) {
      format = {
        encoding: wav.readUInt16LE(body),
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
        bits: wav.readUInt16LE(body + 14)
      }
    } else if (id === 'data') {
      pcm = Buffer.from(wav.subarray(body, body + size - (size % 2)))
    }
    offset = body + size + (size % 2)
  }

  if (
    !format ||
    format.encoding !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== SAMPLE_RATE ||
    format.bits !== 16
  ) {
    throw new Error('WAVはPCM16/16kHz/monoである必要があります')
  }
  if (!pcm?.length) throw new Error('WAVのdataチャンクが空です')
  return pcm
}

function pcm16ToWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

async function transcribeJapanese(wavPath: string): Promise<string> {
  const whisperCli = whisperConfig.serverBin.replace(/whisper-server$/, 'whisper-cli')
  const { stdout } = await execFileAsync(
    whisperCli,
    [
      '-m',
      whisperConfig.modelPath,
      '-f',
      wavPath,
      '-l',
      'ja',
      '-t',
      String(whisperConfig.threads),
      '--no-fallback',
      '--no-timestamps',
      '--no-prints'
    ],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
  )
  const transcript = stdout.trim()
  if (!transcript) throw new Error('whisper-cliの転写結果が空です')
  return transcript
}

async function makeGoldTranslation(client: OpenAI, source: string): Promise<string> {
  const response = await client.chat.completions.create({
    model: config.listen.translator.qualityModel,
    messages: [
      {
        role: 'system',
        content:
          'あなたは日英会議通訳の校閲者です。日本語原文の意味、固有名詞、数値、否定、条件、話者の意図を一切落とさず、自然な英語へ全文翻訳してください。翻訳文だけを返してください。'
      },
      { role: 'user', content: source }
    ]
  })
  const translation = response.choices[0]?.message?.content?.trim() ?? ''
  if (!translation) throw new Error('ゴールド英訳の生成結果が空です')
  return translation
}

async function runRealtimeBench(
  apiKey: string,
  pcm: Buffer,
  hold: number
): Promise<Omit<BenchResult, keyof Grade | 'hold'>> {
  const endpoint = new URL(config.speak.realtime.url)
  endpoint.searchParams.set('model', config.speak.realtime.model)
  const ws = new WebSocket(endpoint, { headers: { Authorization: `Bearer ${apiKey}` } })
  const inputDeltas: TimedDelta[] = []
  const stops: StopMark[] = []
  let outputTranscript = ''
  let audioBytes = 0
  let lastEventAt = Date.now()
  let fatalError: Error | undefined
  let closing = false

  ws.on('message', (raw) => {
    const now = Date.now()
    lastEventAt = now
    const event = parseRealtimeEvent(String(raw))
    if (!event) return
    if (event.kind === 'inputTranscript') {
      if (event.delta) inputDeltas.push({ at: now, delta: event.delta })
    } else if (event.kind === 'outputTranscript') {
      outputTranscript += event.delta
    } else if (event.kind === 'audio') {
      audioBytes += event.pcm.byteLength
      const stop = stops.find((candidate) => candidate.latencyMs === undefined && candidate.at <= now)
      if (stop) stop.latencyMs = now - stop.at
    } else {
      fatalError = new Error(`Realtime APIエラー: ${event.message}`)
    }
  })
  ws.on('error', (error) => {
    fatalError = error
  })
  ws.on('close', (code, reason) => {
    if (!closing) fatalError = new Error(`Realtime接続が終了しました(code=${code}): ${reason.toString()}`)
  })

  try {
    await waitForOpen(ws, 15_000)
    ws.send(JSON.stringify(buildSessionUpdate('en')))

    const gate = new SilenceGate({
      holdMs: hold * 1000,
      releaseSilenceMs: config.speak.live.releaseSilenceMs,
      energyThreshold: config.speak.live.energyThreshold,
      frameMs: FRAME_MS
    })
    const boundarySilenceMs = hold === 0 ? config.speak.live.releaseSilenceMs : hold * 1000
    let speechOpen = false
    let silenceMs = 0
    let candidateStopAt: number | undefined

    for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
      throwIfFatal(fatalError)
      const frame = frameAt(pcm, offset)
      const now = Date.now()
      if (rms(frame) >= config.speak.live.energyThreshold) {
        speechOpen = true
        silenceMs = 0
        candidateStopAt = undefined
      } else if (speechOpen) {
        candidateStopAt ??= now
        silenceMs += FRAME_MS
        if (silenceMs >= boundarySilenceMs) {
          stops.push({ at: candidateStopAt })
          speechOpen = false
          candidateStopAt = undefined
        }
      }

      for (const output of gate.push(frame)) sendAudio(ws, output)
      await sleep(SEND_INTERVAL_MS)
    }

    if (speechOpen) stops.push({ at: candidateStopAt ?? Date.now() })

    const silence = new ArrayBuffer(FRAME_BYTES)
    for (let elapsed = 0; elapsed < FINAL_SILENCE_MS; elapsed += FRAME_MS) {
      throwIfFatal(fatalError)
      sendAudio(ws, silence)
      await sleep(SEND_INTERVAL_MS)
    }
    await waitForSettled(() => fatalError, () => lastEventAt)
    throwIfFatal(fatalError)
  } finally {
    closing = true
    try {
      ws.close()
    } catch {
      // 接続前または切断済みでも後始末を継続する。
    }
  }

  const latencies = stops.flatMap((stop) =>
    stop.latencyMs === undefined ? [] : [stop.latencyMs / 1000]
  )
  return {
    segmentCount: countTranscriptBursts(inputDeltas),
    averageDelaySec:
      latencies.length > 0
        ? latencies.reduce((sum, latency) => sum + latency, 0) / latencies.length
        : Number.NaN,
    outputChars: characterCount(outputTranscript),
    audioBytes,
    outputTranscript: outputTranscript.trim()
  }
}

function waitForOpen(ws: WebSocket, timeoutMs: number): Promise<void> {
  return new Promise((resolveOpen, rejectOpen) => {
    const timer = setTimeout(() => rejectOpen(new Error('Realtime接続がタイムアウトしました')), timeoutMs)
    ws.once('open', () => {
      clearTimeout(timer)
      resolveOpen()
    })
    ws.once('error', (error) => {
      clearTimeout(timer)
      rejectOpen(error)
    })
  })
}

function sendAudio(ws: WebSocket, frame: ArrayBuffer): void {
  if (ws.readyState !== WebSocket.OPEN) throw new Error('Realtime接続が開いていません')
  const converted = resample16to24(new Int16Array(frame))
  ws.send(
    JSON.stringify({
      type: 'session.input_audio_buffer.append',
      audio: Buffer.from(
        converted.buffer,
        converted.byteOffset,
        converted.byteLength
      ).toString('base64')
    })
  )
}

function frameAt(pcm: Buffer, offset: number): ArrayBuffer {
  const frame = new ArrayBuffer(FRAME_BYTES)
  new Uint8Array(frame).set(pcm.subarray(offset, Math.min(offset + FRAME_BYTES, pcm.length)))
  return frame
}

function rms(frame: ArrayBuffer): number {
  const samples = new Int16Array(frame)
  let sumSquares = 0
  for (const sample of samples) {
    const normalized = sample / 32768
    sumSquares += normalized * normalized
  }
  return Math.sqrt(sumSquares / samples.length)
}

function countTranscriptBursts(deltas: TimedDelta[]): number {
  let count = 0
  let previousAt = Number.NEGATIVE_INFINITY
  for (const event of deltas) {
    if (!event.delta.trim()) continue
    if (event.at - previousAt > TRANSCRIPT_BURST_GAP_MS) count++
    previousAt = event.at
  }
  return count
}

async function waitForSettled(
  getError: () => Error | undefined,
  getLastEventAt: () => number
): Promise<void> {
  const startedAt = Date.now()
  const deadline = startedAt + 30_000
  while (Date.now() < deadline) {
    throwIfFatal(getError())
    const elapsed = Date.now() - startedAt
    if (elapsed >= 3_000 && Date.now() - getLastEventAt() >= 3_000) return
    await sleep(100)
  }
}

function throwIfFatal(error: Error | undefined): void {
  if (error) throw error
}

async function gradeTranslation(
  client: OpenAI,
  source: string,
  gold: string,
  actual: string
): Promise<Grade> {
  const response = await client.chat.completions.create({
    model: config.listen.translator.qualityModel,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: `あなたは日英同時通訳の厳格な評価者です。次のJSONだけを返してください。
{"adequacy": 1から10の数値, "fluency": 1から10の数値, "comment": "日本語の短評"}
adequacyは日本語原文に対する意味の忠実度(脱落、追加、固有名詞、数値、否定を重視)、fluencyは英語としての自然さを評価します。ゴールド英訳は参照用であり、表現の完全一致は要求しません。`
      },
      {
        role: 'user',
        content: `【日本語原文】
${source}

【ゴールド英訳】
${gold}

【同時通訳システム出力】
${actual || '(空)'} `
      }
    ]
  })
  return parseGrade(response.choices[0]?.message?.content ?? '')
}

function parseGrade(text: string): Grade {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('採点結果がJSONではありません')
  const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>
  const adequacy = Number(parsed.adequacy)
  const fluency = Number(parsed.fluency)
  if (!Number.isFinite(adequacy) || !Number.isFinite(fluency)) {
    throw new Error('採点結果にadequacy/fluencyの数値がありません')
  }
  return {
    adequacy: clampScore(adequacy),
    fluency: clampScore(fluency),
    comment: typeof parsed.comment === 'string' ? oneLine(parsed.comment) : ''
  }
}

function clampScore(score: number): number {
  return Math.round(Math.min(10, Math.max(1, score)) * 10) / 10
}

function printResults(results: BenchResult[]): void {
  console.log('\nhold | 区切り数 | 平均遅れ(s) | adequacy | fluency | 出力文字数 | 短評')
  console.log('--- | ---: | ---: | ---: | ---: | ---: | ---')
  for (const result of results) {
    console.log(
      `${result.hold} | ${result.segmentCount} | ${formatDelay(result.averageDelaySec)} | ${result.adequacy} | ${result.fluency} | ${result.outputChars} | ${oneLine(result.comment).replaceAll('|', '｜')}`
    )
  }

  const recommended = [...results].sort(
    (a, b) =>
      b.adequacy - a.adequacy || normalizedDelay(a.averageDelaySec) - normalizedDelay(b.averageDelaySec)
  )[0]
  console.log(`\n推奨hold値: ${recommended.hold}s`)
  printUsage()
}

function normalizedDelay(delay: number): number {
  return Number.isFinite(delay) ? delay : Number.POSITIVE_INFINITY
}

function formatDelay(delay: number): string {
  return Number.isFinite(delay) ? delay.toFixed(2) : '-'
}

function characterCount(text: string): number {
  return [...text].length
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms))
}

function printUsage(): void {
  console.log(
    '\n使い方: npx tsx scripts/experiments/live-delay-bench.ts --wav /path/to/input.wav --holds 0,0.5,1,2 --maxSec 90'
  )
}

function messageOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return secretForRedaction ? message.replaceAll(secretForRedaction, '[REDACTED]') : message
}

void main().catch((error) => {
  console.error(messageOf(error))
  process.exitCode = 1
})
