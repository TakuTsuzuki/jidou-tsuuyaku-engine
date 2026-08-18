const { build: baseBuild } = require('./package.json')

const edition = process.env.JIDO_EDITION
if (edition !== 'personal' && edition !== 'commercial') {
  throw new Error('JIDO_EDITION must be personal or commercial when packaging')
}

/**
 * P-09: electron-builder profile.  The renderer/main source selection happens
 * during electron-vite compilation; this profile only gives each resulting
 * distributable an isolated output directory and unambiguous artifact name.
 */
module.exports = {
  ...baseBuild,
  // The Electron runtime is already installed by npm. Referencing it directly
  // keeps a local Personal build reproducible even when the builder download
  // cache is unavailable (for example, an offline demo Mac).
  electronDist: 'node_modules/electron/dist',
  directories: { output: `dist/${edition}` },
  // Package only the compile output. In particular, a previous edition under
  // dist/ must never be recursively absorbed into the next edition's asar.
  files: ['out/**/*', 'package.json'],
  // A local Personal demo is handed off as a double-clickable .app. DMG
  // creation needs hdiutil device attachment and is therefore a release
  // packaging concern, not a prerequisite for this unsigned local build.
  mac: { ...baseBuild.mac, target: 'dir' },
  artifactName: `jido-tsuyaku-kun-${edition}-\${version}-\${arch}.\${ext}`
}
