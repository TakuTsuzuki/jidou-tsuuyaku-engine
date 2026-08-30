import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  binariesExist: true,
  execFile: vi.fn(),
  readFileSync: vi.fn(),
  spawn: vi.fn(),
  statSync: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/tmp/jido-packaged-swift-helper-test'
  },
  dialog: {}
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    existsSync: vi.fn(() => harness.binariesExist),
    mkdirSync: vi.fn(),
    readFileSync: harness.readFileSync,
    statSync: harness.statSync
  }
})

vi.mock('node:child_process', () => ({
  execFile: harness.execFile,
  spawn: harness.spawn
}))

import { audioStatus } from '../src/main/audioSetup'
import { startPttListener, type PttHandlers } from '../src/main/hotkeys'
import { probeAppleFm } from '../src/main/pipeline/appleFm'
import { probeApplePairReadiness } from '../src/main/pipeline/translate/appleMt'
import { probeAppleVoice } from '../src/main/pipeline/tts/appleTts'

const handlers: PttHandlers = {
  down: vi.fn(),
  up: vi.fn(),
  hold: vi.fn(),
  combo: vi.fn()
}

const appleBase = {
  helperSrc: '/fixtures/scripts/llm-apple.swift',
  helperBin: '/fixtures/vendor/bin/llm-apple',
  label: 'packaged-helper-test',
  isPackaged: true
}

function swiftcCalls(): unknown[][] {
  return harness.execFile.mock.calls.filter(([file]) => file === 'swiftc')
}

const lineageIds = [
  'fn-listener', 'audio-setup', 'llm-apple', 'translate-apple', 'tts-apple'
] as const

function lineageId(path: string): typeof lineageIds[number] {
  const id = lineageIds.find((candidate) => path.includes(candidate))
  if (!id) throw new Error(`unknown lineage fixture path: ${path}`)
  return id
}

const sha256 = (bytes: Buffer): string =>
  createHash('sha256').update(bytes).digest('hex')

const fixtureBytes = (kind: 'source' | 'binary', id: string): Buffer => {
  const source = Buffer.from(`source:${id}`)
  return kind === 'source'
    ? source
    : Buffer.from(`binary:${id}\0${sha256(source)}\0behavior:${id}`)
}

function installSuccessfulExecMock(): void {
  harness.execFile.mockImplementation(
    (file: string, args: readonly string[], optionsOrCallback: unknown, maybeCallback?: unknown) => {
      const callback = (typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : maybeCallback) as (error: Error | null, output?: unknown) => void
      if (file === 'swiftc') {
        callback(null, { stdout: '', stderr: '' })
      } else if (args[0] === 'status') {
        callback(null, {
          stdout: JSON.stringify({ defaultInput: 'mic', defaultOutput: 'speaker', devices: [] }),
          stderr: ''
        })
      } else if (args[0] === 'probe' && file.includes('fm')) {
        callback(null, JSON.stringify({ available: true }))
      } else if (args[0] === 'probe' && file.includes('mt')) {
        callback(null, JSON.stringify({ available: true, pairs: { 'zh-Hans:ja': 'installed' } }))
      } else if (args[0] === 'probe' && file.includes('tts')) {
        callback(null, JSON.stringify({
          available: true,
          voices: {
            'zh-CN-T133-packaged': { id: 'voice', name: 'Voice', quality: 'default' },
            'zh-CN-T133-dev': { id: 'voice', name: 'Voice', quality: 'default' }
          }
        }))
      } else {
        callback(null, '')
      }
      return {} as never
    }
  )
}

function installFailingCompilerMock(): void {
  harness.execFile.mockImplementation(
    (file: string, _args: readonly string[], optionsOrCallback: unknown, maybeCallback?: unknown) => {
      const callback = (typeof optionsOrCallback === 'function'
        ? optionsOrCallback
        : maybeCallback) as (error: Error | null, output?: unknown) => void
      callback(new Error(file === 'swiftc' ? 'swiftc must not run' : 'unexpected helper execution'))
      return {} as never
    }
  )
}

async function exerciseAllFive(isPackaged: boolean): Promise<{
  stopPtt: () => void
  pttStatus: ReturnType<typeof vi.fn>
}> {
  const pttStatus = vi.fn()
  const stopPtt = startPttListener('fn', handlers, pttStatus, vi.fn(), {
    isPackaged,
    helperSrc: '/fixtures/scripts/fn-listener.swift',
    helperBin: '/fixtures/vendor/bin/fn-listener'
  })
  await audioStatus({
    isPackaged,
    helperSrc: '/fixtures/scripts/audio-setup.swift',
    helperBin: '/fixtures/vendor/bin/audio-setup'
  })
  await probeAppleFm({
    ...appleBase,
    isPackaged,
    helperSrc: '/fixtures/scripts/llm-apple.swift',
    helperBin: '/fixtures/vendor/bin/llm-apple',
    maxPromptChars: 6_000,
    defaultMaxTokens: 700,
    idleShutdownMs: 90_000,
    inactivityTimeoutMs: 3_000,
    temperature: 0.3
  }, true)
  await probeApplePairReadiness({
    ...appleBase,
    isPackaged,
    helperSrc: '/fixtures/scripts/translate-apple.swift',
    helperBin: '/fixtures/vendor/bin/translate-apple',
    languages: { zh: 'zh-Hans', ja: 'ja' },
    requestTimeoutMs: 3_000,
    idleShutdownMs: 90_000
  }, 'zh', 'ja', { force: true })
  await probeAppleVoice({
    ...appleBase,
    isPackaged,
    helperSrc: '/fixtures/scripts/tts-apple.swift',
    helperBin: '/fixtures/vendor/bin/tts-apple',
    locales: { zh: `zh-CN-T133-${isPackaged ? 'packaged' : 'dev'}` },
    requestTimeoutMs: 3_000,
    idleShutdownMs: 90_000
  }, 'zh')
  return { stopPtt, pttStatus }
}

