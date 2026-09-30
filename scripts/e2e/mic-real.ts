/**
 * V9: 実マイク経路のクローズドループE2E。
 *
 * 従来E2E(run.ts)はmainプロセスへPCMを直接注入するため、マイクの実取込経路が
 * 検証対象外だった(VPIO退行が素通りした穴)。本テストはその穴を塞ぐ:
 *
 *   固定フレーズWAV → audio-play → 仮想マイク(出力)
 *     → ループバック → 仮想マイク(入力) → mainのネイティブ取込
 *       (S33-4a: MicSessionController→audio-feed 48k。JIDO_E2E_MICで取込デバイス上書き)
 *     → main listen.pushMyAudio → Apple SpeechAnalyzer(S62)
 *     → me最終セグメントの文言一致を/stateで確認
 *
 * gain(既定0.05≒-26dB)で静かなBluetoothマイク相当の低レベル入力を模擬する。
 * VPIO(AGC)を切る類の退行が再発するとこのテストが落ちる(退行番犬)。
 *
 * S7-13: 第2引数に.appパスを渡すとdevではなく**パッケージ版バイナリ**を起動して検証する
 * (file://読み込み起因のパッケージ固有バグはdev起動では検出できない)。
 * usage: tsx scripts/e2e/mic-real.ts [gain] [/path/to/自動通訳くん.app]
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, statSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AppStatus, TranscriptSegment } from '../../src/shared/types'
import { resolveScriptRealMicLoopback } from '../lib/virtualMic'
import { recordGateRun } from '../release-gates.mjs'
import { requireAppleSpeech } from './lib/speechPreflight'

const root = resolve(__dirname, '../..')
const fixturesDir = join(root, 'scripts/e2e/fixtures')
const playSrc = join(root, 'scripts/audio-play.swift')
const playBin = join(root, 'vendor/bin/audio-play')
const baseUrl = 'http://127.0.0.1:8299'
const micDevice = resolveScriptRealMicLoopback(root)
const fixturePattern = /予算|レビュー/
const gain = Number(process.argv[2] ?? '0.05')
const appBundle = process.argv[3] // 指定時はパッケージ版を検証(S7-13)
const startedAt = new Date()
/** 約束6「小さい声も取り込める」の関門(S9-9)として数える上限の音量。これより大きい音量の合格は関門にしない */
const GATE_MAX_GAIN = 0.05

interface DebugState {
  status: AppStatus
  speakPhase: string
  segments: TranscriptSegment[]
}

let dev: ChildProcess | null = null
let devLog = ''

