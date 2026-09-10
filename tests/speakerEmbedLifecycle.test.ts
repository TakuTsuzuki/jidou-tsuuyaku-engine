import { spawn, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import readline from 'node:readline'
import { afterEach, describe, expect, it } from 'vitest'
import { EmbedClient } from '../src/main/pipeline/diarize/embedClient'

const tempDirs: string[] = []
const fixtureChildren = new Set<ChildProcess>()
const fixturePids = new Set<number>()

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jido-speaker-lifecycle-'))
  tempDirs.push(dir)
  return dir
}

function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('condition timeout')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

function readPids(path: string): number[] {
  try {
    return readFileSync(path, 'utf8')
      .trim()
      .split(/\s+/)
      .map(Number)
      .filter((pid) => Number.isInteger(pid) && pid > 1)
  } catch {
    return []
  }
}

afterEach(async () => {
  // Disposable fixture processes only. Never enumerate or signal product processes.
  for (const child of fixtureChildren) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  for (const pid of fixturePids) {
    if (alive(pid)) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch {}
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 25))
  fixtureChildren.clear()
  fixturePids.clear()
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('S59 speaker embedding helper lifecycle', () => {
  it('startup timeout/retryはSIGTERMを処理しない旧childを残さない', async () => {
    const root = makeTempDir()
    const pidsPath = join(root, 'pids.txt')
    const overlapPath = `${pidsPath}.overlap`
    const helper = join(root, 'ignore-term-no-ready.cjs')
    writeFileSync(
      helper,
      `'use strict'
const { appendFileSync, readFileSync } = require('node:fs')
try {
  const previous = Number(readFileSync(process.argv[2], 'utf8').trim().split(/\\s+/).at(-1))
  if (previous > 1) {
    try { process.kill(previous, 0); appendFileSync(process.argv[2] + '.overlap', String(previous) + '\\n') } catch {}
  }
} catch {}
appendFileSync(process.argv[2], String(process.pid) + '\\n')
process.stdin.resume()
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`
    )

    const client = new EmbedClient({ helper, modelPath: pidsPath, timeoutMs: 300 })
    await expect(client.start()).resolves.toBe(false)
    const pids = readPids(pidsPath)
    pids.forEach((pid) => fixturePids.add(pid))

    expect(pids).toHaveLength(2)
    expect(existsSync(overlapPath)).toBe(false)
    await waitFor(() => pids.every((pid) => !alive(pid)))
  })

  it('workerでnative推論中でも親pipe EOFからhelper全体が有界時間で終了する', async () => {
    const root = makeTempDir()
    const nodePath = join(root, 'node_modules')
    const fakeSherpa = join(nodePath, 'sherpa-onnx-node')
    const startedPath = join(root, 'compute-started')
    const helper = join(root, 'speaker-embed-helper.cjs')
    copyFileSync(join(process.cwd(), 'scripts/speaker-embed-helper.cjs'), helper)
    mkdirSync(fakeSherpa, { recursive: true })
    writeFileSync(
      join(fakeSherpa, 'index.js'),
      `'use strict'
const { writeFileSync } = require('node:fs')
module.exports = { SpeakerEmbeddingExtractor: class {
  constructor() { this.dim = 1 }
  createStream() { return { acceptWaveform() {}, inputFinished() {} } }
  isReady() { return true }
  compute() {
    writeFileSync(process.env.JIDO_TEST_COMPUTE_STARTED_FILE, 'started')
    const until = Date.now() + 10_000
    while (Date.now() < until) {}
    return [1]
  }
} }
`
    )

    const child = spawn(process.execPath, [helper, '/unused/model'], {
      env: {
        ...process.env,
        NODE_PATH: nodePath,
        ELECTRON_RUN_AS_NODE: '1',
        JIDO_TEST_COMPUTE_STARTED_FILE: startedPath
      },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    fixtureChildren.add(child)
    if (child.pid) fixturePids.add(child.pid)
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity })
    const ready = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ready timeout')), 1_000)
      lines.once('line', (line) => {
        clearTimeout(timer)
        resolve(JSON.parse(line) as Record<string, unknown>)
      })
    })
    expect(ready, JSON.stringify(ready)).toMatchObject({ ready: true, dim: 1 })

    child.stdin.write(`${JSON.stringify({ id: 'busy', pcm: Buffer.alloc(3_200).toString('base64') })}\n`)
    await waitFor(() => {
      try {
        return readFileSync(startedPath, 'utf8') === 'started'
      } catch {
        return false
      }
    })
    child.stdin.end()

    await waitFor(() => child.exitCode !== null || child.signalCode !== null, 1_000)
    expect(alive(child.pid ?? -1)).toBe(false)
  })

  it('正常requestは従来どおりembeddingを返し、close後にchildを残さない', async () => {
    const root = makeTempDir()
    const pidPath = join(root, 'pid.txt')
    const helper = join(root, 'healthy-helper.cjs')
    writeFileSync(
      helper,
      `'use strict'
const { writeFileSync } = require('node:fs')
const readline = require('node:readline')
writeFileSync(process.argv[2], String(process.pid))
process.stdout.write(JSON.stringify({ ready: true, dim: 2 }) + '\\n')
const input = readline.createInterface({ input: process.stdin })
input.on('line', (line) => {
  const request = JSON.parse(line)
  process.stdout.write(JSON.stringify({ id: request.id, embedding: [0.25, 0.75] }) + '\\n')
})
process.on('SIGTERM', () => {})
setInterval(() => {}, 1000)
`
    )
    const client = new EmbedClient({ helper, modelPath: pidPath, timeoutMs: 1_000 })
    await expect(client.embed(Buffer.alloc(3_200))).resolves.toEqual([0.25, 0.75])
    const pid = Number(readFileSync(pidPath, 'utf8'))
    fixturePids.add(pid)
    expect(alive(pid)).toBe(true)

    await client.close()
    await waitFor(() => !alive(pid))
  })
})
