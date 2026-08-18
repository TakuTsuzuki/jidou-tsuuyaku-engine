import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

/**
 * S30-16(AP-17): 配布設定の実在検証。
 *
 * `npm test` も `typecheck` も `extraResources` を見ないため、削除した資産の設定が
 * 残っていても**パッケージビルドを実際に回すまで壊れていることが分からない**。
 * 実地(2026-08-11): Kokoro/llama.cpp を `src/` と `config.ts` から消したとき、
 * `package.json` と `scripts/download-models.sh` へ広げ忘れ、存在しない
 * `vendor/llama.cpp/build/bin` を同梱しようとする設定が残っていた。
 *
 * 「削除は6箇所(コード/package.json/シェル/.gitignore/CI/E2Eプロファイル)へ広げる」の
 * うち、機械で守れる部分をここで守る。
 */

const root = resolve(__dirname, '..')

interface ExtraResource {
  from: string
  to: string
  filter?: string[]
}

function extraResources(): ExtraResource[] {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    build?: { extraResources?: ExtraResource[] }
  }
  return pkg.build?.extraResources ?? []
}

/**
 * ビルド時に生成・取得される資産(.gitignore対象)。クリーンなチェックアウト・git worktree・
 * CIには存在しないため、**実在の検証はこれらが揃っている環境でだけ**行う。
 * 実体チェックの本体は `npm run preflight:dist`(パッケージビルド前に必ず実行)。
 */
const BUILD_TIME_ASSETS = ['vendor/', 'data/models']
const isBuildTimeAsset = (from: string): boolean =>
  BUILD_TIME_ASSETS.some((prefix) => from.startsWith(prefix))

const buildTimeAssetsReady = (): boolean =>
  extraResources().every((entry) => !isBuildTimeAsset(entry.from) || existsSync(join(root, entry.from)))

function writeEditionManifest(dir: string, edition: 'personal' | 'commercial'): void {
  const commercialModuleIds = edition === 'commercial' ? ['src/renderer/src/commercial/edition.tsx'] : []
  for (const role of ['main', 'renderer']) {
    const target = join(dir, role)
    writeFileSync(
      join(target, 'edition-bundle-manifest.json'),
      JSON.stringify({ edition, role, commercialModuleIds })
    )
  }
}

function runEditionPreflight(dir: string, edition: 'personal' | 'commercial') {
  return spawnSync('bash', ['scripts/preflight-dist.sh', `--edition=${edition}`, `--bundle-dir=${dir}`], {
    cwd: root,
    encoding: 'utf8'
  })
}

