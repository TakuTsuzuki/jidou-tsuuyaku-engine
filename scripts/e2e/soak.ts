/**
 * V10: 過去の実会議録音(userData/recordings/meeting-*.wav)を素材にした反復ソークテスト。
 *
 * - 会議ch: 録音をリアルタイムペースで /inject/meeting へ流し、パイプラインが
 *   健全なまま(状態応答・セグメント増加・phase=idle維持)であることを確認
 * - 自分ch: 同じ録音の抜粋を 仮想マイク ループバック(V9経路)で流し、renderer実マイク経路でも
 *   me セグメントが生成されることを確認(文言は未知のため件数のみ)
 *
 * usage: tsx scripts/e2e/soak.ts [maxFiles] [secondsPerFile]
 * 相手言語は JIDO_SOAK_MEETING_LANG(既定 en)。認識は明示 locale だけ(CORE-4。旧 'auto' は撤去済み)
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AppStatus, Lang, TranscriptSegment } from '../../src/shared/types'
import { resolveScriptVirtualMic } from '../lib/virtualMic'
import { requireAppleSpeech } from './lib/speechPreflight'

const root = resolve(__dirname, '../..')
const meetingLang = (process.env.JIDO_SOAK_MEETING_LANG ?? 'en') as Lang
const playBin = join(root, 'vendor/bin/audio-play')
const recordingsDir = join(homedir(), 'Library/Application Support/自動通訳くん/recordings')
const baseUrl = 'http://127.0.0.1:8299'
const micDevice = resolveScriptVirtualMic(root)
const maxFiles = Number(process.argv[2] ?? '3')
const secondsPerFile = Number(process.argv[3] ?? '60')
const micGain = 0.05

interface DebugState {
  status: AppStatus
  speakPhase: string
  segments: TranscriptSegment[]
}

interface CheckResult {
  check: string
  outcome: '✅' | '❌'
  detail: string
}

let dev: ChildProcess | null = null
let devLog = ''
const results: CheckResult[] = []

async function main(): Promise<void> {
  await requireAppleSpeech([meetingLang, 'ja'])
  if (!existsSync(playBin)) throw new Error(`audio-play missing: ${playBin} (run test:e2e:mic once)`)
  const files = pickRecordings()
  if (files.length === 0) throw new Error(`no usable recordings in ${recordingsDir}`)
  console.log(`[soak] using ${files.length} recordings (${secondsPerFile}s each):`)
  for (const f of files) console.log(`  - ${f.path} (${f.rms.toFixed(0)} rms)`)
  await assertDebugPortFree()

  dev = spawn('npm', ['run', 'dev'], {
    cwd: root,
    env: {
      ...process.env,
      JIDO_E2E: '1',
      JIDO_VIRTUAL_MIC: micDevice,
      JIDO_E2E_MIC: micDevice
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  dev.stdout?.on('data', collectDevLog)
  dev.stderr?.on('data', collectDevLog)
  await waitForState(60_000)
  await postJson('/listen-start', { meetingLang, myLang: 'ja' })
  await delay(5_000)

  // --- 会議chソーク: リアルタイムペースで注入し、健全性を毎秒確認 ---
  for (const [index, file] of files.entries()) {
    const label = `meeting#${index + 1}`
    const before = (await getState()).segments.length
    const pcm = file.pcm
    let healthy = true
    console.log(`[soak] ${label}: injecting ${(pcm.byteLength / 32000).toFixed(0)}s of audio`)
    const chunkBytes = 16000 * 2 // 500ms
    for (let off = 0; off < pcm.byteLength && healthy; off += chunkBytes) {
      const started = Date.now()
      await postPcm('/inject/meeting', pcm.subarray(off, off + chunkBytes))
      const state = await getState().catch(() => null)
      if (!state || state.speakPhase !== 'idle' || !state.status.listening) {
        healthy = false
        results.push({
          check: label,
          outcome: '❌',
          detail: state
            ? `unhealthy mid-soak: phase=${state.speakPhase} listening=${state.status.listening}`
            : '/state unresponsive mid-soak'
        })
        break
      }
      // リアルタイムペース(処理時間を差し引く)
      await delay(Math.max(0, 500 - (Date.now() - started)))
    }
    if (!healthy) continue
    await postPcm('/inject/meeting?finalize=1', Buffer.alloc(16000)) // 0.5s無音でfinal確定を促す
    const grown = await waitForCondition(async () => (await getState()).segments.length > before, 40_000)
    results.push({
      check: label,
      outcome: grown ? '✅' : '❌',
      detail: grown
        ? `segments ${before} → ${(await getState()).segments.length}`
        : `no new final segments (before=${before})`
    })
  }

  // --- 自分chソーク: 録音抜粋を仮想マイクループバック(V9経路)で流す ---
  const micFile = files[0]
  const excerpt = writeExcerptWav(micFile.pcm.subarray(0, 30 * 32000))
  const beforeMe = (await getState()).segments.filter((s) => s.speaker === 'me').length
  console.log(`[soak] mic-loop: playing 30s excerpt into ${micDevice} (gain=${micGain})`)
  execFileSync(playBin, [micDevice, excerpt, String(micGain)], { stdio: ['ignore', 'ignore', 'inherit'] })
  const meGrown = await waitForCondition(
    async () => (await getState()).segments.filter((s) => s.speaker === 'me').length > beforeMe,
    30_000
  )
  results.push({
    check: 'mic-loop',
    outcome: meGrown ? '✅' : '❌',
    detail: meGrown
      ? `me segments ${beforeMe} → ${(await getState()).segments.filter((s) => s.speaker === 'me').length}`
      : `no new me segments (before=${beforeMe})`
  })

  const stopped = await postJson('/listen-stop', {}).then(
    () => true,
    () => false
  )
  results.push({
    check: 'shutdown',
    outcome: stopped ? '✅' : '❌',
    detail: stopped ? 'listen-stop ok' : 'listen-stop failed'
  })

  console.log('\n=== V10 soak results ===')
  const width = Math.max(...results.map((r) => r.check.length))
  for (const r of results) console.log(`${r.check.padEnd(width)}  ${r.outcome}  ${r.detail}`)
  process.exitCode = results.every((r) => r.outcome === '✅') ? 0 : 1
}

interface RecordingPick {
  path: string
  pcm: Buffer
  rms: number
}

/** 新しい順に、十分な長さと音量のある録音を選ぶ(無音録音はソーク素材にならない) */
function pickRecordings(): RecordingPick[] {
  if (!existsSync(recordingsDir)) return []
  const candidates = readdirSync(recordingsDir)
    .filter((f) => f.endsWith('.wav'))
    .map((f) => join(recordingsDir, f))
    .filter((p) => statSync(p).size >= secondsPerFile * 32000 + 44)
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
  const picked: RecordingPick[] = []
  for (const path of candidates) {
    if (picked.length >= maxFiles) break
    const pcm = readFileSync(path).subarray(44, 44 + secondsPerFile * 32000)
    const rms = rmsInt16(pcm)
    if (rms < 100) continue // ほぼ無音の録音はスキップ
    picked.push({ path, pcm, rms })
  }
  return picked
}

