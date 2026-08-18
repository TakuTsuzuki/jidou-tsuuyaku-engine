import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

const edition = process.env.JIDO_EDITION === 'commercial' ? 'commercial' : 'personal'

export default defineConfig({
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@edition/main': resolve(__dirname, `src/main/${edition}/edition.ts`),
      '@edition/renderer': resolve(__dirname, `src/renderer/src/${edition}/edition.tsx`)
    }
  },
  test: {
    include: ['tests/**/*.test.ts']
  }
})
