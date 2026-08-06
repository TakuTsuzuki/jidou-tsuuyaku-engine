import { spawn } from 'node:child_process'
import { PCM_FRAME_BYTES } from '@shared/pcm'

export interface SystemTapHandle {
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
  onFrame: (pcm16: Buffer) => void,
  onError: (msg: string) => void
): SystemTapHandle {
  const child = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
  let carry: Buffer = Buffer.alloc(0)
  let stderrCarry = ''
  let stopping = false
  let errorReported = false

  const reportError = (message: string): void => {
    if (errorReported || stopping) return
    errorReported = true
    onError(message)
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
        reportError(message)
      }
    } catch {
      reportError(`Invalid audio-tap status: ${line}`)
    }
  }

  child.stdout.on('data', (chunk: Buffer) => {
    const result = reframe(chunk, carry)
    carry = result.carry
    for (const frame of result.frames) onFrame(frame)
  })

  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (chunk: string) => {
    stderrCarry += chunk
    const lines = stderrCarry.split('\n')
    stderrCarry = lines.pop() ?? ''
    for (const line of lines) inspectStatusLine(line)
  })

  child.on('error', (error) => {
    reportError(`Could not start system audio tap: ${error.message}`)
  })

  child.on('close', (code, signal) => {
    if (stderrCarry.length > 0) inspectStatusLine(stderrCarry)
    if (!stopping) {
      const reason = signal === null ? `exit code ${code ?? 'unknown'}` : `signal ${signal}`
      reportError(`System audio tap exited unexpectedly (${reason})`)
    }
  })

  return {
    stop(): void {
      if (stopping) return
      stopping = true
      child.stdin.end()
      child.kill('SIGTERM')
    }
  }
}
