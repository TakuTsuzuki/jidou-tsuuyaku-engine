// @ts-ignore JavaScript build policy is shared with the Personal export.
import { currentSpeechBoundary } from './scripts/current-speech-boundary.mjs'
import { relative, resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

type Edition = 'personal' | 'commercial'

const edition = (() => {
  const value = process.env.JIDO_EDITION ?? 'personal'
  if (value === 'personal' || value === 'commercial') return value
  throw new Error(`JIDO_EDITION must be personal or commercial (received ${value})`)
})()

const aliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@edition/main': resolve(__dirname, `src/main/${edition}/edition.ts`),
  '@edition/credentialWorker': resolve(__dirname, `src/main/${edition}/credentialWorker.ts`),
  '@edition/preload': resolve(__dirname, `src/preload/${edition}/edition.ts`),
  '@edition/renderer': resolve(__dirname, `src/renderer/src/${edition}/edition.tsx`)
}

/**
 * P-09: Rollup sees the module graph after aliases have been resolved. Failing
 * the build here means an accidental direct import from commercial/ cannot
 * silently turn into a Personal distribution. The small manifest lets the
 * distributable preflight repeat that assertion without source-tree access.
 */
function editionBundleGuard(role: 'main' | 'preload' | 'renderer', selectedEdition: Edition): Plugin {
  return {
    name: `edition-bundle-guard:${role}`,
    generateBundle(_, bundle) {
      const commercialModuleIds = Object.values(bundle)
        .filter((entry): entry is Extract<(typeof bundle)[string], { type: 'chunk' }> => entry.type === 'chunk')
        .flatMap((entry) => entry.moduleIds)
        // Do not embed an owner's absolute workspace path into the shipped app.
        .map((id) => relative(__dirname, id).replaceAll('\\', '/'))
        .filter(
          (id) =>
            id.includes('src/main/commercial/') ||
            id.includes('src/preload/commercial/') ||
            id.includes('src/renderer/src/commercial/')
        )

      if (selectedEdition === 'personal' && commercialModuleIds.length > 0) {
        throw new Error(
          `Personal ${role} bundle resolved Commercial modules:\n${commercialModuleIds.join('\n')}`
        )
      }
      if (selectedEdition === 'commercial' && commercialModuleIds.length === 0) {
        throw new Error(`Commercial ${role} bundle did not resolve its Commercial entry module`)
      }

      this.emitFile({
        type: 'asset',
        fileName: 'edition-bundle-manifest.json',
        source: `${JSON.stringify({ edition: selectedEdition, role, commercialModuleIds }, null, 2)}\n`
      })
    }
  }
}

export default defineConfig({
  main: {
    plugins: [currentSpeechBoundary(), externalizeDepsPlugin(), editionBundleGuard('main', edition)],
    resolve: { alias: aliases },
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'src/main/bootstrap.ts') },
        // S55: index.js must stay a tiny guard. Keeping dynamic chunks beside
        // it preserves the existing __dirname-relative preload/renderer paths.
        output: { chunkFileNames: '[name]-[hash].js' }
      }
    }
  },
  preload: {
    plugins: [currentSpeechBoundary(), externalizeDepsPlugin(), editionBundleGuard('preload', edition)],
    resolve: { alias: aliases }
  },
  renderer: {
    plugins: [currentSpeechBoundary(), react(), editionBundleGuard('renderer', edition)],
    resolve: { alias: aliases }
  }
})
