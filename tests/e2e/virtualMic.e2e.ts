import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MicFeed } from '../../src/main/audio/micFeed'
import { PcmPlayer } from '../../src/main/audio/pcmPlayer'
import { runVirtualMicSelfTest, selfTestTonePcm } from '../../src/main/audioSelfTest'
import { config } from '../../src/main/config'

function deviceStatus(root: string) {
  return JSON.parse(execFileSync(join(root, 'vendor/bin/audio-setup'), ['status'], { encoding: 'utf8', timeout: 2_000 })) as {
    defaultInput: string; defaultOutput: string;
    devices: Array<{ name: string; uid: string; inputs: number; outputs: number }>
  }
}

// Opt-in real HAL test. It opens NinjaMic by fixed UID, generates a local tone,
// and stores only counters. It never opens a physical microphone or an API.
test('S6-7 multiple NinjaMic readers permit repeated writer handoff and receive the tone', async () => {
  const root = process.cwd()
  const directory = join(root, 'test-results/virtual-mic')
  mkdirSync(directory, { recursive: true })
  const status = () => deviceStatus(root)
  const before = status()
  const device = before.devices.find(item => item.uid === 'NinjaMic16ch_UID')
  expect(device, 'NinjaMic must be installed; absence is not a passing hardware test').toBeTruthy()
  const deviceUidForName = (name: string) => name === device!.name ? device!.uid : null
  const errors: string[] = []
  const observations = [{ ready: false, frames: 0, peak: 0 }, { ready: false, frames: 0, peak: 0 }]
  const readers = observations.map(observation => new MicFeed({
    helperPath: join(root, 'vendor/bin/audio-feed'), deviceUidForName,
    onReady: () => { observation.ready = true },
    onError: message => errors.push(message),
    onFrame: frame => {
      observation.frames++
      for (const sample of new Int16Array(frame)) observation.peak = Math.max(observation.peak, Math.abs(sample))
    }
  }))
  const results: string[] = []
  try {
    for (const reader of readers) reader.start(device!.name)
    await expect.poll(() => errors.length ? errors : observations.map(item => item.ready), {
      message: 'both independent readers must deliver actual PCM', timeout: 5_000
    }).toEqual([true, true])
    expect(observations.every(item => item.frames > 0 && item.peak <= config.virtualMic.selfTest.peakThreshold),
      'readers must receive a silent baseline before the test tone').toBe(true)
    // Keep readers alive while the production self-test opens a third reader
    // and successive writers. HAL full-mix diagnostics are not per-app ownership
    // evidence; actual PCM at both independent inputs is the acceptance condition.
    for (let iteration = 0; iteration < 3; iteration++) {
      for (const observation of observations) observation.peak = 0
      const result = await runVirtualMicSelfTest({
        deviceStatus: async () => status(), virtualMicCandidates: [device!.name],
        createFeed: handlers => new MicFeed({ helperPath: join(root, 'vendor/bin/audio-feed'), deviceUidForName, outputRate: 16_000, chunkFrames: 800, ...handlers,
          onError: message => { errors.push(`self-test input: ${message}`); handlers.onError(message) }
        }),
        createPlayer: handlers => new PcmPlayer({ helperPath: join(root, 'vendor/bin/audio-play'), deviceUidForName, inputRate: 24_000, prerollMs: 0, ...handlers,
          onError: message => { errors.push(`self-test output: ${message}`); handlers.onError(message) },
          onExit: info => { errors.push(`self-test output exit: ${info.reason}`); handlers.onExit(info) }
        }),
        ...config.virtualMic.selfTest
      })
      results.push(result)
      expect(result, `tone readback after writer handoff ${iteration}`).toBe('ok')
      expect(observations.every(item => item.peak > config.virtualMic.selfTest.peakThreshold), 'both external readers receive the real test tone').toBe(true)
      expect(errors).toEqual([])
    }
  } finally {
    for (const reader of readers) reader.stop()
    const after = status()
    writeFileSync(join(directory, 'loopback.json'), JSON.stringify({ before, after, observations, errors, results }, null, 2))
    expect(after.defaultInput).toBe(before.defaultInput)
    expect(after.defaultOutput).toBe(before.defaultOutput)
  }
})

