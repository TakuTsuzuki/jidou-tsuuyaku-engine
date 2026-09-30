/**
 * V3: 逐次通訳のクローズドループE2E(これまで未実装だった受け入れ検証)。
 *
 * 実地報告「ダブルタップ→録音→確定タップしてもAI音声が相手マイクへ出ない」を
 * 機械検証で塞ぐ: /speak/tap(録音開始)→ /inject/mic(既知フレーズ)→ /speak/tap(確定)
 * → rtAudioBytes増加 + **仮想マイクの実信号RMS**(audio-monitor実測)+ idle復帰。
 * 「音が出た」をカウンタでなく信号レベルで証明するのが肝(R7)。
 *
 * 言語マトリクス: ja→en / en→ja / zh→en / zh→ja(全対応言語が話者側として機能すること)。
 * 組は言語catalog(CORE-1の単一データ)が逐次通訳を提供する組から選ぶ。owner 指示 2026-09-30 で
 * catalog は英語を含まない組も含めて全組を提供する(S11-15)ので、zh→ja を4組目として戻す。
 *
 * 約束4(CORE-3 / S6-8): 通訳の区間だけ既定入力が仮想マイクへ切り替わり、idle 復帰とアプリ終了で元へ戻ることを、
 * OS の既定入力の実値で照合する。結果は発売の関門 `seq`(S9-9)として記録する(約束2・4・7)。
 * usage: tsx scripts/e2e/consecutive.ts [/path/to/自動通訳くん.app]
 *        (省略時は npm run dev を起動)
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { AppStatus, Lang, TranscriptSegment } from '../../src/shared/types'
import { resolveScriptVirtualMic } from '../lib/virtualMic'
import { recordGateRun } from '../release-gates.mjs'
import { describeInput, readDefaultInput, waitForDefaultInput } from './lib/defaultInput'
import { requireAppleSpeech } from './lib/speechPreflight'

const root = resolve(__dirname, '../..')
const fixturesDir = join(root, 'scripts/e2e/fixtures')
const monitorBin = join(root, 'vendor/bin/audio-monitor')
const baseUrl = 'http://127.0.0.1:8299'
const virtualMic = resolveScriptVirtualMic(root)
const appBundle = process.argv[2]

/** 逐次通訳の言語マトリクス(話者言語→会議言語)。sayの音声とフレーズは既知固定 */
const COMBOS = [
  { my: 'ja', meeting: 'en', voice: 'Kyoko', phrase: '来週の金曜日に予算のレビューを行います' },
  { my: 'en', meeting: 'ja', voice: 'Samantha', phrase: 'The quarterly budget review is scheduled for next Friday' },
  { my: 'zh', meeting: 'en', voice: 'Tingting', phrase: '我们下周五进行预算审查' },
  { my: 'zh', meeting: 'ja', voice: 'Tingting', phrase: '我们下周五进行预算审查' }
] as const

interface DebugState {
  status: AppStatus
  speakPhase: string
  rtAudioBytes: number
  /** S30-7: 逐次通訳TTSの送出バイト数(realtime受信のrtAudioBytesとは別カウンタ) */
  ttsAudioBytes?: number
  flow?: {
    micFramesIn: number
    gateFramesOut: number
    rtAudioBytes: number
    /** S33-4b: ネイティブ再生への受領チャンク(旧rendererChunksOut+workletPushedの後継) */
    playerChunksOut: number
    playedFrames: number
    underruns: number
    rebuffers: number
  }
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
const startedAt = new Date()
/** 起動前の既定入力。通訳の区間の後とアプリ終了後にここへ戻ること(約束4) */
let originalInput = ''

/** 仮想マイク入力の実測RMS(audio-monitorを常駐させ、期間内の最大RMSを読む) */
class VmicMeter {
  private child: ChildProcess
  private samples: Array<{ t: number; rms: number }> = []

