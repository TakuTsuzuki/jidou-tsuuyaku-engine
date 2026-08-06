import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { AppStatus, TranscriptSegment } from '../../src/shared/types'

const execFileAsync = promisify(execFile)
const root = resolve(__dirname, '../..')
const fixturesDir = join(root, 'scripts/e2e/fixtures')
const modelPath = join(root, 'data/models/ggml-large-v3-turbo.bin')
const baseUrl = 'http://127.0.0.1:8299'
const jaFixturePattern = /予算|レビュー/
const v8VadSilencePcm = Buffer.alloc(3 * 16000 * 2)

interface DebugState {
  status: AppStatus
  speakPhase: 'idle' | 'recording' | 'translating' | 'speaking' | 'live'
  rtAudioBytes: number
  flow?: {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    rendererChunksOut: number
    workletPushed: number
    underruns: number
    rebuffers: number
    bh16Gaps: number
    micGaps: number
  }
  segments: TranscriptSegment[]
}

type Outcome = '✅' | '❌' | 'SKIP'
interface CheckResult {
  check: string
  outcome: Outcome
  detail: string
}

let dev: ChildProcess | null = null
let devLog = ''
const results: CheckResult[] = []

async function main(): Promise<void> {
  console.log('[preflight] checking local model and Ollama')
  if (!existsSync(modelPath)) {
    throw new Error(`required model is missing: ${modelPath} (run npm run setup:models)`)
  }
  console.log(`[preflight] model ✅ ${modelPath}`)

  const ollamaAvailable = await hasOllamaModel()
  console.log(
    ollamaAvailable
      ? '[preflight] Ollama ✅ translation checks enabled'
      : '[preflight] Ollama unavailable; translation checks will be SKIP'
  )

  await assertDebugPortFree()
  const { enPcm, jaPcm } = generateFixtures()

  console.log('[startup] JIDO_E2E=1 npm run dev')
  dev = spawn('npm', ['run', 'dev'], {
    cwd: root,
    env: { ...process.env, JIDO_E2E: '1' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  dev.stdout?.on('data', collectDevLog)
  dev.stderr?.on('data', collectDevLog)

  await waitForState(60_000)
  console.log('[startup] debug API ✅ http://127.0.0.1:8299/state')

  await postJson('/listen-start', { meetingLang: 'en', myLang: 'ja' })
  console.log('[V1] injecting English meeting PCM')
  await postPcm('/inject/meeting?finalize=1', enPcm)
  const v1Segment = await waitForSegment(
    (segment) =>
      segment.lang === 'en' && /budget|friday/i.test(segment.text),
    40_000
  )
  const v1Stt = !!v1Segment
  results.push({
    check: 'V1',
    outcome: v1Stt ? '✅' : '❌',
    detail: v1Segment ? `en: ${oneLine(v1Segment.text)}` : 'matching en final segment not found'
  })

  let v1Translation = !ollamaAvailable
  if (ollamaAvailable && v1Segment) {
    const translated = await waitForSegment(
      (segment) => segment.id === v1Segment.id && !!segment.translations?.ja?.trim(),
      40_000
    )
    v1Translation = !!translated
    if (!translated) {
      // 診断: 失敗時は/stateの生データを出す(何が入っていたかの証拠)
      const snapshot = await getState().catch(() => null)
      console.log('[V1 translation DEBUG] state =', JSON.stringify(snapshot, null, 1).slice(0, 2000))
      console.log('[V1 translation DEBUG] v1Segment.id =', v1Segment.id)
    }
    results.push({
      check: 'V1 translation',
      outcome: translated ? '✅' : '❌',
      detail: translated?.translations?.ja
        ? `ja: ${oneLine(translated.translations.ja)}`
        : 'translations.ja remained empty'
    })
  } else {
    results.push({
      check: 'V1 translation',
      outcome: 'SKIP',
      detail: ollamaAvailable ? 'V1 STT did not produce a target segment' : 'Ollama unavailable'
    })
  }

  console.log('[V2] injecting Japanese mic PCM (Speak idle / Listen active)')
  await postPcm('/inject/mic?finalize=1', jaPcm)
  const v2Segment = await waitForSegment(
    (segment) => segment.speaker === 'me' && jaFixturePattern.test(segment.text),
    40_000
  )
  const v2Stt = !!v2Segment
  results.push({
    check: 'V2',
    outcome: v2Stt ? '✅' : '❌',
    detail: v2Segment ? `me/ja: ${oneLine(v2Segment.text)}` : 'matching me final segment not found'
  })

  let v2Translation = !ollamaAvailable
  if (ollamaAvailable && v2Segment) {
    const translated = await waitForSegment(
      (segment) => segment.id === v2Segment.id && !!segment.translations?.en?.trim(),
      40_000
    )
    v2Translation = !!translated
    results.push({
      check: 'V2 translation',
      outcome: translated ? '✅' : '❌',
      detail: translated?.translations?.en
        ? `en: ${oneLine(translated.translations.en)}`
        : 'translations.en remained empty'
    })
  } else {
    results.push({
      check: 'V2 translation',
      outcome: 'SKIP',
      detail: ollamaAvailable ? 'V2 STT did not produce a target segment' : 'Ollama unavailable'
    })
  }

  const beforeV5 = (await getState()).segments.length
  console.log('[V5] forcing speaking phase, then waiting 25 seconds')
  await postJson('/debug/force-phase', { phase: 'speaking' })
  await delay(25_000)
  // ウォッチドッグ30s+負荷時のタイマー遅延に対し十分な余裕を取る(10sではフレークした実績)
  const phaseRecovered = await waitForStateCondition((state) => state.speakPhase === 'idle', 20_000)
  await postPcm('/inject/meeting?finalize=1', enPcm)
  const segmentRecovered = await waitForStateCondition(
    (state) => state.segments.length > beforeV5,
    40_000
  )
  const recovered = !!phaseRecovered && !!segmentRecovered
  results.push({
    check: 'V5',
    outcome: recovered ? '✅' : '❌',
    detail: recovered
      ? 'speaking returned to idle and a new final segment was observed'
      : `idle=${!!phaseRecovered}, new final segment=${!!segmentRecovered}`
  })

  const beforeV8 = await getState()
  const existingSegmentIds = new Set(beforeV8.segments.map((segment) => segment.id))
  console.log('[V8] starting live interpreter session')
  await postJson('/speak/live', { on: true })
  const liveStarted = await waitForStateCondition((state) => state.speakPhase === 'live', 10_000)

  console.log('[V8] injecting Japanese mic PCM and 3 seconds of silence')
  await postPcm('/inject/mic', jaPcm)
  await postPcm('/inject/mic', v8VadSilencePcm)
  const audioReceived = await waitForStateCondition(
    (state) => state.rtAudioBytes > beforeV8.rtAudioBytes,
    30_000
  )

  await postJson('/speak/live', { on: false })
  const liveStopped = await waitForStateCondition((state) => state.speakPhase === 'idle', 10_000)
  const v8Segment = await waitForSegment(
    (segment) =>
      !existingSegmentIds.has(segment.id) &&
      segment.speaker === 'me' &&
      segment.isFinal &&
      jaFixturePattern.test(segment.text),
    40_000
  )
  // S14-3: mic→gate→RT→renderer の流量がすべて>0であること(workletPushedは表示のみ)
  const flow = (audioReceived ?? beforeV8).flow
  const flowOk =
    !!flow && flow.micFramesIn > 0 && flow.gateFramesOut > 0 && flow.rendererChunksOut > 0
  const v8Passed = !!liveStarted && !!audioReceived && !!v8Segment && flowOk
  results.push({
    check: 'V8',
    outcome: v8Passed ? '✅' : '❌',
    detail: v8Passed
      ? `live, rtAudioBytes=${audioReceived.rtAudioBytes}, flow(mic=${flow?.micFramesIn}/gate=${flow?.gateFramesOut}/out=${flow?.rendererChunksOut}/worklet=${flow?.workletPushed}/underrun=${flow?.underruns}/rebuf=${flow?.rebuffers}/bh16gap=${flow?.bh16Gaps}/micgap=${flow?.micGaps}), me/ja: ${oneLine(v8Segment.text)}`
      : `live=${!!liveStarted}, rtAudioBytes=${audioReceived?.rtAudioBytes ?? beforeV8.rtAudioBytes}, flowOk=${flowOk}, me final=${!!v8Segment}`
  })
  results.push({
    check: 'V8 idle復帰',
    outcome: liveStopped ? '✅' : '❌',
    detail: liveStopped ? 'live returned to idle' : 'speak phase did not return to idle'
  })

  printResults()
  const passed =
    v1Stt &&
    v1Translation &&
    v2Stt &&
    v2Translation &&
    recovered &&
    v8Passed &&
    !!liveStopped
  console.log(`[exit] ${passed ? 0 : 1}`)
  process.exitCode = passed ? 0 : 1
}

function generateFixtures(): { enPcm: Buffer; jaPcm: Buffer } {
  mkdirSync(fixturesDir, { recursive: true })
  const enAiff = join(fixturesDir, 'en.aiff')
  const jaAiff = join(fixturesDir, 'ja.aiff')
  const enWav = join(fixturesDir, 'en.wav')
  const jaWav = join(fixturesDir, 'ja.wav')
  for (const path of [enAiff, jaAiff, enWav, jaWav]) {
    if (existsSync(path)) unlinkSync(path)
  }

  execFileSync('/usr/bin/say', [
    '-v',
    'Samantha',
    '-o',
    enAiff,
    'The quarterly budget review is scheduled for next Friday'
  ])
  execFileSync('/usr/bin/say', [
    '-v',
    'Kyoko',
    '-o',
    jaAiff,
    '来週の金曜日に予算のレビューを行います'
  ])
  execFileSync('/usr/bin/afconvert', [
    '--no-filler',
    '-f',
    'WAVE',
    '-d',
    'LEI16@16000',
    '-c',
    '1',
    enAiff,
    enWav
  ])
  execFileSync('/usr/bin/afconvert', [
    '--no-filler',
    '-f',
    'WAVE',
    '-d',
    'LEI16@16000',
    '-c',
    '1',
    jaAiff,
    jaWav
  ])

  const en = readFileSync(enWav)
  const ja = readFileSync(jaWav)
  if (!hasSpeechPcm(en) || !hasSpeechPcm(ja)) {
    for (const path of [enAiff, jaAiff, enWav, jaWav]) unlinkSync(path)
    throw new Error('say generated empty/silent audio fixtures')
  }
  console.log(`[fixtures] generated ${enWav} and ${jaWav}`)
  return { enPcm: en.subarray(44), jaPcm: ja.subarray(44) }
}

async function hasOllamaModel(): Promise<boolean> {
  try {
    const response = await fetch('http://127.0.0.1:11434/api/tags', {
      signal: AbortSignal.timeout(2000)
    })
    if (!response.ok) return false
    const json = (await response.json()) as { models?: Array<{ name: string }> }
    const names = (json.models ?? []).map((m) => m.name)
    if (names.length === 0) return false
    // コールドスタート対策: 翻訳(fastレーン)が使うモデルを事前ロードしておく。
    // アプリ起動直後の初回翻訳が巨大モデルのロード待ちで40秒枠を超えるフレークを防ぐ
    const fast = names.find((n) => /^(hermes3|qwen3\.6:4b|qwen3\.6:8b|qwen3:4b|qwen3:8b|gemma3:4b)/.test(n))
    if (fast) {
      console.log(`[preflight] warming Ollama model ${fast}`)
      await fetch('http://127.0.0.1:11434/api/chat', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: fast, messages: [{ role: 'user', content: 'hi' }], options: { num_predict: 1 }, stream: false }),
        signal: AbortSignal.timeout(120_000)
      }).catch(() => {})
    }
    return true
  } catch {
    return false
  }
}