test('S33-4b NinjaMic raw 35-second burst drains every frame and delivers the tail tone', async () => {
  test.setTimeout(60_000)
  const root = process.cwd()
  const directory = join(root, 'test-results/virtual-mic')
  mkdirSync(directory, { recursive: true })
  const before = deviceStatus(root)
  const device = before.devices.find(item => item.uid === 'NinjaMic16ch_UID' && item.inputs > 0 && item.outputs > 0)
  expect(device, 'NinjaMic is required; this test never falls back to physical audio').toBeTruthy()
  const deviceUidForName = (name: string) => name === device!.name ? device!.uid : null
  const feedPath = join(root, 'vendor/bin/audio-feed')
  const playerPath = join(root, 'vendor/bin/audio-play')
  const inputRate = 24_000
  const captureRate = 16_000
  const totalFrames = inputRate * 35
  // The last second differs from the prefix, so hearing only the beginning
  // cannot satisfy this test. PCM stays in memory and is never written to disk.
  const pcm = Buffer.from(selfTestTonePcm(inputRate, 35_000))
  for (let frame = inputRate * 34; frame < totalFrames; frame++) {
    pcm.writeInt16LE(Math.round(0.3 * 32_767 * Math.sin(2 * Math.PI * 880 * frame / inputRate)), frame * 2)
  }
  const observation = {
    inputFrames: 0, baselinePeak: 0, firstWriteInputFrame: 0,
    firstTailInputFrame: null as number | null, tailWindows: 0, tailAmplitude: 0,
    acceptedFrames: 0, backpressureEvents: 0, writableEvents: 0,
    playerReady: false, eof: false, drained: null as null | { playedFrames: number; ninjaMicWrite?: unknown },
    errors: [] as string[], forcedCleanupPids: [] as number[]
  }
  let resolveComplete!: () => void
  let rejectComplete!: (error: Error) => void
  const complete = new Promise<void>((resolve, reject) => { resolveComplete = resolve; rejectComplete = reject })
  const fail = (message: string) => { observation.errors.push(message); rejectComplete(new Error(message)) }
  const finish = () => {
    if (observation.drained && observation.tailWindows >= 10) resolveComplete()
  }
  const pump = () => {
    if (!observation.playerReady || observation.eof || observation.errors.length) return
    if (observation.acceptedFrames === 0) observation.firstWriteInputFrame = observation.inputFrames
    while (observation.acceptedFrames < totalFrames) {
      const endFrame = Math.min(totalFrames, observation.acceptedFrames + 4_800)
      const result = player.write(pcm.subarray(observation.acceptedFrames * 2, endFrame * 2))
      if (result.kind === 'closed') { fail('player closed before accepting all 35 seconds'); return }
      if (result.kind === 'backpressure') { observation.backpressureEvents++; return }
      observation.acceptedFrames = endFrame
      if (result.backpressured) {
        observation.backpressureEvents++
        if (endFrame < totalFrames) return
      }
    }
    observation.eof = true
    player.end()
  }
  const player = new PcmPlayer({
    helperPath: playerPath, deviceUidForName, inputRate, prerollMs: 0,
    // Exercise the production default; explicitly opting into fixed transport
    // would test a different ring and a different admission protocol.
    onReady: () => { observation.playerReady = true; pump() },
    onWritable: () => { observation.writableEvents++; pump() },
    onDrained: info => { observation.drained = info; finish() },
    onError: message => fail(`output: ${message}`),
    onExit: info => fail(`output exited before drain: ${info.reason}`)
  })
  const reader = new MicFeed({
    helperPath: feedPath, deviceUidForName, outputRate: captureRate, chunkFrames: 800,
    onReady: () => player.start(device!.name),
    onError: message => fail(`input: ${message}`),
    onExit: info => fail(`input exited: ${info.reason}`),
    onFrame: frame => {
      const samples = new Int16Array(frame)
      let sine = 0, cosine = 0
      for (let i = 0; i < samples.length; i++) {
        if (!observation.playerReady) observation.baselinePeak = Math.max(observation.baselinePeak, Math.abs(samples[i]))
        const phase = 2 * Math.PI * 880 * i / captureRate
        sine += samples[i] * Math.sin(phase)
        cosine += samples[i] * Math.cos(phase)
      }
      // A 50 ms window contains whole 440/880 Hz periods. Quadrature at
      // 880 Hz rejects the prefix and is independent of capture phase.
      const amplitude = 2 * Math.hypot(sine, cosine) / samples.length
      observation.tailAmplitude = Math.max(observation.tailAmplitude, amplitude)
      if (amplitude > config.virtualMic.selfTest.peakThreshold) {
        observation.firstTailInputFrame ??= observation.inputFrames
        observation.tailWindows++
      }
      observation.inputFrames += samples.length
      finish()
    }
  })
  // Check only this worker's direct children and exact helper executables.
  // No unrelated application or CoreAudio process is eligible for cleanup.
  const ownHelperPids = (): number[] => {
    let pids: string
    try { pids = execFileSync('/usr/bin/pgrep', ['-P', String(process.pid)], { encoding: 'utf8', timeout: 1_000 }) }
    catch (error) { if ((error as { status?: number }).status === 1) return []; throw error }
    return pids.trim().split(/\s+/).map(Number).filter(pid => {
      try {
        const executable = execFileSync('/bin/ps', ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', timeout: 1_000 }).trim()
        return executable === feedPath || executable === playerPath
      } catch { return false } // The child may have exited since pgrep.
    })
  }
  // Leave time within the 60-second test limit for helper exit and default checks.
  const deadline = setTimeout(() => fail('35-second burst exceeded its 50-second completion deadline'), 50_000)
  try {
    reader.start(device!.name)
    await complete
    expect(observation.errors).toEqual([])
    expect(observation.baselinePeak).toBeLessThanOrEqual(config.virtualMic.selfTest.peakThreshold)
    expect(observation.backpressureEvents).toBeGreaterThan(0)
    expect(observation.writableEvents).toBeGreaterThan(0)
    expect(observation.acceptedFrames).toBe(totalFrames)
    expect(observation.eof).toBe(true)
    expect(observation.drained?.playedFrames).toBe(totalFrames)
    expect(observation.drained?.ninjaMicWrite, 'raw drain is not an nmwr receipt').toBeUndefined()
    expect(observation.tailWindows).toBeGreaterThanOrEqual(10)
    expect(observation.firstTailInputFrame! - observation.firstWriteInputFrame,
      'the final tone must follow the long prefix at the input, not replace it after overflow').toBeGreaterThanOrEqual(33 * captureRate)
  } finally {
    clearTimeout(deadline)
    player.abort()
    reader.stop()
    try {
      await expect.poll(ownHelperPids, { message: 'owned audio helpers must exit after cleanup', timeout: 2_000 }).toEqual([])
    } catch (error) {
      observation.forcedCleanupPids = ownHelperPids()
      for (const pid of observation.forcedCleanupPids) {
        try { process.kill(pid, 'SIGKILL') } catch { /* already exited */ }
      }
      await expect.poll(ownHelperPids, { timeout: 1_000 }).toEqual([])
      throw error
    } finally {
      const after = deviceStatus(root)
      writeFileSync(join(directory, 'raw-35-second-burst.json'), JSON.stringify({ before, after, observation }, null, 2))
      expect(after.defaultInput).toBe(before.defaultInput)
      expect(after.defaultOutput).toBe(before.defaultOutput)
    }
  }
})