function rmsInt16(pcm: Buffer): number {
  let sum = 0
  const samples = Math.floor(pcm.byteLength / 2)
  if (samples === 0) return 0
  for (let i = 0; i < samples; i++) {
    const v = pcm.readInt16LE(i * 2)
    sum += v * v
  }
  return Math.sqrt(sum / samples)
}

/** PCM16/16k monoの抜粋をWAVとして書き出す(audio-playへ渡す用) */
function writeExcerptWav(pcm: Buffer): string {
  const path = join(root, 'scripts/e2e/fixtures/soak-excerpt.wav')
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.byteLength, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(16000 * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(pcm.byteLength, 40)
  writeFileSync(path, Buffer.concat([header, pcm]))
  return path
}

async function assertDebugPortFree(): Promise<void> {
  try {
    const res = await fetch(`${baseUrl}/state`, { signal: AbortSignal.timeout(500) })
    if (res.ok) throw new Error(`debug API is already running at ${baseUrl}`)
  } catch (err) {
    if ((err as Error).message.includes('already running')) throw err
  }
}

async function getState(): Promise<DebugState> {
  const res = await fetch(`${baseUrl}/state`, { signal: AbortSignal.timeout(3000) })
  if (!res.ok) throw new Error(`GET /state returned ${res.status}`)
  return (await res.json()) as DebugState
}

async function waitForState(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  let lastError = 'not ready'
  while (Date.now() < deadline) {
    if (dev?.exitCode !== null && dev?.exitCode !== undefined) {
      throw new Error(`dev process exited (${dev.exitCode})\n${tailDevLog()}`)
    }
    try {
      await getState()
      return
    } catch (err) {
      lastError = (err as Error).message
      await delay(250)
    }
  }
  throw new Error(`debug API not ready: ${lastError}\n${tailDevLog()}`)
}

async function waitForCondition(cond: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await cond().catch(() => false)) return true
    await delay(500)
  }
  return false
}

async function postJson(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
  })
  if (!res.ok) throw new Error(`POST ${path} returned ${res.status}: ${await res.text()}`)
}

async function postPcm(path: string, pcm: Buffer): Promise<void> {
  const body = pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body,
    signal: AbortSignal.timeout(30_000)
  })
  if (!res.ok) throw new Error(`POST ${path} returned ${res.status}: ${await res.text()}`)
}

function collectDevLog(chunk: Buffer | string): void {
  devLog += chunk.toString()
  if (devLog.length > 100_000) devLog = devLog.slice(-100_000)
}

function tailDevLog(): string {
  return devLog.split('\n').slice(-60).join('\n')
}

async function stopDevProcess(): Promise<void> {
  if (!dev?.pid || dev.exitCode !== null) return
  await postJson('/listen-stop', {}).catch(() => {})
  try {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const { stdout } = await promisify(execFile)('/bin/ps', ['-axo', 'pid=,ppid=,command='])
    const rows = stdout
      .split('\n')
      .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/))
      .filter((m): m is RegExpMatchArray => !!m)
      .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }))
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
    for (const t of targets) {
      try {
        process.kill(t.pid, 'SIGKILL')
      } catch {
        // already exited
      }
    }
  } catch {
    // psが使えなくても親の終了は試みる
  }
  dev.kill('SIGTERM')
  await Promise.race([new Promise<void>((r) => dev!.once('exit', () => r())), delay(3000)])
  if (dev.exitCode === null) dev.kill('SIGKILL')
}

const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

void main()
  .catch((err) => {
    console.error(`[fatal] ${(err as Error).stack ?? (err as Error).message}`)
    console.error(tailDevLog())
    process.exitCode = 1
  })
  .finally(async () => {
    await stopDevProcess()
  })