async function assertDebugPortFree(): Promise<void> {
  try {
    const response = await fetch(`${baseUrl}/state`, { signal: AbortSignal.timeout(500) })
    if (response.ok) throw new Error(`debug API is already running at ${baseUrl}`)
  } catch (err) {
    if ((err as Error).message.includes('already running')) throw err
  }
}

async function getState(): Promise<DebugState> {
  const response = await fetch(`${baseUrl}/state`, { signal: AbortSignal.timeout(3000) })
  if (!response.ok) throw new Error(`GET /state returned ${response.status}: ${await response.text()}`)
  return (await response.json()) as DebugState
}

async function waitForState(timeoutMs: number): Promise<DebugState> {
  const deadline = Date.now() + timeoutMs
  let lastError = 'not ready'
  while (Date.now() < deadline) {
    if (dev?.exitCode !== null && dev?.exitCode !== undefined) {
      throw new Error(`dev process exited (${dev.exitCode})\n${tailDevLog()}`)
    }
    try {
      return await getState()
    } catch (err) {
      lastError = (err as Error).message
      await delay(250)
    }
  }
  throw new Error(`debug API did not become ready in ${timeoutMs}ms: ${lastError}\n${tailDevLog()}`)
}

async function waitForStateCondition(
  predicate: (state: DebugState) => boolean,
  timeoutMs: number
): Promise<DebugState | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await getState()
    if (predicate(state)) return state
    await delay(500)
  }
  return null
}

