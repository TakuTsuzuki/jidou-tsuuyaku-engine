/**
 * S14-4: 送出信号(BH16入力=会議アプリが受け取る音)の常駐RMSモニタ。
 * scripts/audio-monitor.swift をヘルパーとして起動し、100ms毎のRMSをコールバックへ流す。
 * 既定デバイスには一切触れない(読み取りのみ、R15)。
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { appRoot } from '../../paths'

const MONITOR_SRC = join(appRoot, 'scripts/audio-monitor.swift')
const MONITOR_BIN = join(appRoot, 'vendor/bin/audio-monitor')

async function ensureHelper(): Promise<void> {
  if (existsSync(MONITOR_BIN) && statSync(MONITOR_BIN).mtimeMs >= statSync(MONITOR_SRC).mtimeMs) {
    return
  }
  await new Promise<void>((resolve, reject) => {
    execFile('swiftc', ['-O', MONITOR_SRC, '-o', MONITOR_BIN], (err) =>
      err ? reject(err) : resolve()
    )
  })
}

export interface SignalMonitorHandle {
  stop(): void
}

/**
 * deviceName(部分一致)の入力RMSを監視する。onSampleは(epochMs, rms[f32スケール])。
 * 起動失敗はonErrorへ(監視は診断用なので本体動作を止めない)。
 */
export async function startSignalMonitor(
  deviceName: string,
  onSample: (atMs: number, rms: number) => void,
  onError?: (message: string) => void
): Promise<SignalMonitorHandle> {
  let child: ChildProcess | null = null
  let stopped = false
  try {
    await ensureHelper()
    const proc = spawn(MONITOR_BIN, [deviceName, '100'], { stdio: ['ignore', 'pipe', 'pipe'] })
    child = proc
    const rl = createInterface({ input: proc.stdout })
    rl.on('line', (line) => {
      const sp = line.indexOf(' ')
      if (sp <= 0) return
      const atMs = Number(line.slice(0, sp))
      const rms = Number(line.slice(sp + 1))
      if (Number.isFinite(atMs) && Number.isFinite(rms)) onSample(atMs, rms)
    })
    proc.on('exit', (code) => {
      if (!stopped && code !== 0) onError?.(`signal monitor exited (${code})`)
    })
    proc.on('error', (err) => onError?.(err.message))
  } catch (err) {
    onError?.((err as Error).message)
  }
  return {
    stop(): void {
      stopped = true
      child?.kill()
      child = null
    }
  }
}
