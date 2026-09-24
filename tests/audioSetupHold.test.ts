/**
 * RA-23 / RA-24: `scripts/audio-setup.swift hold` の**実物**を、この端末に導入済みの NinjaMic driver に対して
 * 実行する(監査 2026-09-20: ghost の再実装だけを検査していた)。既定入力・既定出力には一切触れない(CORE-3):
 * リースの取得・更新・返却と、EOF 時の「NinjaMic でなければ復元しない」だけを検査する。
 * driver が無い端末では skip する(理由を出す)。
 */
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const helper = join(process.cwd(), 'vendor/bin/audio-setup')

interface Status { defaultInput: string; canBeDefaultInput: boolean | null; devices: Array<{ uid: string; name: string; inputs: number }> }
const status = (): Status => JSON.parse(execFileSync(helper, ['status'], { encoding: 'utf8', timeout: 10_000 })) as Status
const available = existsSync(helper) && (() => {
  try {
    const s = status()
    return s.devices.some((d) => d.name.includes('NinjaMic')) && typeof s.canBeDefaultInput === 'boolean'
  } catch { return false }
})()

interface Holder { child: ChildProcessWithoutNullStreams; events: Array<Record<string, unknown>>; next(): Promise<Record<string, unknown>>; exit: Promise<number | null> }
const holders: Holder[] = []
const hold = (restoreUID: string): Holder => {
  const child = spawn(helper, ['hold', restoreUID], { stdio: ['pipe', 'pipe', 'pipe'] })
  const events: Array<Record<string, unknown>> = []
  const waiters: Array<(e: Record<string, unknown>) => void> = []
  let buffer = ''
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk
    for (;;) {
      const nl = buffer.indexOf('\n'); if (nl < 0) break
      const line = buffer.slice(0, nl); buffer = buffer.slice(nl + 1)
      const event = JSON.parse(line) as Record<string, unknown>
      events.push(event)
      waiters.shift()?.(event)
    }
  })
  const h: Holder = {
    child, events,
    next: () => new Promise((resolve) => { waiters.push(resolve) }),
    exit: new Promise((resolve) => child.on('close', (code) => resolve(code)))
  }
  holders.push(h)
  return h
}
const timeout = <T>(p: Promise<T>, ms: number, label: string): Promise<T> =>
  Promise.race([p, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out`)), ms))])
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

afterEach(async () => {
  for (const h of holders.splice(0)) {
    if (h.child.exitCode === null) { try { h.child.stdin.write('release\n'); h.child.stdin.end() } catch { /* closed */ } }
    await timeout(h.exit, 5_000, 'holder cleanup').catch(() => h.child.kill('SIGKILL'))
  }
})

describe.skipIf(!available)('RA-23/RA-24 実 helper `audio-setup hold`(導入済み NinjaMic driver)', () => {
  // 端末の driver と既定入力を共有する実機テスト。別プロセス(並行する全体テスト・起動中のアプリ)が
  // リースを持つ、または既定入力を NinjaMic にしている間は、以下の期待値が意味を失うので結果を出さない。
  beforeEach((ctx) => {
    const s = status()
    if (s.canBeDefaultInput === true) ctx.skip('別プロセスが NinjaMic の入力リースを保持中')
    if (s.defaultInput === 'NinjaMic16ch_UID') ctx.skip('既定入力が NinjaMic のまま(別プロセスの通訳区間中)')
  })

  const physicalUID = (): string => {
    const s = status()
    const physical = s.devices.find((d) => d.inputs > 0 && !d.name.includes('NinjaMic') && !d.name.includes('Teams'))
    if (!physical) throw new Error('no physical input device')
    return physical.uid
  }

  it('held → 資格 1、release → released + 資格 0。既定入力は触らない', async () => {
    const before = status()
    expect(before.canBeDefaultInput).toBe(false)
    const h = hold(physicalUID())
    expect((await timeout(h.next(), 5_000, 'held')).event).toBe('held')
    expect(status().canBeDefaultInput).toBe(true)
    h.child.stdin.write('release\n'); h.child.stdin.end()
    expect((await timeout(h.next(), 5_000, 'released')).event).toBe('released')
    expect(await timeout(h.exit, 5_000, 'exit')).toBe(0)
    const after = status()
    expect(after.canBeDefaultInput).toBe(false)
    expect(after.defaultInput).toBe(before.defaultInput)
  }, 20_000)

  it('保持者は renew し続ける: TTL(10 s)を超えても資格 1 のまま(監査: renew 無検査)', async () => {
    const h = hold(physicalUID())
    expect((await timeout(h.next(), 5_000, 'held')).event).toBe('held')
    await sleep(12_500)
    expect(h.child.exitCode).toBeNull()
    expect(status().canBeDefaultInput).toBe(true)
    h.child.stdin.write('release\n'); h.child.stdin.end()
    expect((await timeout(h.next(), 5_000, 'released')).event).toBe('released')
  }, 30_000)

  it('release 無しの EOF: 既定入力が NinjaMic でなければ restore-skipped(not-ninja)で資格を返す(RA-23)', async () => {
    const before = status()
    const h = hold(physicalUID())
    expect((await timeout(h.next(), 5_000, 'held')).event).toBe('held')
    h.child.stdin.end() // main 死亡と同じ: 書込み端が閉じる
    const event = await timeout(h.next(), 6_000, 'eof event')
    expect(event).toMatchObject({ event: 'restore-skipped', reason: 'not-ninja' })
    expect(await timeout(h.exit, 5_000, 'exit')).toBe(0)
    expect(status().canBeDefaultInput).toBe(false)
    expect(status().defaultInput).toBe(before.defaultInput)
  }, 20_000)

  it('リース中の 2 本目の保持者は busy で終わり、1 本目のリースを奪わない(RA-22)', async () => {
    const first = hold(physicalUID())
    expect((await timeout(first.next(), 5_000, 'held')).event).toBe('held')
    const second = hold(physicalUID())
    expect((await timeout(second.next(), 5_000, 'busy')).event).toBe('busy')
    expect(await timeout(second.exit, 5_000, 'second exit')).toBe(2)
    expect(status().canBeDefaultInput).toBe(true)
    first.child.stdin.write('release\n'); first.child.stdin.end()
    expect((await timeout(first.next(), 5_000, 'released')).event).toBe('released')
    expect(status().canBeDefaultInput).toBe(false)
  }, 20_000)
})
