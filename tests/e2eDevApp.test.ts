import type { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DevApp } from '../scripts/e2e/lib/dev-app'

describe('E2E profile isolation before audio injection', () => {
  const profiles: string[] = []
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    for (const dir of profiles.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function setup(): { app: DevApp; profile: string } {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true }))
    const profile = mkdtempSync(join(tmpdir(), 'e2e-profile-test-'))
    profiles.push(profile)
    return { app: new DevApp({ exitCode: null } as ChildProcess), profile }
  }

  it('waits for the asynchronous journal even after debug HTTP is ready', async () => {
    const { app, profile } = setup()
    let ready = false
    const pending = app.waitUntilReady(profile, 1_000).then(() => { ready = true })
    await vi.advanceTimersByTimeAsync(250)
    expect(ready).toBe(false)
    writeFileSync(join(profile, 'process-lifecycle.ndjson'), '{}\n')
    await vi.advanceTimersByTimeAsync(250)
    await pending
    expect(ready).toBe(true)
  })

  it('refuses a ready debug server without evidence in the isolated profile', async () => {
    const { app, profile } = setup()
    const result = app.waitUntilReady(profile, 1_000).catch(error => error)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(await result).toMatchObject({ message: expect.stringContaining('isolation is not confirmed') })
  })
})