async function main(): Promise<void> {
  await requireAppleSpeech(['en', 'ja'])
  ensurePlayBuilt()
  const wav = generateFixture()
  await assertDebugPortFree()

  const env = {
    ...process.env,
    JIDO_E2E: '1',
    JIDO_VIRTUAL_MIC: micDevice,
    JIDO_E2E_MIC: micDevice,
    ELECTRON_ENABLE_LOGGING: '1' // rendererのconsoleをstdoutへ(失敗診断用)
  }
  // 監査 2026-09-29: 利用者の実データ(言語設定・会議履歴)へ書かない。run.ts(lib/dev-app)と同じく使い捨ての userData で起動する
  const userDataArg = `--user-data-dir=${mkdtempSync(join(tmpdir(), 'jido-e2e-mic-'))}`
  if (appBundle) {
    const bin = join(appBundle, 'Contents/MacOS/自動通訳くん')
    if (!existsSync(bin)) throw new Error(`app binary not found: ${bin}`)
    console.log(`[startup] packaged app: ${bin} (gain=${gain})`)
    dev = spawn(bin, [userDataArg], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    console.log(`[startup] JIDO_E2E=1 JIDO_E2E_MIC="${micDevice}" npm run dev (gain=${gain})`)
    // electron-vite は ELECTRON_CLI_ARGS を自前の CLI 末尾で置き換えるので、argv で渡す(lib/dev-app と同じ)
    dev = spawn('npm', ['run', 'dev', '--', '--', userDataArg], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  }
  console.log(`[startup] isolated userData: ${userDataArg.slice('--user-data-dir='.length)}`)
  dev.stdout?.on('data', collectDevLog)
  dev.stderr?.on('data', collectDevLog)
  await waitForState(60_000)
  console.log('[startup] debug API ✅')
  // 注意: あえて起動直後にlisten-startする(S7-16の意地悪タイミング回帰テスト。
  // 初期化直後の開始でもデバイス解決リトライ(S7-16: MicSessionControllerの監視周期)で
  // 自己回復すること)

  await postJson('/listen-start', { meetingLang: 'en', myLang: 'ja' })
  // mainのデバイス解決→audio-feed起動を待つ(明示シグナルがないため時間+リトライで吸収)
  await delay(5_000)

  const before = new Set((await getState()).segments.map((s) => s.id))
  let matched: TranscriptSegment | null = null
  for (let attempt = 1; attempt <= 3 && !matched; attempt++) {
    console.log(`[V9] attempt ${attempt}: playing fixture into ${micDevice}`)
    execFileSync(playBin, [micDevice, wav, String(gain)], { stdio: ['ignore', 'ignore', 'inherit'] })
    matched = await waitForSegment(
      (s) => !before.has(s.id) && s.speaker === 'me' && s.isFinal && fixturePattern.test(s.text),
      25_000
    )
  }

  if (!matched) {
    // 失敗診断1: 何がどう書き起こされたか(パターン不一致とゼロ取込を区別する)
    const state = await getState().catch(() => null)
    console.log(
      '[V9 DEBUG] segments =',
      JSON.stringify(state?.segments.map((s) => ({ sp: s.speaker, t: s.text })) ?? [])
    )
    // S14-5: ch別流量で「取込ゼロ/VAD未発火/final未着」を切り分ける
    console.log(
      '[V9 DEBUG] listenFlow =',
      JSON.stringify((state as { listenFlow?: unknown } | null)?.listenFlow ?? null)
    )
    // 失敗診断2: mainへの直接注入でSTT自体の生死を切り分ける
    // (これが通れば ネイティブ取込(audio-feed)側の問題、通らなければSTT/パイプラインの問題)
    const { readFileSync } = await import('node:fs')
    await postPcm('/inject/mic?finalize=1', readFileSync(wav).subarray(44)).catch(() => {})
    const injected = await waitForSegment(
      (s) => s.speaker === 'me' && s.isFinal && fixturePattern.test(s.text),
      25_000
    )
    console.log(`[V9 DEBUG] direct /inject/mic => ${injected ? 'STT OK(ネイティブ取込経路の問題)' : 'STT NG(パイプライン自体の問題)'}`)
    console.log('[V9 DEBUG] app log tail:')
    console.log(tailDevLog())
  }
  const detail = matched
    ? `me: ${matched.text.replace(/\s+/g, ' ').trim()}`
    : 'me final segment matching fixture not found (native mic capture path broken?)'
  console.log(`\n=== V9 real-mic closed loop ===\nV9  ${matched ? '✅' : '❌'}  ${detail} (gain=${gain})`)
  if (gain <= GATE_MAX_GAIN) {
    recordGateRun({ repo: root, gate: 'mic', ok: !!matched, checks: [{ check: 'V9', outcome: matched ? '✅' : '❌', detail: `gain=${gain}` }], startedAt, app: appBundle })
  } else {
    console.log(`[gate] mic: gain=${gain} は ${GATE_MAX_GAIN} より大きいので、約束6の関門の記録にしない`)
  }
  process.exitCode = matched ? 0 : 1
}

function ensurePlayBuilt(): void {
  if (existsSync(playBin) && statSync(playBin).mtimeMs >= statSync(playSrc).mtimeMs) return
  console.log('[build] audio-play をコンパイル中…')
  execFileSync('swiftc', ['-O', playSrc, '-o', playBin], { stdio: 'inherit' })
}

function generateFixture(): string {
  mkdirSync(fixturesDir, { recursive: true })
  const aiff = join(fixturesDir, 'mic-ja.aiff')
  const wav = join(fixturesDir, 'mic-ja.wav')
  for (const p of [aiff, wav]) if (existsSync(p)) unlinkSync(p)
  execFileSync('/usr/bin/say', ['-v', 'Kyoko', '-o', aiff, '来週の金曜日に予算のレビューを行います'])
  execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  return wav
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
  throw new Error(`debug API not ready in ${timeoutMs}ms: ${lastError}\n${tailDevLog()}`)
}

async function waitForSegment(
  predicate: (segment: TranscriptSegment) => boolean,
  timeoutMs: number
): Promise<TranscriptSegment | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = await getState()
    const hit = state.segments.find(predicate)
    if (hit) return hit
    await delay(500)
  }
  return null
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

async function postJson(path: string, body: unknown): Promise<void> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000)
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
