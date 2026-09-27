import { defineConfig } from '@playwright/test'
import languageConfig from './playwright.language.config'

// Explicit hardware acceptance, separate from the fixture-only UI parity suite.
export default defineConfig({
  ...languageConfig,
  testMatch: ['standaloneSpeech.e2e.ts', 'virtualMic.e2e.ts', 'consecutiveStartGuard.e2e.ts'],
  outputDir: 'test-results/standalone-speech/playwright'
})
