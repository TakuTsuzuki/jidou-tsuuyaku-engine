import { chmodSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  OWNER_CORPUS_ENV_KEYS,
  ownerCorpusArguments
} from '../scripts/owner-local-corpus-gate.mjs'
import {
  assertWhisperReplayModel,
  readWhisperReplayEvidence,
  sha256
} from '../scripts/local-corpus-replay-lib'
import { config } from '../src/main/config'
import { WHISPER_MODEL_SHA256 } from '../src/main/pipeline/stt/WhisperModelManager'
import { ensureServer, stopAllServers } from '../src/main/pipeline/stt/serverPool'
import { inferWav } from '../src/main/pipeline/stt/whisperClient'

vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn()
}))

const temporaryRoots: string[] = []
function modelFixture() {
  const root = mkdtempSync(join(tmpdir(), 'local-corpus-model-'))
  temporaryRoots.push(root)
  const model = join(root, 'ggml-base.bin')
  writeFileSync(model, 'synthetic model bytes')
  return { root, model }
}

afterEach(() => {
  stopAllServers()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('S63 owner local corpus release gate', () => {
  it('全入力が揃わないrelease実行をREDにする', () => {
    expect(ownerCorpusArguments({})).toEqual({
      ok: false,
      reasonCode: 'owner_local_corpus_environment_missing'
    })
    expect(OWNER_CORPUS_ENV_KEYS).toHaveLength(7)

    const completed = spawnSync(process.execPath, ['scripts/owner-local-corpus-gate.mjs'], {
      cwd: resolve('.'),
      env: { PATH: process.env.PATH ?? '' },
      encoding: 'utf8'
    })
    expect(completed.status).toBe(1)
    expect(JSON.parse(completed.stdout)).toMatchObject({
      status: 'RED', reasonCode: 'owner_local_corpus_environment_missing',
      whisper: null,
      contentFieldsEmitted: 0, externalTransmissions: 0
    })
  })

  it('実音声・実Whisper・実translation helperをowner-release引数へ閉じる', () => {
    const environment = Object.fromEntries(
      OWNER_CORPUS_ENV_KEYS.map((key, index) => [key, `/private/local/${index}`])
    )
    expect(ownerCorpusArguments(environment)).toEqual({
      ok: true,
      args: [
        '--profile', 'owner-release',
        '--workspace-root', '/private/local/0',
        '--corpus-root', '/private/local/1',
        '--manifest', '/private/local/2',
        '--aec-bin', '/private/local/3',
        '--whisper-bin', '/private/local/4',
        '--whisper-model', '/private/local/5',
        '--translate-bin', '/private/local/6'
      ]
    })
  })

  it('配布buildとartifact factoryの実経路だけが同じgateを通る', () => {
    const edition = readFileSync(resolve('scripts/build-edition.sh'), 'utf8')
    const factory = readFileSync(resolve('scripts/artifact-factory-lib.mjs'), 'utf8')
    expect(edition.indexOf('owner-local-corpus-gate.mjs'))
      .toBeLessThan(edition.indexOf('materialize-whisper-release-assets.mjs'))
    expect(factory).toContain("if (invocation.fixtureMode)")
    expect(factory).toContain("run(process.execPath, [resolve('scripts/owner-local-corpus-gate.mjs')]")
  })

  it('モデル名ではなく実bytesをhashし、path・label・任意fieldを出力しない', async () => {
    const { root, model } = modelFixture()
    const cfg = {
      ...config.localWhisper, threads: 3, label: 'private label', prompt: 'private text'
    }
    const first = await readWhisperReplayEvidence(model, cfg)
    expect(first).toEqual({
      modelSha256: sha256('synthetic model bytes'),
      decoder: { threads: 3, beamSize: 1, temperature: 0, temperatureFallback: true, noLanguageProbabilities: true }
    })
    expect(JSON.stringify(first)).not.toContain(root)
    writeFileSync(model, 'different model bytes')
    expect((await readWhisperReplayEvidence(model, config.localWhisper)).modelSha256)
      .toBe(sha256('different model bytes'))
    await expect(readWhisperReplayEvidence(join(root, 'absent'), config.localWhisper))
      .rejects.toMatchObject({ code: 'whisper_model_unreadable' })
  })

  it('releaseは製品のbase SHAだけを許可し、local-probeは別モデル比較を許す', () => {
    expect(() => assertWhisperReplayModel('owner-release', WHISPER_MODEL_SHA256)).not.toThrow()
    expect(() => assertWhisperReplayModel('owner-release', sha256('wrong model')))
      .toThrow('whisper_model_mismatch')
    expect(() => assertWhisperReplayModel('local-probe', sha256('wrong model'))).not.toThrow()
  })

  it('記録するdecoder設定は実server引数と推論requestに一致する', async () => {
    const { model } = modelFixture()
    const cfg = { ...config.localWhisper, modelPath: model, threads: 3, allowPortTakeover: false }
    const evidence = await readWhisperReplayEvidence(model, cfg)
    const child = Object.assign(new EventEmitter(), {
      stderr: new EventEmitter(), kill: vi.fn(), exitCode: null, signalCode: null
    })
    vi.mocked(spawn).mockReturnValue(child as unknown as ReturnType<typeof spawn>)
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('no server'))
      .mockResolvedValueOnce(new Response('ready'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: '', language: 'zh' })))
    vi.stubGlobal('fetch', fetchMock)
    await ensureServer(cfg, 'remote')
    await inferWav(cfg, 'remote', new Uint8Array(), 'zh')
    expect(vi.mocked(spawn).mock.calls[0][1]).toEqual([
      '-m', model, '--port', String(cfg.ports.remote), '-t', String(evidence.decoder.threads),
      '-bs', String(evidence.decoder.beamSize)
    ])
    const form = fetchMock.mock.calls[2][1].body as FormData
    expect(form.get('temperature')).toBe(String(evidence.decoder.temperature))
    expect(form.get('temperature_inc')).toBe(evidence.decoder.temperatureFallback ? '0.2' : '0')
    expect(form.get('no_language_probabilities')).toBe(String(evidence.decoder.noLanguageProbabilities))
    expect(form.get('language')).toBe('zh')
    expect(form.get('response_format')).toBe('verbose_json')
  })

  it.each(['owner-release', 'local-probe'] as const)(
    '%sのCLIでmodel証跡を保持し、releaseはmanifest/raw/port/helperより先に不一致を拒否する',
    (profile) => {
      const { root, model } = modelFixture()
      const corpus = join(root, '.local-audio-corpus', 'owner-regression-v1')
      mkdirSync(corpus, { recursive: true, mode: 0o700 })
      chmodSync(join(root, '.local-audio-corpus'), 0o755) // model照合後の既存契約検査で拒否。
      const manifest = join(root, 'manifest.json')
      writeFileSync(manifest, 'invalid JSON') // この先へ進んでも音声やhelperへ到達しない。
      const completed = spawnSync(process.execPath, [
        '--import', 'tsx', 'scripts/local-corpus-replay.ts', '--profile', profile,
        '--workspace-root', root, '--corpus-root', corpus, '--manifest', manifest,
        '--aec-bin', process.execPath, '--whisper-bin', process.execPath,
        '--whisper-model', model, '--translate-bin', process.execPath
      ], { encoding: 'utf8', timeout: 15_000 })
      expect(completed.status).toBe(1)
      expect(completed.stderr).toBe('')
      const report = JSON.parse(completed.stdout)
      expect(report).toMatchObject({
        status: 'RED', profile, manifestSha256: null, scenarios: [],
        whisper: {
          modelSha256: sha256('synthetic model bytes'),
          decoder: { threads: config.localWhisper.threads, beamSize: 1, temperature: 0, temperatureFallback: true, noLanguageProbabilities: true }
        },
        contentFieldsEmitted: 0, externalTransmissions: 0
      })
      if (profile === 'owner-release') expect(report.reasonCode).toBe('whisper_model_mismatch')
      else expect(report.reasonCode).toBe('corpus_parent_mode')
      expect(completed.stdout).not.toContain(root)
      expect(completed.stdout).not.toContain('synthetic model bytes')
    }
  )

  it.each([
    ['synthetic', 'PASS', null, 0],
    ['local-probe', 'SKIP', 'missing_workspace_root', 0],
    ['owner-release', 'RED', 'missing_workspace_root', 1]
  ])('実モデル未読込の%sは証跡をnullにする', (profile, status, reasonCode, exitCode) => {
    const completed = spawnSync(process.execPath, [
      '--import', 'tsx', 'scripts/local-corpus-replay.ts', '--profile', String(profile)
    ], { encoding: 'utf8', timeout: 15_000 })
    expect(completed.status).toBe(exitCode)
    expect(JSON.parse(completed.stdout)).toMatchObject({ status, reasonCode, whisper: null })
  })
})
