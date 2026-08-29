import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export const SPEAKER_MODEL_RELATIVE = 'data/models/speaker/eres2netv2_zh.onnx'
export const SPEAKER_MANIFEST_RELATIVE = 'data/models/speaker/eres2netv2_zh.onnx.build.json'
export const SPEAKER_MODEL_AUTHORITY = Object.freeze({
  byteLength: 71441526,
  sha256: 'bf1a75b9930474cf3389ef415e6e5d38ca96fea4a3a00f7e301d080a58ee2239'
})
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

export function verifySpeakerReleaseAssets(root) {
  const modelPath = resolve(root, SPEAKER_MODEL_RELATIVE)
  const manifestPath = resolve(root, SPEAKER_MANIFEST_RELATIVE)
  const info = lstatSync(modelPath)
  if (!info.isFile() || info.isSymbolicLink() || info.size !== SPEAKER_MODEL_AUTHORITY.byteLength) {
    throw new Error('speaker model type/size mismatch')
  }
  const bytes = readFileSync(modelPath)
  if (sha256(bytes) !== SPEAKER_MODEL_AUTHORITY.sha256) throw new Error('speaker model SHA-256 mismatch')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const exactKeys = ['artifactId', 'distributionLicenseReview', 'model', 'schemaVersion', 'sourceKind', 'technicalPackagingAllowed']
  if (JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify(exactKeys) ||
    manifest.schemaVersion !== 1 || manifest.artifactId !== 'eres2netv2_zh.onnx' ||
    manifest.sourceKind !== 'owner-local-canonical-blob' ||
    manifest.distributionLicenseReview !== 'PENDING_OWNER_BACKLOG' ||
    manifest.technicalPackagingAllowed !== true ||
    JSON.stringify(manifest.model) !== JSON.stringify(SPEAKER_MODEL_AUTHORITY)) {
    throw new Error('speaker model manifest authority mismatch')
  }
  return manifest
}
