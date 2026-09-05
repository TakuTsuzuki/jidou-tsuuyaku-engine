import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  OWNER_CORPUS_ENV_KEYS,
  ownerCorpusArguments
} from '../scripts/owner-local-corpus-gate.mjs'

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
})
