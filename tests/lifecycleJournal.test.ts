import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ProcessLifecycleJournal,
  type ProcessLifecycleBuild
} from '../src/main/lifecycleJournal'
import { readCompositionRoot } from './helpers/compositionRoot'

const build: ProcessLifecycleBuild = Object.freeze({
  appVersion: '0.1.0-test',
  electronVersion: '41.7.1',
  edition: 'commercial'
})

function tempUserData(): string {
  return mkdtempSync(join(tmpdir(), 'jido-lifecycle-journal-'))
}

function readEvents(dir: string): Array<Record<string, unknown>> {
  return readdirSync(dir)
    .filter((name) => /^process-lifecycle(?:\.\d+)?\.ndjson$/u.test(name))
    .sort()
    .flatMap((name) =>
      readFileSync(join(dir, name), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    )
}

describe('S57 content-free process lifecycle journal', () => {
  it('binds every required Electron/main terminal at the composition root', () => {
    const source = readCompositionRoot()
    for (const required of [
      'new ProcessLifecycleJournal',
      '.recordReady()',
      '.recordWindowShown()',
      '.recordExpectedQuit(',
      '.recordRendererGone(',
      ".on('child-process-gone'",
      '.recordChildGone(',
      '.recordUnresponsive()',
      '.recordProcessFault(',
      ".close('clean')"
    ]) {
      expect(source, required).toContain(required)
    }
  })

  it('records only the closed lifecycle schema and never persists error messages, URLs, or secrets', async () => {
    const dir = tempUserData()
    const journal = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 123,
      runId: '11111111-1111-4111-8111-111111111111',
      now: (() => {
        let value = 1_000
        return () => value++
      })()
    })

    void journal.start()
    journal.recordReady()
    journal.recordWindowShown()
    journal.recordRendererGone({ reason: 'crashed', exitCode: 9 })
    journal.recordChildGone({ type: 'GPU', reason: 'oom', exitCode: 137, serviceName: 'SECRET' })
    journal.recordUnresponsive()
    journal.recordProcessFault(
      'uncaughtException',
      new TypeError('sk-live-SECRET transcript body https://private.invalid/path?token=SECRET')
    )
    const secretNamedError = new Error('SECRET spoken text https://private.invalid/')
    secretNamedError.name = 'SECRET_TOKEN_CLASS'
    journal.recordProcessFault('unhandledRejection', secretNamedError)
    journal.recordExpectedQuit('before-quit')
    await journal.close('clean')

    const raw = readdirSync(dir)
      .filter((name) => name.endsWith('.ndjson'))
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n')
    expect(raw).not.toContain('SECRET')
    expect(raw).not.toContain('https://')
    expect(raw).not.toContain('spoken text')
    expect(raw).not.toContain('transcript body')

    const events = readEvents(dir)
    expect(events.map((event) => event.event)).toEqual([
      'run-start',
      'app-ready',
      'window-shown',
      'render-process-gone',
      'child-process-gone',
      'unresponsive',
      'uncaughtException',
      'unhandledRejection',
      'expected-quit',
      'run-closed'
    ])
    expect(events.find((event) => event.event === 'uncaughtException')).toMatchObject({
      errorClass: 'TypeError'
    })
    expect(events.find((event) => event.event === 'unhandledRejection')).toMatchObject({
      errorClass: 'UnknownError'
    })
    expect(events.find((event) => event.event === 'child-process-gone')).toMatchObject({
      processType: 'gpu',
      reason: 'oom',
      exitCode: 137
    })
    expect(statSync(join(dir, 'process-lifecycle.ndjson')).mode & 0o777).toBe(0o600)
    expect(existsSync(join(dir, 'process-lifecycle-active.json'))).toBe(false)
  })

  it('does not copy attacker-controlled fields from a corrupt previous marker', async () => {
    const dir = tempUserData()
    writeFileSync(join(dir, 'process-lifecycle-active.json'), JSON.stringify({
      schemaVersion: '1.0.0',
      runId: '88888888-8888-4888-8888-888888888888',
      pid: 601,
      startedAt: 'SECRET transcript body',
      build: {
        appVersion: 'SECRET_TOKEN',
        electronVersion: '41.7.1',
        edition: 'commercial'
      },
      url: 'https://private.invalid/'
    }))
    const journal = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 602,
      runId: '99999999-9999-4999-8999-999999999999',
      now: () => 8_000
    })
    await journal.start()
    await journal.flush()

    const raw = readFileSync(join(dir, 'process-lifecycle.ndjson'), 'utf8')
    expect(raw).not.toContain('SECRET')
    expect(raw).not.toContain('https://')
    expect(readEvents(dir)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'previous-run-unclean',
        detection: 'invalid-active-marker',
        previousRunId: null
      })
    ]))
  })

  it('detects an unclosed previous run on the next start without storing previous payloads', async () => {
    const dir = tempUserData()
    const first = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 201,
      runId: '22222222-2222-4222-8222-222222222222',
      now: () => 2_000
    })
    await first.start()
    first.recordWindowShown()
    await first.flush()

    const second = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 202,
      runId: '33333333-3333-4333-8333-333333333333',
      now: () => 3_000
    })
    await second.start()
    await second.flush()

    expect(readEvents(dir)).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'previous-run-unclean',
        previousRunId: '22222222-2222-4222-8222-222222222222',
        previousPid: 201,
        detection: 'active-marker-left-behind'
      })
    ]))
  })

  it('a clean close removes the marker so the next run is not misclassified', async () => {
    const dir = tempUserData()
    const first = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 301,
      runId: '44444444-4444-4444-8444-444444444444',
      now: () => 4_000
    })
    await first.start()
    await first.close('clean')

    const second = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 302,
      runId: '55555555-5555-4555-8555-555555555555',
      now: () => 5_000
    })
    await second.start()
    await second.flush()

    expect(readEvents(dir).filter((event) => event.event === 'previous-run-unclean')).toEqual([])
  })

  it('rotates before the active file exceeds its bounded allowance and keeps only one backup', async () => {
    const dir = tempUserData()
    const journal = new ProcessLifecycleJournal({
      userDataPath: dir,
      build,
      pid: 401,
      runId: '66666666-6666-4666-8666-666666666666',
      now: (() => {
        let value = 6_000
        return () => value++
      })(),
      maxFileBytes: 1_024
    })
    await journal.start()
    for (let index = 0; index < 200; index += 1) journal.recordUnresponsive()
    await journal.flush()

    const files = readdirSync(dir).filter((name) => name.startsWith('process-lifecycle') && name.endsWith('.ndjson'))
    expect(files.sort()).toEqual(['process-lifecycle.1.ndjson', 'process-lifecycle.ndjson'])
    for (const name of files) {
      expect(Buffer.byteLength(readFileSync(join(dir, name), 'utf8'))).toBeLessThanOrEqual(1_024)
      expect(statSync(join(dir, name)).mode & 0o777).toBe(0o600)
    }
  })

  it('filesystem failures stay effect-zero and never become a new process crash', async () => {
    const journal = new ProcessLifecycleJournal({
      userDataPath: '/dev/null/not-a-directory',
      build,
      pid: 501,
      runId: '77777777-7777-4777-8777-777777777777',
      now: () => 7_000
    })

    await expect(journal.start()).resolves.toBeUndefined()
    expect(() => journal.recordReady()).not.toThrow()
    await expect(journal.close('clean')).resolves.toBeUndefined()
  })
})
