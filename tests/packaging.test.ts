import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { readCompositionRoot } from './helpers/compositionRoot'
import { assertNinjaMicPackageRelease } from '../scripts/check-ninjamic-release.mjs'
import ninjaMicRelease from '../src/shared/generated/ninjaMicRelease.json'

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
  for (const role of ['main', 'preload', 'renderer']) {
    const commercialModuleIds = edition === 'commercial'
      ? [`src/${role === 'renderer' ? 'renderer/src' : role}/commercial/edition.ts${role === 'renderer' ? 'x' : ''}`]
      : []
    const target = join(dir, role)
    writeFileSync(
      join(target, 'edition-bundle-manifest.json'),
      JSON.stringify({ edition, role, commercialModuleIds })
    )
  }
}

function runEditionPreflight(dir: string, edition: 'personal' | 'commercial', bundleOnly = false) {
  return spawnSync('bash', [
    'scripts/preflight-dist.sh',
    `--edition=${edition}`,
    `--bundle-dir=${dir}`,
    ...(bundleOnly ? ['--bundle-only'] : [])
  ], {
    cwd: root,
    encoding: 'utf8'
  })
}

describe('S30-16 配布設定(extraResources)', () => {
  it('Personal localは元の署名状態に関係なく安定identity(無ければad-hoc)へ再署名し、Commercialはexact Developer ID/Team以外を拒否する', () => {
    const finalizer = join(root, 'scripts/finalize-signature.sh')
    expect(existsSync(finalizer)).toBe(true)
    const build = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    expect(build).toContain('finalize-signature.sh')
    expect(build).not.toContain('find-identity')

    const dir = mkdtempSync(join(tmpdir(), 'jido-signature-finalizer-'))
    try {
      const fakeBin = join(dir, 'bin')
      const app = join(dir, 'Artifact.app')
      const log = join(dir, 'codesign.log')
      const marker = join(dir, 'first-verify-failed')
      mkdirSync(fakeBin)
      mkdirSync(app)
      const fakeCodesign = join(fakeBin, 'codesign')
      writeFileSync(fakeCodesign, `#!/bin/sh
printf '%s\\n' "$*" >> "$CODESIGN_LOG"
case "$*" in
  *-dvvv*)
    printf 'Authority=(unavailable)\nTeamIdentifier=%s\nSignature=%s\n%s\nTimestamp=%s\n' \
      "$CODESIGN_TEAM" "$CODESIGN_SIGNATURE" "$CODESIGN_RUNTIME" "$CODESIGN_TIMESTAMP" >&2
    ;;
  *'-d -r-'*)
    printf '%s\n' "$CODESIGN_REQUIREMENT" >&2
    ;;
  *--force*)
    : > "$CODESIGN_MARKER"
    ;;
  *--verify*)
    if [ "$CODESIGN_CASE" = invalid ] && [ ! -e "$CODESIGN_MARKER" ]; then
      exit 1
    fi
    ;;
esac
exit 0
`)
      chmodSync(fakeCodesign, 0o755)
      const run = (
        edition: 'personal' | 'commercial',
        signatureCase: 'valid' | 'invalid',
        actual: {
          team?: string
          signature?: string
          runtime?: string
          timestamp?: string
          requirement?: string
        } = {}
      ) => spawnSync('bash', [finalizer, app, 'build/entitlements.mac.plist', edition], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          CODESIGN_CASE: signatureCase,
          CODESIGN_LOG: log,
          CODESIGN_MARKER: marker,
          CODESIGN_TEAM: actual.team ?? 'FIXTURE123',
          CODESIGN_SIGNATURE: actual.signature ?? 'size=9000',
          CODESIGN_RUNTIME: actual.runtime ?? 'CodeDirectory v=20500 size=900 flags=0x10000(runtime)',
          CODESIGN_TIMESTAMP: actual.timestamp ?? 'Aug 30, 2026 at 22:30:00',
          CODESIGN_REQUIREMENT: actual.requirement ?? (
            'designated => identifier "com.takutsuzuki.jido-tsuyaku-kun" and anchor apple generic ' +
            'and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ ' +
            'and certificate leaf[subject.OU] = "FIXTURE123"'
          ),
          JIDO_EXPECTED_TEAM_ID: 'FIXTURE123',
          // AP-92: the finalizer probes the real keychain for a Developer ID identity;
          // pin it so the contract below does not depend on the test host's certificates.
          JIDO_PERSONAL_CODESIGN_IDENTITY: 'Developer ID Application: Fixture (FIXTURE123)'
        }
      })

      const invalid = run('personal', 'invalid')
      expect(invalid.status, invalid.stderr).toBe(0)
      let calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls.filter((call) => call.includes('--verify'))).toHaveLength(1)
      expect(calls.filter((call) => call.includes('--force'))).toHaveLength(1)

      rmSync(log)
      rmSync(marker)
      const valid = run('personal', 'valid')
      expect(valid.status, valid.stderr).toBe(0)
      calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls.filter((call) => call.includes('--verify'))).toHaveLength(1)
      expect(calls.filter((call) => call.includes('--force'))).toHaveLength(1)
      // AP-92: a stable identity is used when present (Keychain ACL survives rebuilds) ...
      expect(calls.some((call) => call.includes('--sign Developer ID Application: Fixture (FIXTURE123) --options runtime'))).toBe(true)
      expect(calls.some((call) => call.includes('--sign - '))).toBe(false)

      rmSync(log)
      rmSync(marker)
      const adhoc = spawnSync('bash', [finalizer, app, 'build/entitlements.mac.plist', 'personal'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? ''}`,
          CODESIGN_CASE: 'valid',
          CODESIGN_LOG: log,
          CODESIGN_MARKER: marker,
          JIDO_PERSONAL_CODESIGN_IDENTITY: 'adhoc'
        }
      })
      // ... and ad-hoc remains the explicit fallback.
      expect(adhoc.status, adhoc.stderr).toBe(0)
      calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls.filter((call) => call.includes('--force'))).toHaveLength(1)
      expect(calls.some((call) => call.includes('--sign - --options runtime'))).toBe(true)

      rmSync(log)
      const commercialValid = run('commercial', 'valid')
      expect(commercialValid.status, commercialValid.stderr).toBe(0)
      calls = readFileSync(log, 'utf8').trim().split('\n')
      expect(calls.filter((call) => call.includes('--verify'))).toHaveLength(1)
      expect(calls.filter((call) => call.includes('-dvvv'))).toHaveLength(1)
      expect(calls.filter((call) => call.includes('-d -r-'))).toHaveLength(1)
      expect(calls.filter((call) => call.includes('--force'))).toHaveLength(0)

      for (const [label, signatureCase, actual] of [
        ['strict-invalid', 'invalid', {}],
        ['wrong-team', 'valid', { team: 'WRONGTEAM' }],
        ['wrong-requirement-oid', 'valid', {
          requirement: 'designated => identifier "com.takutsuzuki.jido-tsuyaku-kun" and anchor apple generic and certificate leaf[subject.OU] = "FIXTURE123"'
        }],
        ['wrong-requirement-team', 'valid', {
          requirement: 'designated => identifier "com.takutsuzuki.jido-tsuyaku-kun" and anchor apple generic and certificate leaf[field.1.2.840.113635.100.6.1.13] /* exists */ and certificate leaf[subject.OU] = "WRONGTEAM"'
        }],
        ['ad-hoc', 'valid', { signature: 'adhoc' }],
        ['no-runtime', 'valid', { runtime: 'CodeDirectory v=20500 size=900 flags=0x0(none)' }],
        ['no-timestamp', 'valid', { timestamp: 'none' }]
      ] as const) {
        rmSync(log, { force: true })
        rmSync(marker, { force: true })
        const rejected = run('commercial', signatureCase, actual)
        expect(rejected.status, `${label}: ${rejected.stderr}`).not.toBe(0)
        calls = readFileSync(log, 'utf8').trim().split('\n')
        expect(calls.filter((call) => call.includes('--force')), label).toHaveLength(0)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('Personal build/preflightはsource artifact hash/90日/4 legal kindをfail-close gateする', () => {
    const checker = join(root, 'scripts/verify-personal-billing.mjs')
    expect(existsSync(checker)).toBe(true)
    const build = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    const preflight = readFileSync(join(root, 'scripts/preflight-dist.sh'), 'utf8')
    expect(build).toContain('verify-personal-billing.mjs')
    expect(preflight).toContain('verify-personal-billing.mjs')

    const valid = spawnSync(process.execPath, [checker, '--now=2026-08-21T00:00:00Z'], { cwd: root, encoding: 'utf8' })
    expect(valid.status).toBe(0)
    const dir = mkdtempSync(join(tmpdir(), 'jido-personal-billing-gate-'))
    try {
      const original = JSON.parse(readFileSync(join(root, 'src/shared/billing/personal-billing-presentation.json'), 'utf8'))
      const badHash = join(dir, 'bad-hash.json')
      writeFileSync(badHash, JSON.stringify({ ...original, source_catalog_sha256: '0'.repeat(64) }))
      expect(spawnSync(process.execPath, [checker, `--presentation=${badHash}`, '--now=2026-08-21T00:00:00Z'], {
        cwd: root, encoding: 'utf8'
      }).status).not.toBe(0)
      expect(spawnSync(process.execPath, [checker, '--now=2026-11-18T00:00:00.001Z'], {
        cwd: root, encoding: 'utf8'
      }).status).not.toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('P-09: Personal / Commercial の配布ビルドをそれぞれ起動でき、既定buildはPersonalである', () => {
    const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts as Record<
      string,
      string
    >
    expect(scripts['build:personal']).toBeTypeOf('string')
    expect(scripts['build:commercial']).toBeTypeOf('string')
    expect(scripts.build).toContain('JIDO_EDITION=personal')
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      build?: { mac?: { extendInfo?: Record<string, unknown> } }
    }
    expect(pkg.build?.mac?.extendInfo?.NSSpeechRecognitionUsageDescription)
      .toBeTypeOf('string')
  })

  it('S37-7: Commercialだけがgenerated runtime resourceを要求・同梱しPersonalは含めない', () => {
    const configPath = join(root, 'electron-builder.config.cjs')
    const resourceDir = mkdtempSync(join(tmpdir(), 'jido-commercial-builder-config-'))
    const resourcePath = join(resourceDir, 'commercial-runtime-config.v1.json')
    writeFileSync(resourcePath, '{"fixture":true}')
    const inspect = "const c=require('./electron-builder.config.cjs');process.stdout.write(JSON.stringify({extraResources:c.extraResources,mac:c.mac}))"
    const run = (edition: 'personal' | 'commercial', path?: string, extraEnv: NodeJS.ProcessEnv = {}) => spawnSync(
      process.execPath,
      ['-e', inspect],
      {
        cwd: root, encoding: 'utf8', env: {
          ...process.env, JIDO_EDITION: edition,
          ...(path ? { JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH: path } : {}),
          ...extraEnv
        }
      }
    )
    try {
      const personal = run('personal', resourcePath)
      expect(personal.status, personal.stderr).toBe(0)
      expect(personal.stdout).not.toContain('commercial-runtime-config.v1.json')
      expect(personal.stdout).not.toContain('CFBundleURLTypes')
      const missing = run('commercial')
      expect(missing.status).not.toBe(0)
      const commercial = run('commercial', resourcePath)
      expect(commercial.status, commercial.stderr).toBe(0)
      expect(commercial.stdout).toContain('commercial-runtime-config.v1.json')
      expect(commercial.stdout).toContain('CFBundleURLTypes')
      expect(commercial.stdout).toContain('jidotsuyaku')

      const dependencyOnly = run('commercial', undefined, { JIDO_COMMERCIAL_LIVE_ARTIFACT: '1' })
      expect(dependencyOnly.status, dependencyOnly.stderr).toBe(0)
      expect(dependencyOnly.stdout).not.toContain('commercial-runtime-config.v1.json')
      expect(dependencyOnly.stdout).not.toContain('CFBundleURLTypes')
    } finally {
      rmSync(resourceDir, { recursive: true, force: true })
    }

    const build = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    const factory = readFileSync(join(root, 'scripts/artifact-factory-lib.mjs'), 'utf8')
    expect(build).toContain('materialize-commercial-runtime-config.ts')
    expect(build.indexOf('materialize-commercial-runtime-config.ts')).toBeLessThan(build.indexOf('electron-builder'))
    expect(build).toContain('unset JIDO_COMMERCIAL_SANDBOX_ARTIFACT JIDO_COMMERCIAL_LIVE_ARTIFACT')
    expect(factory).toContain("resolve('scripts/materialize-commercial-runtime-config.ts')")
    expect(factory).toContain('JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH')
    expect(factory).toContain("invocation.profileKey === 'commercial-100'")
    expect(factory).toContain('delete environment.JIDO_COMMERCIAL_LIVE_ARTIFACT')
  })

  it.skipIf(!buildTimeAssetsReady())(
    'P-09: Personal bundle rejects commercial code and preflight validates the selected edition',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'jido-edition-preflight-'))
      try {
        for (const role of ['main', 'preload', 'renderer']) {
          const target = join(dir, role)
          // manifestが実ビルドで吐くものと同じ契約を満たす最小bundle fixture。
          // preflight自体を通し、商用マーカー混入時だけ失敗することを検証する。
          mkdirSync(target, { recursive: true })
        }
        writeEditionManifest(dir, 'personal')
        writeFileSync(join(dir, 'renderer', 'app.js'), 'jido-personal-byok-settings')
        const personal = runEditionPreflight(dir, 'personal')
        expect(personal.status, personal.stdout + personal.stderr).toBe(0)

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
    },
    15_000
  )

  it('S37-2: clean CIでも両editionのbundle契約を検査し相互混入を拒否する', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jido-edition-bundle-only-'))
    try {
      for (const role of ['main', 'preload', 'renderer']) {
        mkdirSync(join(dir, role), { recursive: true })
      }

      writeEditionManifest(dir, 'personal')
      writeFileSync(join(dir, 'renderer', 'app.js'), 'jido-personal-byok-settings')
      const personal = runEditionPreflight(dir, 'personal', true)
      expect(personal.status, personal.stdout + personal.stderr).toBe(0)
      expect(personal.stdout).toContain('bundle-only')

      writeFileSync(join(dir, 'renderer', 'commercial-leak.js'), 'jido-commercial-edition')
      const personalLeak = runEditionPreflight(dir, 'personal', true)
      expect(personalLeak.status).not.toBe(0)
      expect(personalLeak.stdout + personalLeak.stderr).toContain('commercial code')
      rmSync(join(dir, 'renderer', 'commercial-leak.js'))

      writeEditionManifest(dir, 'commercial')
      writeFileSync(join(dir, 'renderer', 'app.js'), 'jido-commercial-edition')
      const commercial = runEditionPreflight(dir, 'commercial', true)
      expect(commercial.status, commercial.stdout + commercial.stderr).toBe(0)

      writeFileSync(join(dir, 'renderer', 'personal-leak.js'), 'jido-personal-byok-settings')
      const commercialLeak = runEditionPreflight(dir, 'commercial', true)
      expect(commercialLeak.status).not.toBe(0)
      expect(commercialLeak.stdout + commercialLeak.stderr).toContain('Personal BYOK settings')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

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

  it('OD-4: whisperモデルは初回自動DLのため.appへ同梱せず、話者モデルだけを同梱する', () => {
    const resources = extraResources()
    const froms = resources.map((entry) => entry.from)
    expect(froms).not.toContain('data/models')
    expect(froms).toContain('data/models/speaker')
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
    const required = [
      'stt-apple.swift',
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

  it('P23: packaged diagnostics/audio-playをsource→Mach-Oへbindし、missing/stale/mutationを拒否する', () => {
    const checker = join(root, 'scripts/check-required-native-helpers.mjs')
    const verified = spawnSync(process.execPath, [checker], { cwd: root, encoding: 'utf8' })
    expect(verified.status, verified.stdout + verified.stderr).toBe(0)
    const empty = mkdtempSync(join(tmpdir(), 'missing-diagnostics-'))
    try {
      const missing = spawnSync(process.execPath, [checker, `--root=${empty}`], { cwd: root, encoding: 'utf8' })
      expect(missing.status).not.toBe(0)
      expect(missing.stderr).toContain('vendor/bin/ninjamic-diagnostics')
      expect(missing.stderr).toContain('vendor/bin/audio-play')
    } finally {
      rmSync(empty, { recursive: true, force: true })
    }
    const disposable = mkdtempSync(join(tmpdir(), 'audio-play-lineage-'))
    try {
      mkdirSync(join(disposable, 'scripts'), { recursive: true })
      mkdirSync(join(disposable, 'vendor/bin'), { recursive: true })
      // S62-4/S64/S73: Swift 12ヘルパー+WebRTC AEC3 helperを系譜ごと検査する。
      const lineageHelpers = [
        'ninjamic-diagnostics', 'audio-play', 'audio-feed', 'audio-tap', 'audio-record',
        'fn-listener', 'audio-setup', 'stt-apple', 'llm-apple', 'translate-apple', 'tts-apple',
        'calendar-apple'
      ]
      const lineageFiles = ['scripts/build-native-lib.mjs', ...lineageHelpers.flatMap((id) => [
        `scripts/${id}.swift`, `scripts/build-native-${id}.mjs`,
        `vendor/bin/${id}`, `vendor/bin/${id}.build.json`
      ]),
      'scripts/build-native-audio-aec.mjs',
      'scripts/rebuild-native-audio-aec.mjs',
      'scripts/tooling/audio-aec/meson',
      'native/audio-aec/Cargo.toml',
      'native/audio-aec/Cargo.lock',
      'native/audio-aec/src/main.rs',
      'native/audio-aec/LICENSE',
      'native/audio-aec/THIRD_PARTY_NOTICES.txt',
      'native/audio-aec/ABSEIL_LICENSE',
      'native/audio-aec/vendor/meson-package-cache/abseil-cpp-20240722.0.tar.gz',
      'native/audio-aec/vendor/meson-package-cache/abseil-cpp_20240722.0-3_patch.zip',
      'native/audio-aec/prebuilt/macos-arm64/audio-aec',
      'native/audio-aec/prebuilt/macos-arm64/build-receipt.json',
      'native/audio-aec/prebuilt/macos-arm64/manifest.json',
      'vendor/bin/audio-aec',
      'vendor/bin/audio-aec.build.json']
      for (const relative of lineageFiles) {
        mkdirSync(join(disposable, relative, '..'), { recursive: true })
        copyFileSync(join(root, relative), join(disposable, relative))
      }
      const run = () => spawnSync(process.execPath, [checker, `--root=${disposable}`], {
        cwd: root, encoding: 'utf8'
      })
      expect(run().status).toBe(0)
      const diagnosticsSource = join(disposable, 'scripts/ninjamic-diagnostics.swift')
      const diagnosticsSourceBytes = readFileSync(diagnosticsSource)
      writeFileSync(diagnosticsSource, Buffer.concat([diagnosticsSourceBytes, Buffer.from('\n// stale-source-mutation\n')]))
      const staleDiagnostics = run()
      expect(staleDiagnostics.status).not.toBe(0)
      expect(staleDiagnostics.stderr).toContain('source SHA-256 mismatch (stale binary)')
      writeFileSync(diagnosticsSource, diagnosticsSourceBytes)
      const diagnosticsBinary = join(disposable, 'vendor/bin/ninjamic-diagnostics')
      const diagnosticsBinaryBytes = readFileSync(diagnosticsBinary)
      const mutatedDiagnostics = Buffer.from(diagnosticsBinaryBytes)
      mutatedDiagnostics[mutatedDiagnostics.length - 1] ^= 1
      writeFileSync(diagnosticsBinary, mutatedDiagnostics)
      const diagnosticsMutation = run()
      expect(diagnosticsMutation.status).not.toBe(0)
      expect(diagnosticsMutation.stderr).toContain('binary SHA-256 mismatch')
      writeFileSync(diagnosticsBinary, diagnosticsBinaryBytes)
      const source = join(disposable, 'scripts/audio-play.swift')
      const sourceBytes = readFileSync(source)
      writeFileSync(source, Buffer.concat([sourceBytes, Buffer.from('\n// stale-source-mutation\n')]))
      const stale = run()
      expect(stale.status).not.toBe(0)
      expect(stale.stderr).toContain('source SHA-256 mismatch (stale binary)')
      writeFileSync(source, sourceBytes)
      const binary = join(disposable, 'vendor/bin/audio-play')
      const binaryBytes = readFileSync(binary)
      const mutated = Buffer.from(binaryBytes)
      mutated[mutated.length - 1] ^= 1
      writeFileSync(binary, mutated)
      const binaryMutation = run()
      expect(binaryMutation.status).not.toBe(0)
      expect(binaryMutation.stderr).toContain('binary SHA-256 mismatch')
      writeFileSync(binary, binaryBytes)
      const aecBinary = join(disposable, 'vendor/bin/audio-aec')
      const aecBytes = readFileSync(aecBinary)
      const mutatedAec = Buffer.from(aecBytes)
      mutatedAec[mutatedAec.length - 1] ^= 1
      writeFileSync(aecBinary, mutatedAec)
      const aecMutation = run()
      expect(aecMutation.status).not.toBe(0)
      expect(aecMutation.stderr).toContain('audio-aec.build.json')
      writeFileSync(aecBinary, aecBytes)
      const aecNotices = join(disposable, 'native/audio-aec/THIRD_PARTY_NOTICES.txt')
      const aecNoticesBytes = readFileSync(aecNotices)
      writeFileSync(aecNotices, Buffer.concat([aecNoticesBytes, Buffer.from('\nmutation\n')]))
      const aecNoticesMutation = run()
      expect(aecNoticesMutation.status).not.toBe(0)
      expect(aecNoticesMutation.stderr).toContain('thirdPartyNoticesSha256 mismatch')
      writeFileSync(aecNotices, aecNoticesBytes)
      const aecRebuild = join(disposable, 'scripts/rebuild-native-audio-aec.mjs')
      const aecRebuildBytes = readFileSync(aecRebuild)
      writeFileSync(aecRebuild, Buffer.concat([aecRebuildBytes, Buffer.from('\n// mutation\n')]))
      const aecRebuildMutation = run()
      expect(aecRebuildMutation.status).not.toBe(0)
      expect(aecRebuildMutation.stderr).toContain('rebuildScriptSha256 mismatch')
      writeFileSync(aecRebuild, aecRebuildBytes)
      rmSync(join(disposable, 'vendor/bin/audio-play.build.json'))
      const missingManifest = run()
      expect(missingManifest.status).not.toBe(0)
      expect(missingManifest.stderr).toContain('audio-play.build.json')
      copyFileSync(join(root, 'vendor/bin/audio-play.build.json'), join(disposable, 'vendor/bin/audio-play.build.json'))
      rmSync(join(disposable, 'vendor/bin/ninjamic-diagnostics.build.json'))
      const missingDiagnosticsManifest = run()
      expect(missingDiagnosticsManifest.status).not.toBe(0)
      expect(missingDiagnosticsManifest.stderr).toContain('ninjamic-diagnostics.build.json')
    } finally {
      rmSync(disposable, { recursive: true, force: true })
    }
    const audioSetup = readFileSync(join(root, 'src/main/audioSetup.ts'), 'utf8')
    expect(audioSetup).toContain('packaged NinjaMic diagnostics binary is missing')
    expect(audioSetup).not.toContain("swiftc', ['-O', DIAGNOSTICS_HELPER_SRC")
  }, 15_000)

  it('S64: AEC本体と内包DSPの通知を配布物に同梱する', () => {
    const resources = extraResources()
    expect(resources).toContainEqual({
      from: 'native/audio-aec/LICENSE',
      to: 'licenses/audio-aec-BSD-3.txt'
    })
    expect(resources).toContainEqual({
      from: 'native/audio-aec/THIRD_PARTY_NOTICES.txt',
      to: 'licenses/audio-aec-third-party-notices.txt'
    })
    expect(resources).toContainEqual({
      from: 'native/audio-aec/ABSEIL_LICENSE',
      to: 'licenses/audio-aec-Abseil-Apache-2.txt'
    })
  })

  it('S62-4/S64: edition buildとartifact factoryは11 Swift+AEC materializerをpreflight/package前に実行する', () => {
    const editionBuild = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    const factory = readFileSync(join(root, 'scripts/artifact-factory-lib.mjs'), 'utf8')
    const materializer = join(root, 'scripts/build-required-native-helpers.mjs')
    expect(existsSync(materializer)).toBe(true)
    for (const source of [editionBuild, factory]) {
      expect(source).toContain('build-required-native-helpers.mjs')
    }
    expect(editionBuild.indexOf('build-required-native-helpers.mjs'))
      .toBeLessThan(editionBuild.indexOf('preflight:dist'))
    expect(factory.indexOf('build-required-native-helpers.mjs'))
      .toBeLessThan(factory.indexOf("node_modules/.bin/electron-builder"))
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

  it.skipIf(!existsSync(join(root, 'vendor/drivers/NinjaMic.pkg')))(
    'S6-1: 同梱NinjaMic pkgは個人ownerの永久IDで、旧IDはcleanup scriptにだけ残る',
    () => {
      const pkg = join(root, 'vendor/drivers/NinjaMic.pkg')
      expect(assertNinjaMicPackageRelease(pkg)).toEqual(ninjaMicRelease)
      const dir = mkdtempSync(join(tmpdir(), 'ninjamic-pkg-identity-'))
      const expanded = join(dir, 'expanded')
      try {
        const result = spawnSync('/usr/sbin/pkgutil', ['--expand', pkg, expanded], { encoding: 'utf8' })
        expect(result.status, result.stdout + result.stderr).toBe(0)
        const packageInfo = readFileSync(join(expanded, 'PackageInfo'), 'utf8')
        expect(packageInfo).toContain('identifier="com.takutsuzuki.ninjamic"')
        expect(packageInfo).toContain('id="com.takutsuzuki.ninjamic"')
        expect(packageInfo).not.toContain('jp.ninja')

        const preinstall = readFileSync(join(expanded, 'Scripts/preinstall'), 'utf8')
        const postinstall = readFileSync(join(expanded, 'Scripts/postinstall'), 'utf8')
        expect(preinstall).toContain('check-install-target.sh')
        const installPolicy = readFileSync(join(expanded, 'Scripts/check-install-target.sh'), 'utf8')
        expect(installPolicy).toContain('com.takutsuzuki.ninjamic')
        expect(installPolicy).toContain('refusing to replace foreign')
        expect(postinstall).toContain('pkgutil --forget "$LEGACY_RECEIPT"')
        expect(postinstall).toContain('jp.ninja.ninjamic')
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )

  it('OD-4: whisperモデルは初回自動DLに限定し、配布物に混入させない', () => {
    const froms = extraResources().map((entry) => entry.from)
    expect(froms).not.toContain('data/models')
    expect(froms).not.toContain('data/models/ggml-large-v3-turbo.bin')
  })
})

/**
 * S40-1(AP-26): Hardened Runtime下でマイクを使うためのentitlement宣言。
 *
 * 実地事故2026-08-20: 署名を張り替えた瞬間に既存のTCC許可が要件不一致になり、
 * 再プロンプトが必要になったところで
 * 「requires entitlement com.apple.security.device.audio-input but it is missing」
 * でtccdが拒否 → CoreAudioが全サンプル0を返し続け、15分の会議で自分の声が一切入らなかった。
 * ビルドも署名も成功するため、宣言の側を機械で守る(現物の検査は verify-entitlements.sh)。
 */
describe('S40-1 マイクentitlementの宣言', () => {
  const macBuild = (): { entitlements?: string; entitlementsInherit?: string } => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      build?: { mac?: { entitlements?: string; entitlementsInherit?: string } }
    }
    return pkg.build?.mac ?? {}
  }

  it('build.mac が entitlements と entitlementsInherit を指している', () => {
    const mac = macBuild()
    expect(mac.entitlements).toBe('build/entitlements.mac.plist')
    expect(mac.entitlementsInherit).toBe('build/entitlements.mac.plist')
  })

  it('entitlementsに audio-input と Electron必須の3件が入っている', () => {
    const plist = readFileSync(join(root, 'build/entitlements.mac.plist'), 'utf8')
    for (const key of [
      'com.apple.security.device.audio-input',
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation'
    ]) {
      expect(plist).toContain(key)
    }
  })

  it('配布ビルドが署名の現物検査(verify-entitlements.sh)を必ず通る', () => {
    const script = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    expect(script).toContain('scripts/verify-entitlements.sh')
    const verifier = readFileSync(join(root, 'scripts/verify-entitlements.sh'), 'utf8')
    expect(verifier).toContain('NSSpeechRecognitionUsageDescription')
    // 署名の後に検査する(順序が逆だと未署名を見て通ってしまう)
    expect(script.indexOf('electron-builder')).toBeLessThan(
      script.indexOf('scripts/verify-entitlements.sh')
    )
  })

  it('builder後のCommercialは予期Developer ID/Teamのみ、Personal localは安定identity優先(ad-hocは不在時のfallback)で再署名する', () => {
    const build = readFileSync(join(root, 'scripts/build-edition.sh'), 'utf8')
    const finalizer = readFileSync(join(root, 'scripts/finalize-signature.sh'), 'utf8')
    expect(build).not.toContain('find-identity')
    expect(build).toContain("export CSC_IDENTITY_AUTO_DISCOVERY='false'")
    expect(build.indexOf("export CSC_IDENTITY_AUTO_DISCOVERY='false'")).toBeLessThan(
      build.indexOf('electron-builder')
    )
    expect(build.indexOf('electron-builder')).toBeLessThan(build.indexOf('finalize-signature.sh'))
    expect(build.indexOf('finalize-signature.sh')).toBeLessThan(
      build.indexOf('scripts/verify-entitlements.sh')
    )
    expect(build).toContain('"$edition"')
    expect(finalizer).toContain("JIDO_EXPECTED_TEAM_ID")
    expect(finalizer).toContain('TeamIdentifier=')
    expect(finalizer).toContain('Signature=adhoc')
    expect(finalizer).toContain('1.2.840.113635.100.6.1.13')
    expect(finalizer).toContain('anchor apple generic')
    expect(finalizer).toContain('certificate leaf[subject.OU]')
    expect(finalizer).toContain('(runtime)')
    expect(finalizer).toContain('Timestamp=')
    // AP-92: Personal local prefers the owner's stable Developer ID identity so the
    // Keychain ACL for safeStorage survives rebuilds; ad-hoc is only the fallback.
    expect(finalizer).toContain('JIDO_PERSONAL_CODESIGN_IDENTITY')
    expect(finalizer).toContain('Developer ID Application: ')
    expect(finalizer).toContain('codesign --force --deep --sign "$identity" --options runtime')
    expect(finalizer).toContain('codesign --force --deep --sign - --options runtime')
    expect(finalizer.indexOf('codesign --force --deep --sign - --options runtime')).toBeLessThan(
      finalizer.lastIndexOf('codesign --verify --deep --strict')
    )
  })

  it('現物検査はentitlement表示だけでなくdeep strict署名検証を必須にする', () => {
    const script = readFileSync(join(root, 'scripts/verify-entitlements.sh'), 'utf8')
    expect(script).toContain('codesign --verify --deep --strict')
  })

  it('Personal/Commercialの共通Electron language parity runnerを安定aliasで実行する', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(pkg.scripts['test:e2e:ui-parity']).toContain('playwright.language.config.ts')
    expect(pkg.scripts['test:e2e:language-parity']).toBe(pkg.scripts['test:e2e:ui-parity'])
    expect(existsSync(join(root, 'tests/e2e/sharedUiParity.e2e.ts'))).toBe(true)
    const main = readCompositionRoot()
    expect(main).toMatch(/if \(process\.env\.ELECTRON_RENDERER_URL\)[\s\S]*?else \{\s+window\.loadFile/u)
    expect(main).toContain('providerBootstrap.usePersonalCloudMonitor && !languageUiParityRun')
    expect(main).toContain('const cloudHealth = getCloudHealth()')
    expect(main).toContain("reportEntryFact({ kind: 'unavailable', reason: 'service_unavailable', retry: 'manual' })")
    expect(main).toContain('preferredSystemLanguages: app.getPreferredSystemLanguages()')
    const runner = readFileSync(join(root, 'tests/e2e/sharedUiParity.e2e.ts'), 'utf8')
    expect(runner).toContain('`--lang=${locale}`')
  })
})

describe('S52-9(v2): NinjaMic.pkg の系譜 sidecar は無署名 preflight(v1)と署名・公証済み配布(v2)を区別する', () => {
  const checker = join(root, 'scripts/check-ninjamic-pkg-lineage.mjs')
  const withRoot = (manifest: Record<string, unknown>, pkgSource = join(root, 'vendor/drivers/NinjaMic.pkg')) => {
    const dir = mkdtempSync(join(tmpdir(), 'ninjamic-lineage-'))
    mkdirSync(join(dir, 'vendor/drivers'), { recursive: true })
    copyFileSync(pkgSource, join(dir, 'vendor/drivers/NinjaMic.pkg'))
    writeFileSync(join(dir, 'vendor/drivers/NinjaMic.pkg.build.json'), JSON.stringify(manifest))
    const result = spawnSync(process.execPath, [checker, `--root=${dir}`], { encoding: 'utf8' })
    rmSync(dir, { recursive: true, force: true })
    return result
  }
  const pkgExists = existsSync(join(root, 'vendor/drivers/NinjaMic.pkg'))
  it.skipIf(!pkgExists)('v2 の形をした sidecar でも、pkg に Developer ID Installer 署名が無ければ拒否する', () => {
    const current = JSON.parse(readFileSync(join(root, 'vendor/drivers/NinjaMic.pkg.build.json'), 'utf8'))
    const forged = {
      schemaVersion: 2, artifactId: 'NinjaMic.pkg', sourceRepository: 'jidou-tsuuyaku-drivers',
      driversCommitSha: current.driversCommitSha, packageScriptPath: 'mac/scripts/release/sign-notarize-local.sh',
      packageScriptSha256: 'a'.repeat(64), packageSha256: current.packageSha256,
      packageSignatureStatus: 'developer-id-notarized-stapled', distributionAllowed: true,
      release: { bundleId: 'com.takutsuzuki.ninjamic', version: current.release?.version ?? '0.0.0', build: '0' },
      notarization: { submissionId: 'forged', uploadDate: null }, evidenceSha256: 'b'.repeat(64)
    }
    const result = withRoot(forged)
    if (current.schemaVersion === 2) {
      // 実物が署名済みなら、forged sidecar は sha 一致でも署名状態は本物なので通る。schema 混同だけを検査する
      expect(result.status).toBe(0)
    } else {
      expect(result.status).toBe(1)
      expect(result.stderr).toMatch(/not Developer ID Installer signed/)
    }
  })
  it.skipIf(!pkgExists)('distributionAllowed と署名状態の組合せが矛盾する sidecar は拒否する', () => {
    const current = JSON.parse(readFileSync(join(root, 'vendor/drivers/NinjaMic.pkg.build.json'), 'utf8'))
    const contradictory = { ...current, distributionAllowed: current.schemaVersion === 2 ? false : true }
    const result = withRoot(contradictory)
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/mismatch/)
  })
  it('未知の schemaVersion は拒否する', () => {
    if (!pkgExists) return
    const current = JSON.parse(readFileSync(join(root, 'vendor/drivers/NinjaMic.pkg.build.json'), 'utf8'))
    const result = withRoot({ schemaVersion: 3, artifactId: 'NinjaMic.pkg', packageSha256: current.packageSha256 })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/unknown manifest schemaVersion/)
  })
})
