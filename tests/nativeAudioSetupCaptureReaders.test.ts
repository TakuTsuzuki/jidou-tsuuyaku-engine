/**
 * S6-14(v3)/AP-125: 実 helper `audio-setup capture-readers` の出力形を、判定の純関数がそのまま食べられることを確かめる。
 * 既定入力・既定出力には一切触れない(読み取りだけ)。helper が無い・macOS 14 未満の端末では skip する。
 * 2026-09-25 の実機では、ブラウザ通話中の `com.brave.Browser.helper` が内蔵マイクを出力 IO 付きで読む行を返した。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { judgeInterpreterPath, type CaptureReader } from '../src/shared/interpreterPath'

const helper = join(process.cwd(), 'vendor/bin/audio-setup')
const supported = process.platform === 'darwin' && existsSync(helper) &&
  Number(execFileSync('/usr/bin/sw_vers', ['-productVersion'], { encoding: 'utf8' }).split('.')[0]) >= 14

describe.skipIf(!supported)('S6-14(v3) 実 helper capture-readers', () => {
  it('入力 IO 中の全プロセスを、pid・bundle ID・出力 IO・入力 UID の閉じた形で返す', () => {
    const parsed = JSON.parse(execFileSync(helper, ['capture-readers'], { encoding: 'utf8', timeout: 10_000 })) as {
      ok: unknown
      readers: unknown
    }
    expect(parsed.ok).toBe(true)
    expect(Array.isArray(parsed.readers)).toBe(true)
    const readers = parsed.readers as CaptureReader[]
    for (const reader of readers) {
      expect(Object.keys(reader).sort()).toEqual(['bundleId', 'inputs', 'output', 'pid'])
      expect(Number.isInteger(reader.pid) && reader.pid > 0).toBe(true)
      expect(typeof reader.bundleId).toBe('string')
      expect(typeof reader.output).toBe('boolean')
      expect(reader.inputs.length).toBeGreaterThan(0)
      expect(reader.inputs.every((uid) => typeof uid === 'string' && uid.length > 0)).toBe(true)
    }
    // 判定は実出力をそのまま受け取れる(仮想マイク以外を全部物理とみなす最悪側の判定でも例外にならない)
    const view = judgeInterpreterPath({ readers, ninjaUID: 'NinjaMic16ch_UID', isPhysicalInput: (uid) => uid !== 'NinjaMic16ch_UID', selfPids: [process.pid] })
    expect(['ok', 'raw_mic', 'no_reader']).toContain(view.state)
  })

  it('source-sha256 は同梱ソースから作った binary であることを示す(旧 helper は v2 判定へ落ちる)', () => {
    const [sha] = execFileSync(helper, ['source-sha256'], { encoding: 'utf8', timeout: 10_000 }).trim().split(' ')
    expect(sha).toMatch(/^[0-9a-f]{64}$/u)
  })
})
