import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  installed: { CFBundleIdentifier: 'com.takutsuzuki.ninjamic', CFBundleVersion: '1', CFBundleShortVersionString: '0.1.0' } as Record<string, unknown> | null,
  installedAfter: { CFBundleIdentifier: 'com.takutsuzuki.ninjamic', CFBundleVersion: '10', CFBundleShortVersionString: '0.1.9' } as Record<string, unknown> | null,
  readError: false,
  diagnosticsError: false,
  dialog: vi.fn(),
  execFile: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => '/fixture-profile' }, dialog: { showMessageBox: harness.dialog } }))
vi.mock('node:child_process', () => ({ execFile: harness.execFile }))
vi.mock('../src/main/paths', () => ({ appRoot: '/fixture-app' }))
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))
vi.mock('node:fs', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs')>(),
  existsSync: (path: string) => path.includes('/Library/Audio/') ? harness.installed !== null : true,
  statSync: () => ({ mode: 0o755 })
}))

import { ensureDrivers } from '../src/main/audioSetup'

const old = () => ({ CFBundleIdentifier: 'com.takutsuzuki.ninjamic', CFBundleVersion: '1', CFBundleShortVersionString: '0.1.0' })
const previous = () => ({ ...old(), CFBundleVersion: '2', CFBundleShortVersionString: '0.1.1' })
const previousRecovery = () => ({ ...old(), CFBundleVersion: '3', CFBundleShortVersionString: '0.1.2' })
const previousFullMixOverwrite = () => ({ ...old(), CFBundleVersion: '4', CFBundleShortVersionString: '0.1.3' })
const previousLastContributorOnly = () => ({ ...old(), CFBundleVersion: '5', CFBundleShortVersionString: '0.1.4' })
const previousDefaultOutputEligible = () => ({ ...old(), CFBundleVersion: '6', CFBundleShortVersionString: '0.1.5' })
const previousLateReaderSilent = () => ({ ...old(), CFBundleVersion: '7', CFBundleShortVersionString: '0.1.6' })
const previousSilentOverflow = () => ({ ...old(), CFBundleVersion: '8', CFBundleShortVersionString: '0.1.7' })
const previousDeviceIoClosedOnWriterExit = () => ({ ...old(), CFBundleVersion: '9', CFBundleShortVersionString: '0.1.8' })
const target = () => ({ ...old(), CFBundleVersion: '10', CFBundleShortVersionString: '0.1.9' })
const future = () => ({ ...old(), CFBundleVersion: '11', CFBundleShortVersionString: '0.1.10' })
const installerCalls = () => harness.execFile.mock.calls.filter(([file]) => file === 'osascript')