describe('S30-16 配布設定(extraResources)', () => {
  it('P-09: Personal / Commercial の配布ビルドをそれぞれ起動でき、既定buildはPersonalである', () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts as Record<
      string,
      string
    >
    expect(scripts['build:personal']).toBeTypeOf('string')
    expect(scripts['build:commercial']).toBeTypeOf('string')
    expect(scripts.build).toContain('JIDO_EDITION=personal')
  })

  it.skipIf(!buildTimeAssetsReady())(
    'P-09: Personal bundle rejects commercial code and preflight validates the selected edition',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'jido-edition-preflight-'))
      try {
        for (const role of ['main', 'renderer']) {
          const target = join(dir, role)
          // manifestが実ビルドで吐くものと同じ契約を満たす最小bundle fixture。
          // preflight自体を通し、商用マーカー混入時だけ失敗することを検証する。
          mkdirSync(target, { recursive: true })
        }
        writeEditionManifest(dir, 'personal')
        writeFileSync(join(dir, 'renderer', 'app.js'), 'jido-personal-byok-settings')
        expect(runEditionPreflight(dir, 'personal').status).toBe(0)

        writeFileSync(join(dir, 'renderer', 'commercial-leak.js'), 'jido-commercial-edition')
        const leaked = runEditionPreflight(dir, 'personal')
        expect(leaked.status).not.toBe(0)
        expect(leaked.stdout + leaked.stderr).toContain('commercial code')

        rmSync(join(dir, 'renderer', 'commercial-leak.js'))
        writeEditionManifest(dir, 'commercial')
        writeFileSync(join(dir, 'renderer', 'app.js'), 'jido-commercial-edition')
        expect(runEditionPreflight(dir, 'commercial').status).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it('ビルド時生成でないfromは実在する(タイポ・移動漏れの検出)', () => {
    const missing = extraResources()
      .map((entry) => entry.from)
      .filter((from) => !isBuildTimeAsset(from) && !existsSync(join(root, from)))
    expect(missing).toEqual([])
  })

  it('ビルド時生成の資産は、揃っている環境でのみ実在を検証する(それ以外はpreflightの担当)', () => {
    const assets = extraResources()
      .map((entry) => entry.from)
      .filter(isBuildTimeAsset)
    expect(assets.length, 'ビルド時資産の宣言が消えている').toBeGreaterThan(0)
    // 1つでも取得済みなら「資産を揃えた環境」とみなし、全部揃っていることを要求する。
    // 何も無い環境(worktree/クリーンクローン/CI)ではこの検証を行わない。
    const present = assets.filter((from) => existsSync(join(root, from)))
    if (present.length === 0) return
    expect(assets.filter((from) => !existsSync(join(root, from)))).toEqual([])
  })

  it('削除済みスタックのパスを同梱しない(Kokoro/llama.cppの残骸検出)', () => {
    const froms = extraResources().map((entry) => entry.from)
    for (const dead of ['llama', 'kokoro', 'onnxruntime']) {
      expect(froms.filter((from) => from.toLowerCase().includes(dead))).toEqual([])
    }
  })

  it('scriptsは実行時に要るものだけへ絞る(E2Eフィクスチャ343MBを配布物に入れない)', () => {
    const scripts = extraResources().find((entry) => entry.from === 'scripts')
    expect(scripts, 'scriptsの同梱設定が見つからない').toBeDefined()
    // filterが無い=丸ごと同梱。scripts/e2e(巨大な音声フィクスチャ)まで入ってしまう
    expect(scripts?.filter, 'scriptsはfilterで絞ること').toBeDefined()
    expect(scripts?.filter).toContain('*.swift') // mtime自動リビルドに必要
  })

  it('実行時に参照するヘルパーが同梱対象に含まれる(絞りすぎの検出)', () => {
    const scripts = extraResources().find((entry) => entry.from === 'scripts')
    const patterns = scripts?.filter ?? []
    // config.tsのhelperSrc・diarize.helper・PTTリスナーが参照する実体
    // stt-apple.swift はS32-3(Apple STT撤去)で削除済み。同梱必須リストへ戻さないこと
    const required = [
      'translate-apple.swift',
      'tts-apple.swift',
      'llm-apple.swift',
      'audio-setup.swift',
      'fn-listener.swift',
      'speaker-embed-helper.cjs'
    ]
    for (const file of required) {
      expect(existsSync(join(root, 'scripts', file)), `${file} が存在しない`).toBe(true)
      const covered = patterns.some(
        (pattern) => pattern === file || (pattern === '*.swift' && file.endsWith('.swift'))
      )
      expect(covered, `${file} が同梱対象から漏れている`).toBe(true)
    }
  })

  /**
   * S30-14改: BlackHole は**候補には残すが同梱しない**(GPL-3.0。ARCHITECTURE §12c)。
   * 候補に戻したことで「ならpkgも入れておこう」という変更が自然に見えてしまうため、
   * **頒布しない側**を機械で固定する。ここが破れると法務リスクが黙って復活する。
   */
  it('自動導入するドライバはNinjaMicのみ(GPLドライバを頒布しない)', () => {
    const source = readFileSync(join(root, 'src/main/audioSetup.ts'), 'utf8')
    expect(source).toContain('vendor/drivers/NinjaMic.pkg')
    expect(source.toLowerCase()).not.toContain('blackhole.pkg')
    // extraResources 側にもGPLドライバのpkgを名指しで入れない
    const froms = extraResources().map((entry) => entry.from.toLowerCase())
    expect(froms.filter((from) => from.includes('blackhole'))).toEqual([])
  })

  it('whisperモデルは同梱する(自分chのSTTは常にwhisperを通る必須資産。T74)', () => {
    const froms = extraResources().map((entry) => entry.from)
    expect(froms).toContain('data/models')
  })
})
