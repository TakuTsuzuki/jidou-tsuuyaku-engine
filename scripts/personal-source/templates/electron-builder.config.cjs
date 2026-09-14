const { build: baseBuild } = require('./package.json')

module.exports = {
  afterPack: async context => {
    const { assertCurrentSpeechResources } = await import('./scripts/current-speech-boundary.mjs')
    await assertCurrentSpeechResources(context.appOutDir + '/自動通訳くん.app/Contents/Resources')
  },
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
