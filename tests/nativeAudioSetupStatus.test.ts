import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

describe.skipIf(process.platform !== 'darwin')('S7-7 native serve-status transport (synthetic device query)', () => {
  let directory: string
  let binary: string
  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'audio-status-native-'))
    binary = join(directory, 'audio-setup-fixture')
    const source = readFileSync(join(__dirname, '../scripts/audio-setup.swift'), 'utf8')
    const snapshotFunction = /func statusJSON\(\) -> \[String: Any\] \{[\s\S]*?\n\}/
    expect(source.match(snapshotFunction)).not.toBeNull()
    // Only the CoreAudio query is replaced. CLI dispatch, request parsing, stdout and EOF are production code.
    const fixture = source.replace(snapshotFunction, `var fixtureQueries = 0
var fixtureNotified = false
let fixtureLock = NSLock()
func statusJSON() -> [String: Any] {
    fixtureQueries += 1
    if fixtureQueries == 1 {
        CFRunLoopPerformBlock(CFRunLoopGetMain(), CFRunLoopMode.defaultMode.rawValue) {
            fixtureLock.lock()
            fixtureNotified = true
            fixtureLock.unlock()
        }
        CFRunLoopWakeUp(CFRunLoopGetMain())
    }
    fixtureLock.lock()
    let output = fixtureNotified ? "notified" : "fixture-output"
    fixtureLock.unlock()
    return ["devices": [], "defaultOutput": output, "defaultInput": "fixture-\\(fixtureQueries)"]
}`)
    const path = join(directory, 'fixture.swift')
    writeFileSync(path, fixture)
    execFileSync('/usr/bin/swiftc', ['-O', path, '-o', binary], { timeout: 45_000, encoding: 'utf8' })
  }, 50_000)
  afterAll(() => { if (directory) rmSync(directory, { recursive: true, force: true }) })

  it('evaluates each request separately and exits cleanly on stdin EOF', () => {
    const run = spawnSync(binary, ['serve-status'], {
      input: '{"id":"a"}\n{"id":"b"}\n', encoding: 'utf8', timeout: 3_000
    })
    expect({ status: run.status, signal: run.signal, error: run.error?.message, stderr: run.stderr })
      .toEqual({ status: 0, signal: null, error: undefined, stderr: '' })
    const rows = run.stdout.trim().split('\n').map((line) => JSON.parse(line))
    expect(rows.map((row) => [row.id, row.status.defaultInput])).toEqual([
      ['a', 'fixture-1'], ['b', 'fixture-2']
    ])
  })

  it('flushes a response while stdin remains open', async () => {
    const child = spawn(binary, ['serve-status'])
    try {
      const line = new Promise<string>((resolve, reject) => {
        let buffer = ''
        const timer = setTimeout(() => reject(new Error('response did not flush before EOF')), 3_000)
        child.stdout.setEncoding('utf8')
        child.stdout.on('data', (chunk) => {
          buffer += chunk
          if (buffer.includes('\n')) { clearTimeout(timer); resolve(buffer.split('\n')[0]) }
        })
        child.on('error', (error) => { clearTimeout(timer); reject(error) })
        child.on('exit', () => { clearTimeout(timer); reject(new Error('unexpected early exit')) })
      })
      child.stdin.write('{"id":"live"}\n')
      expect(JSON.parse(await line).id).toBe('live')
      expect(child.stdin.writableEnded).toBe(false)
    } finally {
      child.stdin.destroy()
      child.kill('SIGKILL')
    }
  })

  it.each(['not-json', '{"id":1}', '{}'])('rejects invalid request %s without querying devices', (input) => {
    const run = spawnSync(binary, ['serve-status'], { input: input + '\n', encoding: 'utf8', timeout: 3_000 })
    expect(run.status, JSON.stringify({ error: run.error?.message, signal: run.signal, stderr: run.stderr })).toBe(1)
    expect(JSON.parse(run.stdout)).toEqual({ error: 'invalid status request' })
  })

  it('services main-run-loop notifications between requests while stdin stays open', async () => {
    const child = spawn(binary, ['serve-status'])
    const lines = createInterface({ input: child.stdout })
    const iterator = lines[Symbol.asyncIterator]()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3_000)
    try {
      let notified = false
      for (let i = 0; i < 20; i++) {
        child.stdin.write(JSON.stringify({ id: String(i) }) + '\n')
        const line = await iterator.next()
        if (line.done) throw new Error('observer ended before notification')
        if (JSON.parse(line.value).status.defaultOutput === 'notified') { notified = true; break }
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(notified).toBe(true)
    } finally {
      clearTimeout(timer)
      lines.close()
      child.stdin.destroy()
      child.kill('SIGKILL')
    }
  })
})
