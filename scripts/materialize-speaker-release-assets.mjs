#!/usr/bin/env node
import { constants, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  SPEAKER_MANIFEST_RELATIVE, SPEAKER_MODEL_AUTHORITY, SPEAKER_MODEL_RELATIVE, sha256,
  verifySpeakerReleaseAssets
} from './speaker-release-assets-lib.mjs'

if (process.argv.length !== 2) throw new Error('materialize-speaker-release-assets.mjs accepts no arguments')
const root = resolve(import.meta.dirname, '..')
const { execFileSync } = await import('node:child_process')
const commonGitDirectory = execFileSync('/usr/bin/git', [
  '-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir'
], { encoding: 'utf8', env: { LANG: 'C', LC_ALL: 'C', PATH: '/usr/bin:/bin' } }).trim()
const canonicalRoot = realpathSync(resolve(commonGitDirectory, '..'))
const source = resolve(canonicalRoot, SPEAKER_MODEL_RELATIVE)
const sourceInfo = lstatSync(source)
if (!sourceInfo.isFile() || sourceInfo.isSymbolicLink() || sourceInfo.size !== SPEAKER_MODEL_AUTHORITY.byteLength ||
  sha256(readFileSync(source)) !== SPEAKER_MODEL_AUTHORITY.sha256) {
  throw new Error('canonical local speaker model authority mismatch')
}
const target = resolve(root, SPEAKER_MODEL_RELATIVE)
const manifestPath = resolve(root, SPEAKER_MANIFEST_RELATIVE)
const manifest = {
  schemaVersion: 1,
  artifactId: 'eres2netv2_zh.onnx',
  sourceKind: 'owner-local-canonical-blob',
  model: SPEAKER_MODEL_AUTHORITY,
  technicalPackagingAllowed: true,
  distributionLicenseReview: 'PENDING_OWNER_BACKLOG'
}
mkdirSync(dirname(target), { recursive: true })
if (!existsSync(target)) copyFileSync(source, target, constants.COPYFILE_EXCL)
else if (sha256(readFileSync(target)) !== SPEAKER_MODEL_AUTHORITY.sha256) throw new Error('speaker model destination contains stale bytes')
if (!existsSync(manifestPath)) writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
verifySpeakerReleaseAssets(root)
process.stdout.write(`OK ${SPEAKER_MODEL_RELATIVE} sha256=${SPEAKER_MODEL_AUTHORITY.sha256}\n`)
