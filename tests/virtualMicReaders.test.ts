/**
 * S6-14 v2 / AP-95: 経路ヘルスは「仮想マイクを入力として読んでいる他プロセス」だけを数える。
 * 自分の書き込み(出力IO)で device-wide の IsRunningSomewhere が真になっても「読まれている」にしない。
 * helper が input-readers を持たない(旧binary)場合だけ旧判定へ落ちる。
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'

const harness = vi.hoisted(() => ({
  readers: null as null | number,
  running: false,
  calls: [] as string[][],
  execFile: vi.fn()
}))

vi.mock('electron', () => ({ app: { getPath: () => '/tmp' }, dialog: {} }))
vi.mock('node:child_process', () => ({ execFile: harness.execFile }))
vi.mock('../src/main/swiftHelper', () => ({ swiftHelperNeedsBuild: () => false }))

import { isVirtualMicInUse, virtualMicInputReaders } from '../src/main/audioSetup'

const STATUS = {
  defaultOutput: 'BuiltInSpeakerDevice', defaultInput: 'NinjaMic16ch_UID',
  devices: [
    { uid: 'BuiltInMicrophoneDevice', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 },
    { uid: 'NinjaMic16ch_UID', name: 'NinjaMic 16ch', inputs: 1, outputs: 1 }
  ]
}

beforeEach(() => {
  harness.readers = null
  harness.running = false
  harness.calls = []
  harness.execFile.mockReset().mockImplementation(
    (_file: string, args: readonly string[], _options: unknown, callback?: (error: Error | null, result?: unknown) => void) => {
      const done = typeof _options === 'function' ? _options as typeof callback : callback
      harness.calls.push([...args])
      if (args[0] === 'status') return done!(null, { stdout: JSON.stringify(STATUS), stderr: '' })
      if (args[0] === 'input-readers') {
        if (harness.readers === null) return done!(new Error('unknown command input-readers')) // 旧binary
        return done!(null, { stdout: JSON.stringify({ ok: true, readers: harness.readers, pids: [] }), stderr: '' })
      }
      if (args[0] === 'running') return done!(null, { stdout: JSON.stringify({ ok: true, running: harness.running }), stderr: '' })
      done!(new Error(`unexpected ${args.join(' ')}`))
    }
  )
})

describe('S6-14 v2: 仮想マイクの読み手判定', () => {
  it('自分の書き込みで running=true でも、入力の読み手が 0 なら「読まれていない」', async () => {
    harness.readers = 0
    harness.running = true
    expect(await isVirtualMicInUse()).toBe(false)
    const readers = harness.calls.find((call) => call[0] === 'input-readers')!
    expect(readers[1]).toBe('NinjaMic16ch_UID')
    expect(readers[2]).toBe(String(process.pid)) // 自分は除外して数える
  })

  it('入力の読み手が 1 以上なら「読まれている」', async () => {
    harness.readers = 1
    expect(await isVirtualMicInUse()).toBe(true)
    expect(await virtualMicInputReaders()).toBe(1)
  })

  it('helper が input-readers を持たない(旧binary)ときだけ旧判定 running へ落ちる', async () => {
    harness.readers = null
    harness.running = true
    expect(await isVirtualMicInUse()).toBe(true)
    expect(harness.calls.some((call) => call[0] === 'running')).toBe(true)
    harness.running = false
    expect(await isVirtualMicInUse()).toBe(false)
  })
})
