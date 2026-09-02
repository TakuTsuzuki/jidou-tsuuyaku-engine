import { spawn } from 'node:child_process'
import { PCM16_16K_MONO_FORMAT, PCM_FRAME_BYTES } from '@shared/pcm'
import { config } from '../../config'

export interface SystemTapHandle {
  /** audio-tapのAudioUnitが起動し、フレーム取込可能になったことを示す。 */
  ready: Promise<boolean>
  stop(): void
}

export function reframe(
  buf: Buffer,
  carry: Buffer
): { frames: Buffer[]; carry: Buffer } {
  const combined = carry.length === 0 ? buf : Buffer.concat([carry, buf])
  const completeBytes = combined.length - (combined.length % PCM_FRAME_BYTES)
  const frames: Buffer[] = []

  for (let offset = 0; offset < completeBytes; offset += PCM_FRAME_BYTES) {
    frames.push(combined.subarray(offset, offset + PCM_FRAME_BYTES))
  }

  return {
    frames,
    carry: Buffer.from(combined.subarray(completeBytes))
  }
}

/** S6-9改2: 既定出力デバイス変更でヘルパーが自ら終了するときのexitコード(親が追従再起動する) */
export const TAP_EXIT_DEVICE_CHANGED = 3

export function startSystemTap(
  helperPath: string,
  onFrame: (pcm16: Buffer) => void,
  onError: (msg: string) => void
): SystemTapHandle {
  let child: ReturnType<typeof spawn> | null = null
  let stopping = false
  let errorReported = false
  let restartCount = 0
  let restartWindowStart = Date.now()
  let stormMode = false
  let restartTimer: ReturnType<typeof setTimeout> | null = null
  let stabilityTimer: ReturnType<typeof setTimeout> | null = null
  let readySettled = false
  let resolveReady!: (ready: boolean) => void
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = (value) => {
      if (readySettled) return
      readySettled = true
      resolve(value)
    }
  })

  const reportError = (message: string): void => {
    if (errorReported || stopping) return
    errorReported = true
    resolveReady(false)
    onError(message)
  }

  const clearStabilityTimer = (): void => {
    if (stabilityTimer) clearTimeout(stabilityTimer)
    stabilityTimer = null
  }

  const beginStabilityWindow = (): void => {
    clearStabilityTimer()
    stabilityTimer = setTimeout(() => {
      stabilityTimer = null
      if (stopping) return
      restartCount = 0
      restartWindowStart = Date.now()
      if (!stormMode) return
      stormMode = false
      onError('System audio tap recovered after stable operation')
    }, config.systemTap.stableRunMs)
  }

  const scheduleLaunch = (delayMs: number): void => {
    restartTimer = setTimeout(() => {
      restartTimer = null
      launch()
    }, delayMs)
  }

  const launch = (): void => {
    if (stopping) return
    const proc = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    child = proc
    let carry: Buffer = Buffer.alloc(0)
    let formatReady = false
    let frameReady = false
    let pendingStdout: Buffer[] = []
    let stderrCarry = ''

    const ingest = (chunk: Buffer): void => {
      const result = reframe(chunk, carry)
      carry = result.carry
      for (const frame of result.frames) {
        onFrame(frame)
        if (!frameReady) {
          frameReady = true
          resolveReady(true)
        }
      }
    }

    const inspectStatusLine = (line: string): void => {
      if (line.trim().length === 0) return
      try {
        const status: unknown = JSON.parse(line)
        if (
          typeof status === 'object' &&
          status !== null &&
          'ok' in status &&
          status.ok === false
        ) {
          const message = 'error' in status ? String(status.error) : 'System audio tap failed'
          formatReady = false
          pendingStdout = []
          reportError(message)
          proc.kill('SIGTERM')
        } else if (
          typeof status === 'object' &&
          status !== null &&
          'ok' in status &&
          status.ok === true
        ) {
          const receivedFormat = 'format' in status ? String(status.format) : '(missing)'
          if (receivedFormat !== PCM16_16K_MONO_FORMAT) {
            formatReady = false
            pendingStdout = []
            reportError(
              `audio-tap format mismatch: expected ${PCM16_16K_MONO_FORMAT}, received ${receivedFormat}`
            )
            // 不正形式のstdoutを取込口へ流さず、closeイベントから既存の再起動系へ倒す。
            proc.kill('SIGTERM')
            return
          }
          const becameReady = !formatReady
          formatReady = true
          for (const chunk of pendingStdout) ingest(chunk)
          pendingStdout = []
          if (becameReady) beginStabilityWindow()
        }
      } catch {
        reportError(`Invalid audio-tap status: ${line}`)
      }
    }

    proc.stdout!.on('data', (chunk: Buffer) => {
      if (!formatReady) {
        pendingStdout.push(Buffer.from(chunk))
        return
      }
      ingest(chunk)
    })

    proc.stderr!.setEncoding('utf8')
    proc.stderr!.on('data', (chunk: string) => {
      stderrCarry += chunk
      const lines = stderrCarry.split('\n')
      stderrCarry = lines.pop() ?? ''
      for (const line of lines) inspectStatusLine(line)
    })

    proc.on('error', (error) => {
      reportError(`Could not start system audio tap: ${error.message}`)
    })

    proc.on('close', (code, signal) => {
      clearStabilityTimer()
      if (stderrCarry.length > 0) inspectStatusLine(stderrCarry)
      if (stopping) return
      // S6-9改2/R10: ヘルパーの終了は自動再起動で自己回復する。
      // exit 3=既定出力デバイス変更の追従(実地: Shokz再接続後に相手の書き起こしが全滅)。
      // その他の不意の死も再起動で救う。暴走時は打ち切らず、低頻度へ移行する。
      const now = Date.now()
      if (!stormMode && now - restartWindowStart > config.systemTap.restartWindowMs) {
        restartCount = 0
        restartWindowStart = now
      }
      if (!stormMode && restartCount < config.systemTap.maxRestartsPerWindow) {
        restartCount += 1
        if (code !== TAP_EXIT_DEVICE_CHANGED) {
          const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
          console.warn(`[tap] unexpected exit (${reason}); restarting`)
        }
        scheduleLaunch(config.systemTap.restartDelayMs)
      } else {
        const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
        if (!stormMode) {
          stormMode = true
          const backoffSec = Math.round(config.systemTap.stormBackoffMs / 1_000)
          onError(`System audio tap keeps exiting (${reason}); retrying every ${backoffSec} seconds`)
        }
        scheduleLaunch(config.systemTap.stormBackoffMs)
      }
    })
  }

  launch()

  return {
    ready,
    stop(): void {
      if (stopping) return
      stopping = true
      if (restartTimer) clearTimeout(restartTimer)
      restartTimer = null
      clearStabilityTimer()
      child?.stdin?.end()
      child?.kill('SIGTERM')
    }
  }
}
