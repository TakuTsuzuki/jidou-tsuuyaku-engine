import { expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MicFeed } from '../../src/main/audio/micFeed'
import { PcmPlayer } from '../../src/main/audio/pcmPlayer'
import { runVirtualMicSelfTest } from '../../src/main/audioSelfTest'
import { config } from '../../src/main/config'
import { decodeNinjaMicWriterDiagnosticsV1 } from '../../src/main/audio/NinjaMicWriterDiagnostics'

// Opt-in real HAL test. It opens NinjaMic by fixed UID, generates a local tone,
// and stores only counters. It never opens a physical microphone or an API.
test('S6-7 multiple NinjaMic readers permit repeated writer handoff and receive the tone', async () => {
  const root = process.cwd()
  const directory = join(root, 'test-results/virtual-mic')
  mkdirSync(directory, { recursive: true })
  const status = () => JSON.parse(execFileSync(join(root, 'vendor/bin/audio-setup'), ['status'], { encoding: 'utf8' })) as {
    defaultInput: string; defaultOutput: string;
    devices: Array<{ name: string; uid: string; inputs: number; outputs: number }>
  }
  const before = status()
  const device = before.devices.find(item => item.uid === 'NinjaMic16ch_UID')
  expect(device, 'NinjaMic must be installed; absence is not a passing hardware test').toBeTruthy()
  const deviceUidForName = (name: string) => name === device!.name ? device!.uid : null
  const errors: string[] = []
  const ownership: Array<{ stage: string; phase: string; ownerClientId: number; ownerProcessId: number; frames: string }> = []
  const observeOwnership = (stage: string) => {
    const envelope = JSON.parse(execFileSync(join(root, 'vendor/bin/ninjamic-diagnostics'), ['NinjaMic16ch_UID'], { encoding: 'utf8' }))
    expect(envelope.ok).toBe(true)
    const state = decodeNinjaMicWriterDiagnosticsV1(Buffer.from(envelope.bytesBase64, 'base64'))
    ownership.push({ stage, phase: state.phase, ownerClientId: state.ownerClientId, ownerProcessId: state.ownerProcessId, frames: String(state.committedFrameCounter) })
    return state.phase
  }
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
    expect(observeOwnership('readers-only'), 'input readers must not acquire the output writer').toBe('Vacant')
    // Keep readers alive while the production self-test opens a third reader
    // and successive writers. A reader must never capture writer ownership.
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
    writeFileSync(join(directory, 'loopback.json'), JSON.stringify({ before, after, observations, ownership, errors, results }, null, 2))
    expect(after.defaultInput).toBe(before.defaultInput)
    expect(after.defaultOutput).toBe(before.defaultOutput)
  }
})
