import { spawn } from 'node:child_process'
import { PCM16_16K_MONO_FORMAT, PCM_FRAME_BYTES } from '@shared/pcm'
import { config } from '../../config'
import { AudioFrameTimeline, type AudioFrameTiming } from '../../audio/frameTimeline'

// CaptureTapLifecycle.restart() replaces the whole handle, so the generation owner
// must outlive one startSystemTap() call. Otherwise every replacement starts at 1
// and the AEC correctly rejects its discontinuous sequence as stale.
let systemTapStreamGeneration = 0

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

export function startSystemTap(
  helperPath: string,
  onFrame: (pcm16: Buffer, timing: AudioFrameTiming) => void,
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
    let firstFrameTimer: ReturnType<typeof setTimeout> | null = null
    let pendingStdout: Buffer[] = []
    let stderrCarry = ''
    const timeline = new AudioFrameTimeline(() => ++systemTapStreamGeneration)

    const clearFirstFrameTimer = (): void => {
      if (firstFrameTimer) clearTimeout(firstFrameTimer)
      firstFrameTimer = null
    }

    const requireFirstFrame = (): void => {
      if (frameReady || firstFrameTimer || stopping) return
      firstFrameTimer = setTimeout(() => {
        firstFrameTimer = null
        if (frameReady || stopping) return
        reportError('System audio tap started but produced no PCM frame')
        proc.kill('SIGTERM')
      }, config.systemTap.firstFrameTimeoutMs)
    }

    const ingest = (chunk: Buffer): void => {
      // L-A7: 停止の判定は取込口の共通入口で行う。形式通知より前に保留した出力も、stop 後に通知が来れば
      // 前の区間の音声なので流さない(Astra 2026-09-30: stdout 側だけの判定を通知処理が迂回していた)
      if (stopping) {
        pendingStdout = []
        return
      }
      const result = reframe(chunk, carry)
      carry = result.carry
      const timings = timeline.stampBurst(result.frames.length)
      for (let index = 0; index < result.frames.length; index += 1) {
        onFrame(result.frames[index], timings[index])
        if (!frameReady) {
          frameReady = true
          clearFirstFrameTimer()
          resolveReady(true)
          beginStabilityWindow()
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
          if (becameReady) requireFirstFrame()
        }
      } catch {
        reportError(`Invalid audio-tap status: ${line}`)
      }
    }

    proc.stdout!.on('data', (chunk: Buffer) => {
      // L-A7(監査 2026-09-29): stop 後にパイプへ残った出力は前の区間の音声。止めた直後に次の区間を始めると
      // そちらへ入っていた。区間の外なので CORE-2 の取りこぼしには当たらない
      if (stopping) return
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
      clearFirstFrameTimer()
      clearStabilityTimer()
      if (stderrCarry.length > 0) inspectStatusLine(stderrCarry)
      if (stopping) return
      // S6-9改2/R10: helperの不意の終了は自動再起動で救う。
      // tap-only aggregateは物理出力変更への追従再起動を必要としない。
      // 暴走時は打ち切らず、低頻度へ移行する。
      const now = Date.now()
      if (!stormMode && now - restartWindowStart > config.systemTap.restartWindowMs) {
        restartCount = 0
        restartWindowStart = now
      }
      if (!stormMode && restartCount < config.systemTap.maxRestartsPerWindow) {
        restartCount += 1
        const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
        console.warn(`[tap] unexpected exit (${reason}); restarting`)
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
