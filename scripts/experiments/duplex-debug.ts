/**
 * 途切れ調査用の対話デバッグハーネス(擬似会話しながらホップ別にギャップを特定する)。
 *
 * - BH16入力(=会議アプリが受け取る最終信号)と実マイクを同時監視し、
 *   発話中の「穴」(120ms〜2sの無音落ち込み)をタイムライン表示する
 * - アプリが JIDO_DEBUG=1 で起動していれば /state の流量カウンタ(underruns等)も併記
 * - stdinに1行書くと say(Kyoko) でシステム出力へ発話=「相手役」(タップ経由でListenに入る)
 *
 * usage: npx tsx scripts/experiments/duplex-debug.ts [実マイク名の部分一致(既定: なし=BH16のみ)]
 */
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

const projectRoot = join(__dirname, '../..')
const binDir = join(projectRoot, 'vendor/bin')
const monitorBin = join(binDir, 'audio-monitor')
const monitorSrc = join(__dirname, 'audio-monitor.swift')

function ensureMonitorBuilt(): void {
  if (!existsSync(binDir)) mkdirSync(binDir, { recursive: true })
  if (!existsSync(monitorBin)) {
    console.log('[build] audio-monitor をコンパイル中…')
    execFileSync('swiftc', ['-O', '-o', monitorBin, monitorSrc], { stdio: 'inherit' })
  }
}

interface GapState {
  label: string
  voicedSince: number | null
  silentSince: number | null
  lastVoicedRms: number
}

const VOICED_RMS = 0.004 // f32スケール。BH16のAI音声/原声ミックスは十分上回る
const GAP_MIN_MS = 120
const GAP_MAX_MS = 2_000
const startAt = Date.now()

function rel(t: number): string {
  return `+${((t - startAt) / 1000).toFixed(1)}s`
}

function watch(deviceName: string, label: string): void {
  const child = spawn(monitorBin, [deviceName, '100'], { stdio: ['ignore', 'pipe', 'pipe'] })
  child.stderr.on('data', (d: Buffer) => console.log(`[${label}] ${String(d).trim()}`))
  const st: GapState = { label, voicedSince: null, silentSince: null, lastVoicedRms: 0 }
  const rl = createInterface({ input: child.stdout })
  rl.on('line', (line) => {
    const [tStr, rmsStr] = line.split(' ')
    const t = Number(tStr)
    const rms = Number(rmsStr)
    if (!Number.isFinite(t) || !Number.isFinite(rms)) return
    const voiced = rms >= VOICED_RMS
    if (voiced) {
      if (st.silentSince !== null && st.voicedSince !== null) {
        const gap = t - st.silentSince
        if (gap >= GAP_MIN_MS && gap <= GAP_MAX_MS) {
          console.log(
            `[${label}] ${rel(t)} ⚠ ${gap}ms の穴(直前RMS ${st.lastVoicedRms.toFixed(3)} → 復帰 ${rms.toFixed(3)})`
          )
        }
      }
      if (st.voicedSince === null) {
        st.voicedSince = t
        console.log(`[${label}] ${rel(t)} ▶ 音声開始 (rms ${rms.toFixed(3)})`)
      }
      st.silentSince = null
      st.lastVoicedRms = rms
    } else if (st.voicedSince !== null && st.silentSince === null) {
      st.silentSince = t
    } else if (st.silentSince !== null && t - st.silentSince > GAP_MAX_MS && st.voicedSince !== null) {
      console.log(`[${label}] ${rel(t)} ■ 発話終了(${((t - st.silentSince) / 1000).toFixed(1)}s無音)`)
      st.voicedSince = null
      st.silentSince = null
    }
  })
  child.on('exit', (code) => console.log(`[${label}] monitor exited (${code})`))
}

async function pollState(): Promise<void> {
  let last = ''
  setInterval(async () => {
    try {
      const res = await fetch('http://127.0.0.1:8299/state', { signal: AbortSignal.timeout(500) })
      const s = (await res.json()) as {
        speakPhase: string
        flow?: { underruns: number; rebuffers: number; workletPushed: number }
      }
      const line = `phase=${s.speakPhase} worklet=${s.flow?.workletPushed} underrun=${s.flow?.underruns} rebuf=${s.flow?.rebuffers}`
      if (line !== last) {
        last = line
        console.log(`[app ] ${rel(Date.now())} ${line}`)
      }
    } catch {
      // アプリ未起動/デバッグ口なしは黙ってスキップ
    }
  }, 1000)
}

function speakLoop(): void {
  console.log('---- 1行入力すると say(Kyoko) がシステム出力へ発話します(相手役) ----')
  const rl = createInterface({ input: process.stdin })
  rl.on('line', (line) => {
    const text = line.trim()
    if (!text) return
    spawn('/usr/bin/say', ['-v', 'Kyoko', text], { stdio: 'ignore' })
    console.log(`[say ] ${rel(Date.now())} 発話: ${text}`)
  })
}

ensureMonitorBuilt()
console.log('=== duplex-debug: 発話中の「穴」をホップ別に検出します(Ctrl-Cで終了) ===')
watch('BlackHole 16ch', 'BH16')
const micName = process.argv[2]
if (micName) watch(micName, 'MIC ')
void pollState()
speakLoop()
