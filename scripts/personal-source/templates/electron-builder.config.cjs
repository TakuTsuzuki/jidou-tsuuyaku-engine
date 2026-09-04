const { build: baseBuild } = require('./package.json')

module.exports = {
  ...baseBuild,
  electronDist: 'node_modules/electron/dist',
  directories: { output: 'dist/personal' },
  files: ['out/**/*', 'package.json'],
  mac: {
    ...baseBuild.mac,
    target: 'dir'
  },
  artifactName: 'jido-tsuyaku-kun-personal-${version}-${arch}.${ext}'
}
