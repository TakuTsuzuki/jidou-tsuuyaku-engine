#!/usr/bin/env node
/**
 * 署名・公証・staple 済み NinjaMic.pkg を `vendor/drivers/` へ同梱する(配布 build 用)。
 *
 *   node scripts/materialize-ninjamic-signed-pkg.mjs --pkg <NinjaMic-signed.pkg> --evidence <release-evidence.json>
 *
 * 受け入れ条件(1 つでも欠けると拒否):
 *   - pkg の Developer ID Installer 署名(Team VBN3263YRU)と secure timestamp
 *   - `xcrun stapler validate` が通る(公証チケットが貼られている)
 *   - payload の driver bundle が Developer ID Application で署名され、`codesign --verify --strict` が通る
 *   - payload の Info.plist / Scripts/target.plist が `src/shared/generated/ninjaMicRelease.json` と一致
 *   - evidence JSON(drivers/mac/scripts/release/sign-notarize-local.sh の出力)の stapledPkgSha256 が pkg と一致し、
 *     notarization.status が Accepted、issues が無い
 *   - evidence の driversCommitSha が drivers checkout の HEAD と一致し、drivers は clean
 * 結果: vendor/drivers/NinjaMic.pkg(置換)と NinjaMic.pkg.build.json(schemaVersion 2、distributionAllowed: true)
 */
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { assertNinjaMicPackageRelease } from './check-ninjamic-release.mjs'

const args = process.argv.slice(2)
const value = (flag) => { const i = args.indexOf(flag); if (i < 0 || !args[i + 1]) throw new Error(`usage: --pkg <pkg> --evidence <json>`); return resolve(args[i + 1]) }
const pkgPath = value('--pkg')
const evidencePath = value('--evidence')
const engineRoot = resolve(import.meta.dirname, '..')
const TEAM = 'VBN3263YRU'
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const run = (file, argv) => execFileSync(file, argv, { encoding: 'utf8', env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin' } })
const git = (root, argv) => run('/usr/bin/git', ['-C', root, ...argv]).trim()

const pkg = readFileSync(pkgPath)
const pkgSha = sha256(pkg)
const evidence = JSON.parse(readFileSync(evidencePath, 'utf8'))
if (evidence.artifactType !== 'NinjaMicSignedPackageEvidence' || evidence.schemaVersion !== 1) throw new Error('evidence shape rejected')
if (evidence.stapledPkgSha256 !== pkgSha) throw new Error('evidence stapledPkgSha256 does not match the pkg bytes')
if (evidence.notarization?.status !== 'Accepted' || (evidence.notarization?.issues ?? null) !== null) throw new Error('evidence: notarization is not an accepted, issue-free run')
if (evidence.signing?.teamId !== TEAM || evidence.signing?.hardenedRuntime !== true || evidence.signing?.secureTimestamp !== true) throw new Error('evidence: signing policy rejected')
if (!/^[a-f0-9]{40,64}$/.test(evidence.driversCommitSha ?? '')) throw new Error('evidence: driversCommitSha missing')

const engineCommon = git(engineRoot, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
const driversRoot = realpathSync(process.env.JIDO_DRIVERS_SOURCE_ROOT ?? resolve(realpathSync(dirname(engineCommon)), '..', 'drivers'))
if (git(driversRoot, ['rev-parse', '--verify', 'HEAD^{commit}']) !== evidence.driversCommitSha) throw new Error('drivers HEAD differs from the evidence commit')
if (git(driversRoot, ['status', '--porcelain', '--untracked-files=no']) !== '') throw new Error('drivers source repository must be clean')

const signature = run('/usr/sbin/pkgutil', ['--check-signature', pkgPath])
if (!signature.includes('Developer ID Installer') || !signature.includes('trusted timestamp')) throw new Error('pkg is not Developer ID Installer signed with a trusted timestamp')
const staple = spawnSync('/usr/bin/xcrun', ['stapler', 'validate', pkgPath], { encoding: 'utf8' })
if (staple.status !== 0) throw new Error(`stapler validate failed: ${staple.stdout}${staple.stderr}`)
const spctl = spawnSync('/usr/sbin/spctl', ['-a', '-vv', '-t', 'install', pkgPath], { encoding: 'utf8' })
if (spctl.status !== 0 || !`${spctl.stdout}${spctl.stderr}`.includes('accepted')) throw new Error(`Gatekeeper rejected the pkg: ${spctl.stdout}${spctl.stderr}`)
const release = assertNinjaMicPackageRelease(pkgPath)

const scratch = mkdtempSync(join(tmpdir(), 'ninjamic-signed-'))
try {
  const expanded = join(scratch, 'expanded')
  run('/usr/sbin/pkgutil', ['--expand-full', pkgPath, expanded])
  const bundle = join(expanded, 'Payload/Library/Audio/Plug-Ins/HAL/NinjaMic.driver')
  run('/usr/bin/codesign', ['--verify', '--strict', '--deep', bundle])
  const details = spawnSync('/usr/bin/codesign', ['-dvv', bundle], { encoding: 'utf8' })
  const info = `${details.stdout}${details.stderr}`
  if (!info.includes('Authority=Developer ID Application: Taku Tsuzuki (VBN3263YRU)') || !info.includes(`TeamIdentifier=${TEAM}`) || !info.includes('(runtime)')) throw new Error('payload bundle is not Developer ID / hardened runtime signed')
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

const destinationRoot = resolve(engineRoot, 'vendor/drivers')
mkdirSync(destinationRoot, { recursive: true })
for (const stale of ['NinjaMic.pkg', 'NinjaMic.pkg.build.json']) if (existsSync(join(destinationRoot, stale))) unlinkSync(join(destinationRoot, stale))
copyFileSync(pkgPath, join(destinationRoot, 'NinjaMic.pkg'))
const manifest = {
  schemaVersion: 2,
  artifactId: 'NinjaMic.pkg',
  sourceRepository: 'jidou-tsuuyaku-drivers',
  driversCommitSha: evidence.driversCommitSha,
  packageScriptPath: 'mac/scripts/release/sign-notarize-local.sh',
  packageScriptSha256: sha256(readFileSync(join(driversRoot, 'mac/scripts/release/sign-notarize-local.sh'))),
  packageSha256: pkgSha,
  packageSignatureStatus: 'developer-id-notarized-stapled',
  distributionAllowed: true,
  release: { bundleId: release.bundleId, version: release.version, build: release.build },
  notarization: { submissionId: evidence.notarization.submissionId, uploadDate: evidence.notarization.uploadDate ?? null },
  evidenceSha256: sha256(readFileSync(evidencePath))
}
writeFileSync(join(destinationRoot, 'NinjaMic.pkg.build.json'), `${JSON.stringify(manifest, null, 2)}\n`)
execFileSync(process.execPath, [resolve(engineRoot, 'scripts/check-ninjamic-pkg-lineage.mjs')], { cwd: engineRoot, stdio: 'inherit' })
