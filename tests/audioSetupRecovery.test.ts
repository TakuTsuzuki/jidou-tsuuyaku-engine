import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const harness = vi.hoisted(() => ({
  userData: '',
  setInputAttempts: 0,
  failureMode: 'throw-first' as 'throw-first' | 'verify-first',
  observedDefaultInput: 'NinjaMic16ch_UID',
  execFile: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => harness.userData
  },
  dialog: {}
}))

vi.mock('node:child_process', () => ({
  execFile: harness.execFile
}))

// This suite owns route-journal recovery, not the Swift helper build policy.
// Keep it independent of whether a worktree has populated vendor/bin.
vi.mock('../src/main/swiftHelper', () => ({
  swiftHelperNeedsBuild: () => false
}))

import { interpreterOff } from '../src/main/audioSetup'

const STATUS = {
  defaultOutput: 'BuiltInSpeakerDevice',
  devices: [
    { uid: 'BuiltInMicrophoneDevice', name: 'MacBook Pro Microphone', inputs: 1, outputs: 0 },
    { uid: 'NinjaMic16ch_UID', name: 'NinjaMic 16ch', inputs: 1, outputs: 1 }
  ]
}

describe('S6-11 audio route startup recovery (CORE-3)', () => {
  beforeEach(() => {
    harness.userData = mkdtempSync(join(tmpdir(), 'jido-audio-route-recovery-'))
    harness.setInputAttempts = 0
    harness.failureMode = 'throw-first'
    harness.observedDefaultInput = 'NinjaMic16ch_UID'
    harness.execFile.mockReset().mockImplementation(
      // S6-15: 実装は全 helper 実行へ options(期限)を渡すので、callback は第 4 引数で届く
      (_file: string, args: readonly string[], ...rest: unknown[]) => {
        const callback = rest.at(-1) as (error: Error | null, result?: unknown) => void
        if (args[0] === 'status') {
          callback(null, {
            stdout: JSON.stringify({ ...STATUS, defaultInput: harness.observedDefaultInput }),
            stderr: ''
          })
          return
        }
        if (args[0] === 'set-default-input') {
          harness.setInputAttempts++
          if (harness.failureMode === 'throw-first' && harness.setInputAttempts === 1) {
            callback(new Error('CoreAudio temporarily unavailable'))
          } else {
            if (!(harness.failureMode === 'verify-first' && harness.setInputAttempts === 1)) {
              harness.observedDefaultInput = args[1]
            }
            callback(null, { stdout: '{"ok":true}', stderr: '' })
          }
          return
        }
        callback(new Error(`unexpected command: ${args.join(' ')}`))
      }
    )
  })

  afterEach(() => {
    rmSync(harness.userData, { recursive: true, force: true })
  })

  it('復元失敗時はprevious UIDを保持し、次回startup recovery成功後だけjournalを消す', async () => {
    const journal = join(harness.userData, 'audio-state.json')
    writeFileSync(
      journal,
      JSON.stringify({ prevInput: 'BuiltInMicrophoneDevice', realMicName: 'MacBook Pro Microphone' })
    )

    await expect(interpreterOff()).rejects.toThrow('CoreAudio temporarily unavailable')
    expect(existsSync(journal)).toBe(true)

    await expect(interpreterOff()).resolves.toBeUndefined()
    expect(existsSync(journal)).toBe(false)
    expect(harness.setInputAttempts).toBe(2)
  })

  it('helperが成功を返してもdefault inputが変わらなければjournalを保持して再試行する', async () => {
    harness.failureMode = 'verify-first'
    const journal = join(harness.userData, 'audio-state.json')
    writeFileSync(
      journal,
      JSON.stringify({ prevInput: 'BuiltInMicrophoneDevice', realMicName: 'MacBook Pro Microphone' })
    )

    await expect(interpreterOff()).rejects.toThrow(/復元を確認できません/)
    expect(existsSync(journal)).toBe(true)

    await expect(interpreterOff()).resolves.toBeUndefined()
    expect(existsSync(journal)).toBe(false)
    expect(harness.setInputAttempts).toBe(2)
  })
})
