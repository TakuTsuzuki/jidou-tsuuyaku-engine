// @ts-ignore JavaScript build policy is shared with the Personal export.
import { currentSpeechBoundary } from './scripts/current-speech-boundary.mjs'
import { relative, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

const aliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@edition/main': resolve(__dirname, 'src/main/personal/edition.ts'),
  '@edition/credentialWorker': resolve(__dirname, 'src/main/personal/credentialWorker.ts'),
  '@edition/preload': resolve(__dirname, 'src/preload/personal/edition.ts'),
  '@edition/renderer': resolve(__dirname, 'src/renderer/src/personal/edition.tsx')
}

function personalBundleGuard(role: 'main' | 'preload' | 'renderer'): Plugin {
  return {
    name: `personal-bundle-guard:${role}`,
    generateBundle(_, bundle) {
      const forbiddenModuleIds = Object.values(bundle)
        .filter((entry): entry is Extract<(typeof bundle)[string], { type: 'chunk' }> => entry.type === 'chunk')
        .flatMap((entry) => entry.moduleIds)
        .map((id) => relative(__dirname, id).replaceAll('\\', '/'))
        .filter((id) => id.includes('/commercial/'))
      if (forbiddenModuleIds.length > 0) {
        throw new Error(`Personal ${role} bundle resolved forbidden modules:\n${forbiddenModuleIds.join('\n')}`)
      }
      this.emitFile({
        type: 'asset',
        fileName: 'edition-bundle-manifest.json',
        source: `${JSON.stringify({ edition: 'personal', role, commercialModuleIds: [] }, null, 2)}\n`
      })
    }
  }
}

export default defineConfig({
  main: {
    plugins: [currentSpeechBoundary(), externalizeDepsPlugin(), personalBundleGuard('main')],
    resolve: { alias: aliases },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/bootstrap.ts') },
        output: { chunkFileNames: '[name]-[hash].js' }
      }
    }
  },
  preload: {
    plugins: [currentSpeechBoundary(), externalizeDepsPlugin(), personalBundleGuard('preload')],
    resolve: { alias: aliases }
  },
  renderer: {
    plugins: [currentSpeechBoundary(), react(), personalBundleGuard('renderer')],
    resolve: { alias: aliases }
  }
})
