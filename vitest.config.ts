import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const edition = process.env.JIDO_EDITION === 'commercial' ? 'commercial' : 'personal'
const aliases = {
  '@shared': resolve(__dirname, 'src/shared'),
  '@edition/main': resolve(__dirname, `src/main/${edition}/edition.ts`),
  '@edition/preload': resolve(__dirname, `src/preload/${edition}/edition.ts`),
  '@edition/renderer': resolve(__dirname, `src/renderer/src/${edition}/edition.tsx`)
}

export default defineConfig({
  resolve: {
    alias: {
      ...aliases
    }
  },
  test: {
    projects: [
      {
        resolve: { alias: aliases },
        test: {
          name: 'node',
          include: ['tests/**/*.test.ts'],
          environment: 'node'
        }
      },
      {
        resolve: { alias: aliases },
        test: {
          name: 'renderer',
          include: ['tests/**/*.test.tsx'],
          environment: 'jsdom',
          setupFiles: ['tests/setup/renderer.ts']
        }
      }
    ]
  }
})