  constructor() {
    this.child = spawn(monitorBin, [virtualMic, '100'], {
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const rl = createInterface({ input: this.child.stdout! })
    rl.on('line', (line) => {
      const sp = line.indexOf(' ')
      if (sp <= 0) return
      const t = Number(line.slice(0, sp))
      const rms = Number(line.slice(sp + 1))
      if (Number.isFinite(t) && Number.isFinite(rms)) {
        this.samples.push({ t, rms })
        if (this.samples.length > 12_000) this.samples.shift()
      }
    })
  }

  maxSince(epochMs: number): number {
    return Math.max(0, ...this.samples.filter((s) => s.t >= epochMs).map((s) => s.rms))
  }

  stop(): void {
    this.child.kill()
  }
}

async function main(): Promise<void> {
  await requireAppleSpeech([...new Set(COMBOS.flatMap((combo) => [combo.my, combo.meeting]))] as Lang[])
  if (!existsSync(monitorBin)) {
    execFileSync('swiftc', ['-O', join(root, 'scripts/audio-monitor.swift'), '-o', monitorBin], {
      stdio: 'inherit'
    })
  }
  const fixtures = generateFixtures()
  await assertDebugPortFree()
  originalInput = readDefaultInput(root)
  console.log(`[startup] default input before launch: ${describeInput(root, originalInput)}`)

  // S9-7 v3: 注入E2Eは実マイク取込を完全停止する(部屋の実音声が/inject/micの
  // フィクスチャとR17結合するとフレーズ照合が非決定になる。run.tsと同じクラスの隔離)
  const env = { ...process.env, JIDO_E2E: '1', JIDO_VIRTUAL_MIC: virtualMic, JIDO_E2E_MIC: 'off' }
  // 監査 2026-09-29: 利用者の実データ(言語設定・会議履歴)へ書かない。run.ts(lib/dev-app)と同じく
  // 使い捨ての userData で起動する。S9-2a で /listen-start が言語設定を保存するようになったので必須
  const userDataArg = `--user-data-dir=${mkdtempSync(join(tmpdir(), 'jido-e2e-seq-'))}`
  if (appBundle) {
    const bin = join(appBundle, 'Contents/MacOS/自動通訳くん')
    if (!existsSync(bin)) throw new Error(`app binary not found: ${bin}`)
    console.log(`[startup] packaged app: ${bin}`)
    dev = spawn(bin, [userDataArg], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  } else {
    console.log('[startup] JIDO_E2E=1 npm run dev')
    // electron-vite は ELECTRON_CLI_ARGS を自前の CLI 末尾で置き換えるので、argv で渡す(lib/dev-app と同じ)
    dev = spawn('npm', ['run', 'dev', '--', '--', userDataArg], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] })
  }
  console.log(`[startup] isolated userData: ${userDataArg.slice('--user-data-dir='.length)}`)
  dev.stdout?.on('data', collectDevLog)
  dev.stderr?.on('data', collectDevLog)
  await waitForState(60_000)
  console.log('[startup] debug API ✅')

  const meter = new VmicMeter()
  try {
    for (const combo of COMBOS) {
      const label = `V3 ${combo.my}→${combo.meeting}`
      try {
        await runCombo(combo, fixtures[combo.my], meter, label)
      } catch (err) {
        results.push({ check: label, outcome: '❌', detail: (err as Error).message })
        // フェーズが残っていたら次のコンボのために強制復帰
        await postJson('/debug/force-phase', { phase: 'idle' }).catch(() => {})
        await stopListenQuietly()
        await delay(2_000)
      }
    }
  } finally {
    meter.stop()
  }

  // 約束4: アプリ終了(will-quit)の経路でも既定入力が元へ戻る
  await stopDevProcess()
  const afterQuit = await waitForDefaultInput(root, originalInput, 10_000)
  results.push({
    check: 'V3 終了後の既定入力(約束4)',
    outcome: afterQuit === originalInput ? '✅' : '❌',
    detail: afterQuit === originalInput
      ? `元の ${describeInput(root, originalInput)} に戻った`
      : `元は ${describeInput(root, originalInput)}、終了後は ${describeInput(root, afterQuit)}`
  })

  console.log('\n=== V3 consecutive interpreter results ===')
  const width = Math.max(...results.map((r) => r.check.length))
  for (const r of results) console.log(`${r.check.padEnd(width)}  ${r.outcome}  ${r.detail}`)
  if (results.some((r) => r.outcome === '❌')) {
    console.log('\n[V3 DEBUG] app log tail:')
    console.log(tailDevLog())
  }
  const passed = results.length === COMBOS.length + 1 && results.every((r) => r.outcome === '✅')
  recordGateRun({ repo: root, gate: 'seq', ok: passed, checks: results, startedAt, app: appBundle })
  process.exitCode = passed ? 0 : 1
}

async function runCombo(
  combo: (typeof COMBOS)[number],
  pcm: Buffer,
  meter: VmicMeter,
  label: string
): Promise<void> {
  console.log(`[${label}] listen-start + tap(録音開始)`)
  await postJson('/listen-start', { meetingLang: combo.meeting, myLang: combo.my })
  await delay(1_500)
  const before = await getState()

  await postJson('/speak/tap', {})
  const recording = await waitFor((s) => s.speakPhase === 'recording', 8_000)
  if (!recording) {
    // 開始ゲートの拒否理由は状態の案内文へ出る(S4-7)。理由なしの失敗にしない
    const s = await getState().catch(() => null)
    throw new Error(`did not enter recording phase (phase=${s?.speakPhase ?? '?'}, message=${s?.status.message ?? '-'})`)
  }

  console.log(`[${label}] injecting ${combo.voice} phrase`)
  await postPcm('/inject/mic', pcm)
  await postPcm('/inject/mic', Buffer.alloc(16000)) // 0.5s無音(サーバVADの区切り促進)
  await delay(1_000)

  console.log(`[${label}] tap(確定)→ 再生待ち`)
  const commitAt = Date.now()
  await postJson('/speak/tap', {})

  // 確定後にAI音声が仮想マイクへ実信号として出ること(R7の本丸)。
  // S30-7: 逐次レーンはrealtime(rtAudioBytes)とローカルTTS(ttsAudioBytes)の
  // どちらか一方だけが増える。合計で判定しないとlocalモードが常に落ちる
  const aiBytes = (s: DebugState): number => s.rtAudioBytes + (s.ttsAudioBytes ?? 0)
  const spoke = await waitFor(
    (s) => aiBytes(s) > aiBytes(before) && meter.maxSince(commitAt) > 0.012,
    45_000
  )
  const peak = meter.maxSince(commitAt)
  // S6-8: 通訳の区間の既定入力(観測値として残す。判定は区間の後に元へ戻るか)
  const duringInput = readDefaultInput(root)
  if (!spoke) {
    const s = await getState()
    throw new Error(
      `no AI voice on virtual mic (ai=${aiBytes(s) - aiBytes(before)}B, peak=${peak.toFixed(4)}, ` +
        `phase=${s.speakPhase}, flow=${JSON.stringify(s.flow)})`
    )
  }

  const idled = await waitFor((s) => s.speakPhase === 'idle', 45_000)
  if (!idled) throw new Error('did not return to idle after playback')
  await postJson('/listen-stop', {}).catch(() => {})
  // 約束4: idle 復帰と会議の停止の後、既定入力が起動前の値へ戻る
  const afterInput = await waitForDefaultInput(root, originalInput, 10_000)
  if (afterInput !== originalInput) {
    throw new Error(
      `default input not restored after idle (before=${originalInput}, during=${duringInput}, after=${afterInput})`
    )
  }

  results.push({
    check: label,
    outcome: '✅',
    detail: `ai+${aiBytes(idled) - aiBytes(before)}B, VMIC peak=${peak.toFixed(3)}, idle復帰, ` +
      `既定入力 区間中=${duringInput === originalInput ? '元のまま' : duringInput}→後=元へ復帰`
  })
  await delay(1_000)
}

/** S30-7: 失敗時もlisten-stopして次コンボへ状態(listening固着)を持ち越さない */
async function stopListenQuietly(): Promise<void> {
  await postJson('/listen-stop', {}).catch(() => {})
  await delay(1_000)
}

function generateFixtures(): Record<'ja' | 'en' | 'zh', Buffer> {
  mkdirSync(fixturesDir, { recursive: true })
  const out = {} as Record<'ja' | 'en' | 'zh', Buffer>
  for (const combo of COMBOS) {
    const aiff = join(fixturesDir, `seq-${combo.my}.aiff`)
    const wav = join(fixturesDir, `seq-${combo.my}.wav`)
    for (const p of [aiff, wav]) if (existsSync(p)) unlinkSync(p)
    execFileSync('/usr/bin/say', ['-v', combo.voice, '-o', aiff, combo.phrase])
    execFileSync('/usr/bin/afconvert', ['--no-filler', '-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
    out[combo.my] = readFileSync(wav).subarray(44)
  }
  return out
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

async function waitFor(
  predicate: (s: DebugState) => boolean,
  timeoutMs: number
): Promise<DebugState | null> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const s = await getState().catch(() => null)
    if (s && predicate(s)) return s
    await delay(400)
  }
  return null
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
