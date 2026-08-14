/**
 * 随伴デバッグアプリ(商品本体には診断機構を入れない方針。別プロセスで同時起動する)。
 *
 * やること:
 * - 仮想マイク入力(=会議アプリが受け取る最終信号)と実マイクを常時監視し、
 *   発話中の「穴」(120ms〜2s)を検出してタイムライン表示
 * - 本体が JIDO_DEBUG=1 で起動していれば /state から実マイク名と流量カウンタ
 *   (underruns等)を取得し、穴の原因ホップを自動診断
 *   (マイク側にも穴→BT/OS入力段 / アンダーラン増→受信ジッタ / その他→再生経路)
 * - すべての観測を userData/debug/ のセッションログへ保存
 * - stdinに1行書くと say(Kyoko) がシステム出力へ発話=擬似会議相手
 *
 * 起動: npm run debug:companion   (本体と同時起動: npm run dev:debug)
 */
import { execFileSync, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { GapDetector, diagnoseOutputGap, GAP_CAUSE_LABEL } from '../src/shared/signalGap'
import { resolveScriptVirtualMic } from './lib/virtualMic'

const projectRoot = join(__dirname, '..')
const monitorSrc = join(projectRoot, 'scripts/audio-monitor.swift')
const monitorBin = join(projectRoot, 'vendor/bin/audio-monitor')
const logDir = join(homedir(), 'Library/Application Support/自動通訳くん/debug')
const logPath = join(logDir, `companion-${new Date().toISOString().replace(/[:.]/g, '-')}.log`)
const virtualMic = resolveScriptVirtualMic(projectRoot)

const startAt = Date.now()
const rel = (t: number): string => `+${((t - startAt) / 1000).toFixed(1)}s`

function out(line: string): void {
  console.log(line)
  try {
    appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`)
  } catch {
    // ログ書き込み失敗で監視を止めない
  }
}

function ensureMonitorBuilt(): void {
  if (
    existsSync(monitorBin) &&
    statSync(monitorBin).mtimeMs >= statSync(monitorSrc).mtimeMs
  ) {
    return
  }
  out('[build] audio-monitor をコンパイル中…')
  execFileSync('swiftc', ['-O', monitorSrc, '-o', monitorBin], { stdio: 'inherit' })
}

interface AppState {
  speakPhase?: string
  status?: { realMicLabel?: string | null; systemMicLabel?: string | null; listening?: boolean }
  /** S33-4b: 再生カウンタはmainのネイティブ再生の観測値(旧workletPushed→playerChunksOut) */
  flow?: { underruns: number; rebuffers: number; playerChunksOut: number; playedFrames: number }
}

let appState: AppState | null = null
let lastMicGapAt = 0
let underrunsAtLastGap = 0

function watch(deviceName: string, label: string, isOutput: boolean, voicedRms = 0.004): void {
  const detector = new GapDetector({ voicedRms, gapMinMs: 120, gapMaxMs: 2000 })
  const child = spawn(monitorBin, [deviceName, '100'], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.on('data', (d: Buffer) => out(`[${label}] ${String(d).trim()}`))
  child.on('exit', (code) => out(`[${label}] monitor exited (${code})`))
  const rl = createInterface({ input: child.stdout! })
  rl.on('line', (line) => {
    const sp = line.indexOf(' ')
    if (sp <= 0) return
    const t = Number(line.slice(0, sp))
    const rms = Number(line.slice(sp + 1))
    if (!Number.isFinite(t) || !Number.isFinite(rms)) return
    const ev = detector.observe(t, rms)
    if (!ev) return
    if (ev.type === 'speech-start') out(`[${label}] ${rel(t)} ▶ 音声開始`)
    if (ev.type === 'speech-end') out(`[${label}] ${rel(t)} ■ 発話終了`)
    if (ev.type === 'gap') {
      if (!isOutput) {
        lastMicGapAt = ev.atMs
        out(`[${label}] ${rel(t)} ⚠ マイク入力に${ev.gapMs}msの穴(累計${detector.gaps})`)
        return
      }
      const underruns = appState?.flow?.underruns ?? 0
      const cause = diagnoseOutputGap(ev.atMs - lastMicGapAt < 1500, underruns > underrunsAtLastGap)
      underrunsAtLastGap = underruns
      out(`[${label}] ${rel(t)} ⚠ 送出音声に${ev.gapMs}msの穴(累計${detector.gaps}) → 診断: ${GAP_CAUSE_LABEL[cause]}`)
    }
  })
}

function pollAppState(): void {
  let lastLine = ''
  setInterval(async () => {
    try {
      const res = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(500) })
      appState = (await res.json()) as AppState
      const f = appState.flow
      const line = `phase=${appState.speakPhase} playerOut=${f?.playerChunksOut} played=${f?.playedFrames} underrun=${f?.underruns} rebuf=${f?.rebuffers}`
      if (line !== lastLine) {
        lastLine = line
        out(`[app ] ${rel(Date.now())} ${line}`)
      }
    } catch {
      if (appState !== null) out('[app ] 本体の観測口(/state)が応答しません(JIDO_DEBUG=1で起動していますか?)')
      appState = null
    }
  }, 1000)
}

function partnerLoop(): void {
  out('---- 1行入力してEnterで say(Kyoko) がシステム出力へ発話します(擬似会議相手) ----')
  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    const text = line.trim()
    if (!text) return
    spawn('/usr/bin/say', ['-v', 'Kyoko', text], { stdio: 'ignore' })
    out(`[say ] ${rel(Date.now())} 発話: ${text}`)
  })
}

async function main(): Promise<void> {
  mkdirSync(logDir, { recursive: true })
  ensureMonitorBuilt()
  out('=== 随伴デバッグアプリ: 発話中の「穴」をホップ別に自動診断します(Ctrl-Cで終了) ===')
  out(`ログ: ${logPath}`)
  watch(virtualMic, 'VMIC', true)

  // 実マイク名: 引数 > 本体/state > 監視なし
  let micName: string | undefined = process.argv[2]
  if (!micName) {
    try {
      const res = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(1000) })
      const s = (await res.json()) as AppState
      micName = s.status?.realMicLabel ?? s.status?.systemMicLabel ?? undefined
    } catch {
      // 本体未起動でも仮想マイク監視だけで動く
    }
  }
  if (micName) {
    out(`[MIC ] 実マイク監視: ${micName}`)
    // 生デバイスはAGC前で小さい(BT系は約-40dB)。境界フラッピングを避けて閾値を下げる
    watch(micName, 'MIC ', false, 0.0012)
  } else {
    out('[MIC ] 実マイク名が未特定のためマイク監視なし(引数で指定可: npm run debug:companion -- "OpenComm2")')
  }
  pollAppState()
  partnerLoop()
}

void main()