describe('S6-1 installed NinjaMic update ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    harness.installed = old()
    harness.installedAfter = target()
    harness.readError = false
    harness.diagnosticsError = false
    harness.dialog.mockReset().mockResolvedValue({ response: 0 })
    harness.execFile.mockReset().mockImplementation((file: string, args: string[], ...rest: unknown[]) => {
      const callback = rest.at(-1) as (error: Error | null, result?: { stdout: string; stderr: string }) => void
      const done = (value: unknown) => callback(null, { stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' })
      if (file === '/usr/bin/plutil') {
        if (harness.readError) return callback(new Error('unreadable plist'))
        return done(harness.installed)
      }
      if (file.endsWith('/audio-setup') && args[0] === 'status') return done({
        defaultInput: 'mic', defaultOutput: 'speaker', devices: [
          { uid: 'mic', name: 'Built-in microphone', inputs: 1, outputs: 0 },
          { uid: 'NinjaMic16ch_UID', name: 'NinjaMic 16ch', inputs: 16, outputs: 16 }
        ]
      })
      if (file.endsWith('/ninjamic-diagnostics')) {
        if (harness.diagnosticsError) return callback(new Error('nmws unavailable'))
        const bytes = Buffer.alloc(32)
        bytes.writeUInt32LE(1, 0)
        bytes.writeUInt32LE(32, 4)
        return done({ ok: true, bytesBase64: bytes.toString('base64') })
      }
      if (file === 'osascript') { harness.installed = harness.installedAfter; return done('') }
      callback(new Error(`unexpected command ${file}`))
    })
  })
  afterEach(() => vi.useRealTimers())

  async function run() {
    const result = ensureDrivers(null, 'en')
    await vi.advanceTimersByTimeAsync(21_000)
    return result
  }

  it.each([old(), previous(), previousRecovery(), previousFullMixOverwrite(), previousLastContributorOnly(), previousDefaultOutputEligible(), previousLateReaderSilent(), previousSilentOverflow(), previousDeviceIoClosedOnWriterExit()])('updates known installed tuple $CFBundleShortVersionString only after explicit confirmation', async installed => {
    harness.installed = installed
    const result = await run()
    expect(harness.dialog).toHaveBeenCalledOnce()
    expect(installerCalls()).toHaveLength(1)
    expect(result.issue).toBeUndefined()
    expect(harness.execFile.mock.calls.some(([file]) => file.endsWith('/ninjamic-diagnostics'))).toBe(true)
  })

  it.each([old(), previous(), previousRecovery(), previousFullMixOverwrite(), previousLastContributorOnly(), previousDefaultOutputEligible(), previousLateReaderSilent(), previousSilentOverflow(), previousDeviceIoClosedOnWriterExit()])('Later keeps $CFBundleShortVersionString pending without administrator privileges', async installed => {
    harness.installed = installed
    harness.dialog.mockResolvedValue({ response: 1 })
    const result = await run()
    expect(result.issue?.code).toBe('audio-output-setup')
    expect(installerCalls()).toHaveLength(0)
  })

  it('an already current installation needs no confirmation or reinstall', async () => {
    harness.installed = target()
    const result = await run()
    expect(result.issue).toBeUndefined()
    expect(harness.dialog).not.toHaveBeenCalled()
    expect(installerCalls()).toHaveLength(0)
  })

  it('a current installation arriving during confirmation is verified without reinstall', async () => {
    harness.dialog.mockImplementation(async () => { harness.installed = target(); return { response: 0 } })
    const result = await run()
    expect(result.issue).toBeUndefined()
    expect(harness.dialog).toHaveBeenCalledOnce()
    expect(installerCalls()).toHaveLength(0)
  })

  it.each(['future', 'unknown', 'foreign', 'unreadable'] as const)('does not overwrite %s installed metadata', async kind => {
    harness.installed = kind === 'future' ? future() : kind === 'foreign' ? { ...old(), CFBundleIdentifier: 'someone.else' } : { ...old(), CFBundleVersion: '' }
    harness.readError = kind === 'unreadable'
    const result = await run()
    expect(result.issue?.code).toBe('audio-output-conflict')
    expect(harness.dialog).not.toHaveBeenCalled()
    expect(installerCalls()).toHaveLength(0)
  })

  it('a newer installation arriving while confirmation is open is not downgraded', async () => {
    harness.dialog.mockImplementation(async () => { harness.installed = future(); return { response: 0 } })
    const result = await run()
    expect(result.issue?.code).toBe('audio-output-conflict')
    expect(installerCalls()).toHaveLength(0)
  })

  it.each([old(), previous(), previousRecovery(), previousFullMixOverwrite(), previousLastContributorOnly(), previousDefaultOutputEligible(), previousLateReaderSilent(), previousSilentOverflow(), previousDeviceIoClosedOnWriterExit()])('installer exit zero with stale $CFBundleShortVersionString is not setup success', async installed => {
    harness.installed = installed
    harness.installedAfter = installed
    const result = await run()
    expect(installerCalls()).toHaveLength(1)
    expect(result.issue?.code).toBe('audio-output-setup')
  })

  it('the expected files and a visible device do not hide failed writer diagnostics', async () => {
    harness.diagnosticsError = true
    const result = await run()
    expect(installerCalls()).toHaveLength(1)
    expect(result.issue?.code).toBe('audio-output-setup')
  })
})