describe('T133 packaged Swift helper closure (CORE-0/P23)', () => {
  beforeEach(() => {
    harness.binariesExist = true
    harness.execFile.mockReset()
    harness.readFileSync.mockReset().mockImplementation((pathValue: unknown, encoding?: unknown) => {
      const path = String(pathValue)
      const id = lineageId(path)
      if (path.endsWith('.build.json')) {
        const value = JSON.stringify({
          schemaVersion: 2,
          artifactId: id,
          sourcePath: `scripts/${id}.swift`,
          sourceSha256: sha256(fixtureBytes('source', id)),
          sourceShaEmbedded: true,
          binaryPath: `vendor/bin/${id}`,
          binarySha256: sha256(fixtureBytes('binary', id)),
          behaviorMarkers: [`behavior:${id}`]
        })
        return encoding === 'utf8' ? value : Buffer.from(value)
      }
      return fixtureBytes(path.endsWith('.swift') ? 'source' : 'binary', id)
    })
    harness.statSync.mockReset().mockImplementation((path: string) => ({
      mode: 0o100755,
      // A newer source forces the development rebuild branch in the legacy code.
      mtimeMs: path.endsWith('.swift') ? 2 : 1
    }))
    harness.spawn.mockReset().mockImplementation(() => {
      const process = new EventEmitter() as EventEmitter & {
        stdout: EventEmitter
        kill: ReturnType<typeof vi.fn>
      }
      process.stdout = new EventEmitter()
      process.kill = vi.fn()
      return process
    })
    installSuccessfulExecMock()
  })

  it('packagedでは5系統ともsourceのmtimeを見ずswiftcを一度も起動しない', async () => {
    const { stopPtt } = await exerciseAllFive(true)
    stopPtt()

    expect(swiftcCalls()).toHaveLength(0)
    expect(harness.statSync.mock.calls.filter(([path]) => String(path).endsWith('.swift')))
      .toHaveLength(0)
  })

  it('packagedでバイナリ欠落ならcompileせず各系統の既存エラー経路へ落ちる', async () => {
    harness.binariesExist = false
    installFailingCompilerMock()
    const pttStatus = vi.fn()
    const stopPtt = startPttListener('fn', handlers, pttStatus, vi.fn(), {
      isPackaged: true,
      helperSrc: '/missing/fn.swift',
      helperBin: '/missing/fn'
    })

    await expect(audioStatus({
      isPackaged: true,
      helperSrc: '/missing/audio.swift',
      helperBin: '/missing/audio'
    })).rejects.toThrow(/packaged.*audio-setup.*missing|not executable/i)
    await expect(probeAppleFm({
      ...appleBase,
      helperSrc: '/missing/fm.swift',
      helperBin: '/missing/fm',
      maxPromptChars: 6_000,
      defaultMaxTokens: 700,
      idleShutdownMs: 90_000,
      inactivityTimeoutMs: 3_000,
      temperature: 0.3
    }, true)).resolves.toMatchObject({ available: false })
    await expect(probeApplePairReadiness({
      ...appleBase,
      helperSrc: '/missing/mt.swift',
      helperBin: '/missing/mt',
      languages: { zh: 'zh-Hans', ja: 'ja' },
      requestTimeoutMs: 3_000,
      idleShutdownMs: 90_000
    }, 'zh', 'ja', { force: true })).resolves.toBe('unknown')
    await expect(probeAppleVoice({
      ...appleBase,
      helperSrc: '/missing/tts.swift',
      helperBin: '/missing/tts',
      locales: { zh: 'zh-CN-T133-missing' },
      requestTimeoutMs: 3_000,
      idleShutdownMs: 90_000
    }, 'zh')).resolves.toBeNull()

    await vi.waitFor(() => expect(pttStatus).toHaveBeenCalledWith(expect.stringContaining('⌥Space')))
    expect(swiftcCalls()).toHaveLength(0)
    expect(harness.execFile).toHaveBeenCalledTimes(0)
    expect(harness.spawn).toHaveBeenCalledTimes(0)
    stopPtt()
  })

  it('devでは5系統とも従来どおりsourceが新しければswiftc再ビルドへ入る', async () => {
    const { stopPtt } = await exerciseAllFive(false)
    stopPtt()

    expect(swiftcCalls()).toHaveLength(5)
    expect(harness.statSync.mock.calls.filter(([path]) => String(path).endsWith('.swift')))
      .toHaveLength(5)
  })
})
