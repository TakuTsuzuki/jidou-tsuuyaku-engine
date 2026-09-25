const { lstatSync } = require('node:fs')
const { resolve } = require('node:path')
const { build: baseBuild } = require('./package.json')

const edition = process.env.JIDO_EDITION
if (edition !== 'personal' && edition !== 'commercial') {
  throw new Error('JIDO_EDITION must be personal or commercial when packaging')
}

const dependencyOnlyCommercialArtifact = edition === 'commercial' && (
  process.env.JIDO_COMMERCIAL_SANDBOX_ARTIFACT === '1' ||
  process.env.JIDO_COMMERCIAL_LIVE_ARTIFACT === '1'
)
const customerCommercialArtifact = edition === 'commercial' && !dependencyOnlyCommercialArtifact
let commercialRuntimeResource
if (customerCommercialArtifact) {
  const input = process.env.JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH
  if (!input) throw new Error('Commercial customer packaging requires generated runtime config resource')
  const absolute = resolve(input)
  let info
  try {
    info = lstatSync(absolute)
  } catch {
    throw new Error('Commercial runtime config resource is missing')
  }
  if (!info.isFile() || info.isSymbolicLink()) {
    throw new Error('Commercial runtime config resource must be a physical file')
  }
  commercialRuntimeResource = { from: absolute, to: 'commercial-runtime-config.v1.json' }
}

// AP-124: build-edition.sh が書いたビルドの出所。install-personal.sh は出所の無い導入物を拒む。
const provenancePath = process.env.JIDO_BUILD_PROVENANCE_PATH
const provenanceResource = provenancePath
  ? { from: resolve(provenancePath), to: 'build-provenance.json' }
  : undefined

/**
 * P-09: electron-builder profile.  The renderer/main source selection happens
 * during electron-vite compilation; this profile only gives each resulting
 * distributable an isolated output directory and unambiguous artifact name.
 */
module.exports = {
  afterPack: async context => {
    const { assertCurrentSpeechResources } = await import('./scripts/current-speech-boundary.mjs')
    await assertCurrentSpeechResources(context.appOutDir + '/自動通訳くん.app/Contents/Resources')
  },
  ...baseBuild,
  // The Electron runtime is already installed by npm. Referencing it directly
  // keeps a local Personal build reproducible even when the builder download
  // cache is unavailable (for example, an offline demo Mac).
  electronDist: 'node_modules/electron/dist',
  directories: { output: `dist/${edition}` },
  extraResources: [
    ...(baseBuild.extraResources ?? []),
    ...(commercialRuntimeResource ? [commercialRuntimeResource] : []),
    ...(provenanceResource ? [provenanceResource] : [])
  ],
  // Package only the compile output. In particular, a previous edition under
  // dist/ must never be recursively absorbed into the next edition's asar.
  files: ['out/**/*', 'package.json'],
  // A local Personal demo is handed off as a double-clickable .app. DMG
  // creation needs hdiutil device attachment and is therefore a release
  // packaging concern, not a prerequisite for this unsigned local build.
  mac: {
    ...baseBuild.mac,
    target: 'dir',
    ...(customerCommercialArtifact
      ? {
          extendInfo: {
            ...(baseBuild.mac?.extendInfo ?? {}),
            CFBundleURLTypes: [{
              CFBundleURLName: '自動通訳くん Commercial OAuth callback',
              CFBundleURLSchemes: ['jidotsuyaku']
            }]
          }
        }
      : {})
  },
  artifactName: `jido-tsuyaku-kun-${edition}-\${version}-\${arch}.\${ext}`
}
