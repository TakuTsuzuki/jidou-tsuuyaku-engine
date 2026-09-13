import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './tests/e2e',
  testMatch: [
    'sharedUiParity.e2e.ts',
    'headerLanguageReturn.e2e.ts',
    'commercialHeaderUx.e2e.ts',
    'transcriptDisplay.e2e.ts',
    'captionRail.e2e.ts',
    'shortcuts.e2e.ts',
    'meetingActivity.e2e.ts',
    'meetingIdle.e2e.ts',
    'liveMinutesUsability.e2e.ts',
    'uiLanguage.e2e.ts',
    'pricingWalkthrough.e2e.ts',
    'tipGameDemo.e2e.ts',
    'designLint.e2e.ts'
  ],
  fullyParallel: false,
  workers: 1,
  timeout: 180_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  outputDir: 'test-results/language-parity/playwright'
})