async function waitForSegment(
  predicate: (segment: TranscriptSegment) => boolean,
  timeoutMs: number
): Promise<TranscriptSegment | null> {
  const state = await waitForStateCondition(
    (candidate) => candidate.segments.some(predicate),
    timeoutMs
  )
  return state?.segments.find(predicate) ?? null
}

async function postJson(path: string, body: unknown): Promise<void> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`)
}

async function postPcm(path: string, pcm: Buffer): Promise<void> {
  const body = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
    signal: AbortSignal.timeout(30_000)
  })
  if (!response.ok) throw new Error(`POST ${path} returned ${response.status}: ${await response.text()}`)
}

function printResults(): void {
  console.log('\n=== E2E self-check results ===')
  const width = Math.max(...results.map((result) => result.check.length))
  for (const result of results) {
    console.log(`${result.check.padEnd(width)}  ${result.outcome}  ${result.detail}`)
  }
}

function collectDevLog(chunk: Buffer | string): void {
  devLog += chunk.toString()
  if (devLog.length > 100_000) devLog = devLog.slice(-100_000)
}

function tailDevLog(): string {
  return devLog.split('\n').slice(-80).join('\n')
}

async function stopDevProcess(): Promise<void> {
  if (!dev?.pid || dev.exitCode !== null) return
  await postJson('/listen-stop', {}).catch(() => {})

  // Electronとelectron-viteは終了させるが、共有whisper-serverは殺さない。
  try {
    const { stdout } = await execFileAsync('/bin/ps', ['-axo', 'pid=,ppid=,command='])
    const rows = stdout
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
      .filter((match): match is RegExpMatchArray => !!match)
      .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }))
    const descendants = new Set<number>([dev.pid])
    let changed = true
    while (changed) {
      changed = false
      for (const row of rows) {
        if (descendants.has(row.ppid) && !descendants.has(row.pid)) {
          descendants.add(row.pid)
          changed = true
        }
      }
    }
    const targets = rows
      .filter((row) => row.pid !== dev!.pid && descendants.has(row.pid))
      .filter((row) => !row.command.includes('whisper-server'))
      .reverse()
    for (const target of targets) {
      try {
        process.kill(target.pid, 'SIGKILL')
      } catch {
        // already exited
      }
    }
  } catch {
    // psが使えない場合もnpm親プロセスの終了は試みる
  }
  dev.kill('SIGTERM')
  await Promise.race([new Promise<void>((resolve) => dev!.once('exit', () => resolve())), delay(3000)])
  if (dev.exitCode === null) dev.kill('SIGKILL')
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function hasSpeechPcm(wav: Buffer): boolean {
  if (wav.byteLength < 44 + 8000) return false
  for (let offset = 44; offset + 1 < wav.byteLength; offset += 2) {
    if (Math.abs(wav.readInt16LE(offset)) > 500) return true
  }
  return false
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

void main()
  .catch((err) => {
    console.error(`[fatal] ${(err as Error).stack ?? (err as Error).message}`)
    if (results.length > 0) printResults()
    console.error(tailDevLog())
    process.exitCode = 1
  })
  .finally(async () => {
    await stopDevProcess()
  })
