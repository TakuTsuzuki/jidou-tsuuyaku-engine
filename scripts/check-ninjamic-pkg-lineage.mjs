#!/usr/bin/env node
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const rootArg = process.argv.find((arg) => arg.startsWith('--root='))
if (process.argv.length !== (rootArg ? 3 : 2)) throw new Error('usage: check-ninjamic-pkg-lineage.mjs [--root=<engine-root>]')
const root = resolve(rootArg ? rootArg.slice('--root='.length) : process.cwd())
const pkgPath = resolve(root, 'vendor/drivers/NinjaMic.pkg')
const manifestPath = resolve(root, 'vendor/drivers/NinjaMic.pkg.build.json')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

try {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const pkg = readFileSync(pkgPath)
  if (sha256(pkg) !== manifest.packageSha256) throw new Error('package SHA-256 mismatch')
  const signatureProbe = spawnSync('/usr/sbin/pkgutil', ['--check-signature', pkgPath], { encoding: 'utf8' })
  const signature = `${signatureProbe.stdout ?? ''}${signatureProbe.stderr ?? ''}`
  const payload = execFileSync('/usr/sbin/pkgutil', ['--payload-files', pkgPath], { encoding: 'utf8' })
  if (!payload.split('\n').includes('./Library/Audio/Plug-Ins/HAL/NinjaMic.driver/Contents/Info.plist')) {
    throw new Error('NinjaMic package payload identity path is missing')
  }
  const common = manifest.artifactId === 'NinjaMic.pkg' && manifest.sourceRepository === 'jidou-tsuuyaku-drivers' &&
    /^[a-f0-9]{40,64}$/.test(manifest.driversCommitSha) && /^[a-f0-9]{64}$/.test(manifest.packageScriptSha256) &&
    /^[a-f0-9]{64}$/.test(manifest.packageSha256)
  if (manifest.schemaVersion === 1) {
    // ローカル preflight: 無署名 pkg。配布不可
    const exactKeys = [
      'artifactId', 'distributionAllowed', 'driversCommitSha', 'packageScriptPath',
      'packageScriptSha256', 'packageSha256', 'packageSignatureStatus', 'schemaVersion',
      'sourceRepository'
    ]
    if (JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(exactKeys) || !common ||
      manifest.packageScriptPath !== 'mac/scripts/package.sh' ||
      manifest.packageSignatureStatus !== 'unsigned-local-preflight' ||
      manifest.distributionAllowed !== false) throw new Error('manifest shape/owner mismatch')
    if (!signature.includes('Status: no signature')) throw new Error('local preflight package unexpectedly has a distribution signature')
    process.stdout.write(`OK vendor/drivers/NinjaMic.pkg commit=${manifest.driversCommitSha} sha256=${manifest.packageSha256} distributionAllowed=false\n`)
  } else if (manifest.schemaVersion === 2) {
    // 配布: Developer ID Installer 署名 + 公証 + staple 済み(materialize-ninjamic-signed-pkg.mjs が検査して書く)
    const exactKeys = [
      'artifactId', 'distributionAllowed', 'driversCommitSha', 'evidenceSha256', 'notarization', 'packageScriptPath',
      'packageScriptSha256', 'packageSha256', 'packageSignatureStatus', 'release', 'schemaVersion', 'sourceRepository'
    ]
    if (JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(exactKeys) || !common ||
      manifest.packageScriptPath !== 'mac/scripts/release/sign-notarize-local.sh' ||
      manifest.packageSignatureStatus !== 'developer-id-notarized-stapled' ||
      manifest.distributionAllowed !== true || typeof manifest.notarization?.submissionId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(manifest.evidenceSha256 ?? '')) throw new Error('signed manifest shape/owner mismatch')
    if (!signature.includes('Developer ID Installer') || !signature.includes('trusted timestamp')) throw new Error('distribution package is not Developer ID Installer signed')
    const staple = spawnSync('/usr/bin/xcrun', ['stapler', 'validate', pkgPath], { encoding: 'utf8' })
    if (staple.status !== 0) throw new Error('distribution package has no valid notarization ticket')
    process.stdout.write(`OK vendor/drivers/NinjaMic.pkg commit=${manifest.driversCommitSha} sha256=${manifest.packageSha256} distributionAllowed=true notarized=${manifest.notarization.submissionId}\n`)
  } else {
    throw new Error('unknown manifest schemaVersion')
  }
} catch (error) {
  process.stderr.write(`NG vendor/drivers/NinjaMic.pkg lineage: ${error instanceof Error ? error.message : 'invalid'}\n`)
  process.exit(1)
}
