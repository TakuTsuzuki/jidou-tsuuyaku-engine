import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { config, resolveSpeakerEmbedNodePath } from '../src/main/config'
import { EmbedClient } from '../src/main/pipeline/diarize/embedClient'

const tempDirs: string[] = []
const clients: EmbedClient[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'jido-speaker-embed-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()))
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  delete process.env.JIDO_DEBUG
  vi.restoreAllMocks()
})

describe('T132 speaker-embed packaged module resolution', () => {
  it('devとpackagedのsherpa解決起点を配布レイアウトから純粋に計算する', () => {
    expect(resolveSpeakerEmbedNodePath('/work/engine', false)).toBe('/work/engine/node_modules')
    expect(resolveSpeakerEmbedNodePath('/Applications/Jido.app/Contents/Resources', true)).toBe(
      '/Applications/Jido.app/Contents/Resources/app.asar/node_modules'
    )
  })

  it('EmbedClientはconfigの解決起点をNODE_PATHで渡し、debug時にreadyと起点を記録する', async () => {
    const nodePath = config.diarize.nodePath

    const helper = join(makeTempDir(), 'assert-node-path.cjs')
    writeFileSync(
      helper,
      `'use strict'
const readline = require('node:readline')
const expected = ${JSON.stringify(nodePath)}
if (process.env.NODE_PATH !== expected) {
  process.stdout.write(JSON.stringify({ ready: false, error: 'unexpected NODE_PATH=' + process.env.NODE_PATH }) + '\\n')
  process.exit(1)
}
process.stdout.write(JSON.stringify({ ready: true, dim: 192 }) + '\\n')
const input = readline.createInterface({ input: process.stdin })
process.on('SIGTERM', () => { input.close(); process.exit(0) })
`
    )

    process.env.JIDO_DEBUG = '1'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const client = new EmbedClient({ helper, modelPath: '/unused/model.onnx', timeoutMs: 1_000 })
    clients.push(client)

    await expect(client.start()).resolves.toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('speaker-embed ready'))
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`NODE_PATH=${nodePath}`))
  })

  it('実helperは明示されたdev解決起点からsherpaを読みreadyになる', () => {
    const root = makeTempDir()
    const helper = join(root, 'speaker-embed-helper.cjs')
    const nodePath = join(root, 'node_modules')
    const fakeSherpa = join(nodePath, 'sherpa-onnx-node')
    copyFileSync(join(process.cwd(), 'scripts/speaker-embed-helper.cjs'), helper)
    mkdirSync(fakeSherpa, { recursive: true })
    writeFileSync(
      join(fakeSherpa, 'index.js'),
      "module.exports = { SpeakerEmbeddingExtractor: class { constructor() { this.dim = 192 } } }\n"
    )

    const result = spawnSync(
      process.execPath,
      [helper, '/unused/model.onnx'],
      {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: nodePath },
        input: ''
      }
    )
    const message = JSON.parse(result.stdout.trim().split('\n')[0] ?? '{}') as Record<string, unknown>
    expect(message).toMatchObject({ ready: true, dim: 192 })
  })

  it('実helperの解決失敗には探索したNODE_PATHが含まれる', () => {
    const root = makeTempDir()
    const helper = join(root, 'speaker-embed-helper.cjs')
    const nodePath = join(root, 'missing-node_modules')
    copyFileSync(join(process.cwd(), 'scripts/speaker-embed-helper.cjs'), helper)
    const result = spawnSync(
      process.execPath,
      [helper, '/unused/model.onnx'],
      {
        encoding: 'utf8',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_PATH: nodePath },
        input: ''
      }
    )
    const message = JSON.parse(result.stdout.trim().split('\n')[0] ?? '{}') as {
      ready?: boolean
      error?: string
    }
    expect(message.ready).toBe(false)
    expect(message.error).toContain("Cannot find module 'sherpa-onnx-node'")
    expect(message.error).toContain(nodePath)
  })
})
