import { spawn } from 'node:child_process'
import { join } from 'node:path'

const helperPath = join(process.cwd(), 'vendor/bin/audio-tap')
const soundPath = '/System/Library/Sounds/Glass.aiff'
const captureDurationMs = 5_000
const startupTimeoutMs = 10_000

function playSound(): Promise<void> {
  return new Promise((resolve, reject) => {
    const player = spawn('afplay', [soundPath], { stdio: 'ignore' })
    player.once('error', reject)
    player.once('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`afplay exited with code ${code ?? 'unknown'}`))
    })
  })
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function main(): Promise<void> {
  const tap = spawn(helperPath, [], { stdio: ['pipe', 'pipe', 'pipe'] })
  const pcmChunks: Buffer[] = []
  let stderrCarry = ''
  let startupSettled = false

  tap.stdout.on('data', (chunk: Buffer) => pcmChunks.push(Buffer.from(chunk)))

  const started = new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      reject(
        new Error(
          'audio-tap startup timed out; a System Audio Recording permission dialog may be waiting'
        )
      )
    }, startupTimeoutMs)

    const settle = (error?: Error): void => {
      if (startupSettled) return
      startupSettled = true
      clearTimeout(timeout)
      if (error) reject(error)
      else resolve()
    }

    tap.once('error', (error) => settle(error))
    tap.once('close', (code, signal) => {
      settle(new Error(`audio-tap exited before startup (code=${code}, signal=${signal})`))
    })

    tap.stderr.setEncoding('utf8')
    tap.stderr.on('data', (chunk: string) => {
      stderrCarry += chunk
      const lines = stderrCarry.split('\n')
      stderrCarry = lines.pop() ?? ''
      for (const line of lines) {
        if (line.trim().length === 0) continue
        let status: { ok?: boolean; error?: unknown }
        try {
          status = JSON.parse(line) as { ok?: boolean; error?: unknown }
        } catch {
          settle(new Error(`Invalid audio-tap status: ${line}`))
          continue
        }
        if (status.ok === true) settle()
        else if (status.ok === false) settle(new Error(line))
      }
    })
  })

  try {
    let playbackFailure: Error | undefined
    const playback = (async (): Promise<void> => {
      await delay(500)
      await playSound()
      await delay(250)
      await playSound()
    })().catch((error: unknown) => {
      playbackFailure = error instanceof Error ? error : new Error(String(error))
    })
    await started
    const captureComplete = delay(captureDurationMs)
    await playback
    if (playbackFailure) throw playbackFailure
    await captureComplete

    const pcm = Buffer.concat(pcmChunks)
    let peak = 0
    for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
      peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)))
    }

    if (peak > 0) {
      console.log(`TAP OK (peak=${peak})`)
    } else {
      console.log('TAP SILENT')
      process.exitCode = 1
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  } finally {
    tap.stdin.end()
    tap.kill('SIGTERM')
  }
}

void main()
