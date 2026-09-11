import { posix } from 'node:path'

export const PERSONAL_EXPORT_SCHEMA_VERSION = 1
export const PERSONAL_DOWNSTREAM_REPOSITORY = 'TakuTsuzuki/jidou-tsuuyaku-personal'

const SOURCE_PREFIXES = Object.freeze(['build/', 'src/'])
const SOURCE_EXACT = new Set([
  '.githooks/pre-push',
  '.gitignore',
  '.npmrc',
  '.nvmrc',
  'LICENSE',
  'NOTICE',
  'SECURITY.md',
  'package-lock.json',
  'playwright.language.config.ts',
  'tsconfig.json',
  'vitest.config.ts'
])

const PERSONAL_SCRIPT_EXACT = new Set([
  'scripts/audio-feed.swift',
  'scripts/audio-monitor.swift',
  'scripts/audio-play.swift',
  'scripts/audio-record.swift',
  'scripts/audio-setup.swift',
  'scripts/audio-tap.swift',
  'scripts/build-native-audio-feed.mjs',
  'scripts/build-native-audio-play.mjs',
  'scripts/build-native-audio-record.mjs',
  'scripts/build-native-audio-setup.mjs',
  'scripts/build-native-audio-tap.mjs',
  'scripts/build-native-audio-aec.mjs',
  'scripts/build-native-fn-listener.mjs',
  'scripts/build-native-lib.mjs',
  'scripts/build-native-llm-apple.mjs',
  'scripts/build-native-ninjamic-diagnostics.mjs',
  'scripts/build-native-stt-apple.mjs',
  'scripts/build-native-translate-apple.mjs',
  'scripts/build-native-tts-apple.mjs',
  'scripts/build-required-native-helpers.mjs',
  'scripts/calibrate-diarize.ts',
  'scripts/check-ninjamic-pkg-lineage.mjs',
  'scripts/check-ninjamic-release.mjs',
  'scripts/check-required-native-helpers.mjs',
  'scripts/check-speaker-release-assets.mjs',
  'scripts/check-whisper-release-assets.mjs',
  'scripts/debug-companion.ts',
  'scripts/dev-clean.sh',
  'scripts/download-models.sh',
  'scripts/finalize-signature.sh',
  'scripts/fn-listener.swift',
  'scripts/llm-apple.swift',
  'scripts/install-git-hooks.mjs',
  'scripts/materialize-ninjamic-pkg.mjs',
  'scripts/materialize-speaker-release-assets.mjs',
  'scripts/materialize-whisper-release-assets.mjs',
  'scripts/ninjamic-diagnostics.swift',
  'scripts/preflight-dist.sh',
  'scripts/rebuild-native-audio-aec.mjs',
  'scripts/simul-replay.ts',
  'scripts/speaker-embed-helper.cjs',
  'scripts/speaker-release-assets-lib.mjs',
  'scripts/test-listen-local.ts',
  'scripts/test-local-stack.ts',
  'scripts/test-tap.ts',
  'scripts/test-translate-local.ts',
  'scripts/stt-apple.swift',
  'scripts/sync-ninjamic-release.mjs',
  'scripts/tooling/audio-aec/meson',
  'scripts/translate-apple.swift',
  'scripts/tts-apple.swift',
  'scripts/verify-entitlements.sh',
  'scripts/verify-personal-billing.mjs',
  'scripts/whisper-release-assets-lib.mjs'
])

// Keep the Personal export closed over exactly the checked-in AEC build inputs.
// A prefix allowlist would silently publish future native payloads, including target/.
const PERSONAL_NATIVE_EXACT = new Set([
  'native/audio-aec/ABSEIL_LICENSE',
  'native/audio-aec/Cargo.lock',
  'native/audio-aec/Cargo.toml',
  'native/audio-aec/LICENSE',
  'native/audio-aec/THIRD_PARTY_NOTICES.txt',
  'native/audio-aec/prebuilt/macos-arm64/audio-aec',
  'native/audio-aec/prebuilt/macos-arm64/build-receipt.json',
  'native/audio-aec/prebuilt/macos-arm64/manifest.json',
  'native/audio-aec/src/main.rs',
  'native/audio-aec/vendor/meson-package-cache/abseil-cpp-20240722.0.tar.gz',
  'native/audio-aec/vendor/meson-package-cache/abseil-cpp_20240722.0-3_patch.zip'
])

export const PERSONAL_TEST_FILES = Object.freeze([
  'tests/audioFeedNative.test.ts',
  'tests/audioMonitor.test.ts',
  'tests/audioSelfTest.test.ts',
  'tests/nativeAudioPlayFormat.test.ts',
  'tests/nativeNinjaMicToken.test.ts',
  'tests/ninjaMicIdentity.test.ts',
  'tests/ninjaMicUpdate.test.ts',
  'tests/ninjaMicRelease.test.ts',
  'tests/redesign/ninjaMicWriteReceiptV2.test.ts',
  'tests/appleFmOwnership.test.ts',
  'tests/appleTtsOwnership.test.ts',
  'tests/bootstrapFailure.test.ts',
  'tests/cartesiaErrorOwnershipReview.test.ts',
  'tests/audioJournal.test.ts',
  'tests/captionProjection.test.ts',
  'tests/cloudHealth.test.ts',
  'tests/coreLanguages.test.ts',
  'tests/historyArtifactOwnership.test.ts',
  'tests/langs.test.ts',
  'tests/languageReturnOwnershipAudit.test.ts',
  'tests/llmTier.test.ts',
  'tests/localTranslationReadiness.test.ts',
  'tests/meetingActivity.test.ts',
  'tests/meetingActivityBar.test.tsx',
  'tests/meetingIdle.test.ts',
  'tests/meetingIdleController.test.ts',
  'tests/meetingIdleWarning.test.tsx',
  'tests/meetingLog.test.ts',
  'tests/meetingProcessingMode.test.ts',
  'tests/meetingStopBoundary.test.ts',
  'tests/minutesDetail.test.ts',
  'tests/liveMinutesUsability.test.ts',
  'tests/liveMinutesCoverage.test.ts',
  'tests/minutesLanguage.test.ts',
  'tests/personalBillingAuthority.test.ts',
  'tests/personalBillingEdition.test.ts',
  'tests/processingState.test.ts',
  'tests/processingStateOwner.test.ts',
  'tests/providerLifetimeAudit.test.ts',
  'tests/recordingOptIn.test.ts',
  'tests/redesign/meetingCommandOrdering.test.ts',
  'tests/redesign/meetingStopRetry.test.ts',
  'tests/retention.test.ts',
  'tests/responsiveLayout.test.ts',
  'tests/segmentMerge.test.ts',
  'tests/sentenceEnd.test.ts',
  'tests/sessionLog.test.ts',
  'tests/settingsSaveOwnershipAudit.test.tsx',
  'tests/settingsLanguageIndependentReview.test.tsx',
  'tests/settingsStore.test.ts',
  'tests/settingsMeetingIndicator.test.tsx',
  'tests/uiCopyCoverage.test.ts',
  'tests/uiLanguage.test.tsx'
])

const PERSONAL_TEST_SUPPORT_FILES = new Set([
  'tests/fixtures/audioFeedApi.swift',
  'tests/fixtures/audioMonitorApi.swift',
  'tests/setup/renderer.ts',
  'tests/fixtures/languageCatalog.ts',
  'tests/helpers/compositionRoot.ts',
  'tests/helpers/listenSttMock.ts',
  'tests/helpers/llmMock.ts',
  'tests/helpers/settingsMock.ts',
  'tests/helpers/translatorMock.ts'
])

const COMMERCIAL_EXCLUSIVE_PREFIXES = Object.freeze([
  'src/main/commercial/',
  'src/preload/commercial/',
  'src/renderer/src/commercial/'
])

const COMMERCIAL_EXCLUSIVE_EXACT = new Set([
  '.env.commercial.example',
  'scripts/materialize-commercial-runtime-config.ts'
])

function safeRepositoryPath(path) {
  return typeof path === 'string' &&
    path.length > 0 &&
    !path.startsWith('/') &&
    !path.includes('\\') &&
    path === posix.normalize(path) &&
    path !== '..' &&
    !path.startsWith('../') &&
    !path.includes('/../')
}

function commercialExclusive(path) {
  if (COMMERCIAL_EXCLUSIVE_EXACT.has(path)) return true
  if (COMMERCIAL_EXCLUSIVE_PREFIXES.some((prefix) => path.startsWith(prefix))) return true
  if (path.startsWith('scripts/e2e/') && posix.basename(path).toLowerCase().includes('commercial')) return true
  if (path.startsWith('scripts/') && posix.basename(path).toLowerCase().includes('commercial')) return true
  return false
}

export function classifyPersonalSourcePath(path) {
  if (!safeRepositoryPath(path)) return { export: false, reason: 'unsafe' }
  if (commercialExclusive(path)) return { export: false, reason: 'commercial-exclusive' }
  if (path.startsWith('test-results/')) return { export: false, reason: 'evidence' }
  if (path.startsWith('docs/')) return { export: false, reason: 'internal-documentation' }
  if (path.startsWith('.github/')) return { export: false, reason: 'generated-overlay' }
  if (path.startsWith('scripts/personal-source/')) return { export: false, reason: 'internal-sync-tooling' }
  if (path.startsWith('scripts/')) {
    return PERSONAL_SCRIPT_EXACT.has(path)
      ? { export: true, reason: 'personal-script' }
      : { export: false, reason: 'unselected-script' }
  }
  if (path.startsWith('tests/')) {
    return PERSONAL_TEST_FILES.includes(path) || PERSONAL_TEST_SUPPORT_FILES.has(path)
      ? { export: true, reason: 'personal-test' }
      : { export: false, reason: 'unselected-test' }
  }
  if (PERSONAL_NATIVE_EXACT.has(path)) {
    return { export: true, reason: 'personal-native-input' }
  }
  if (SOURCE_EXACT.has(path) || SOURCE_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return { export: true, reason: 'source' }
  }
  return { export: false, reason: 'not-allowlisted' }
}

export function validatePersonalExportPaths(paths) {
  const seen = new Set()
  for (const path of paths) {
    if (!safeRepositoryPath(path)) throw new Error(`unsafe export path: ${String(path)}`)
    if (seen.has(path)) throw new Error(`duplicate export path: ${path}`)
    seen.add(path)
    const classification = classifyPersonalSourcePath(path)
    if (!classification.export) throw new Error(`forbidden export path (${classification.reason}): ${path}`)
  }
  return true
}

export function createPersonalPackage(source) {
  const scripts = {
    dev: 'JIDO_EDITION=personal electron-vite dev',
    start: 'JIDO_EDITION=personal electron-vite preview',
    build: 'JIDO_EDITION=personal electron-vite build',
    'build:compile:personal': 'JIDO_EDITION=personal electron-vite build',
    'build:native:audio-play': source.scripts?.['build:native:audio-play'],
    'build:native:required': source.scripts?.['build:native:required'],
    'build:personal': 'bash scripts/build-personal.sh',
    test: `vitest run ${PERSONAL_TEST_FILES.join(' ')}`,
    typecheck: source.scripts?.typecheck ?? 'tsc --noEmit',
    'check:personal-boundary': 'node scripts/check-personal-source-boundary.mjs',
    prepare: 'node scripts/install-git-hooks.mjs',
    'hooks:install': 'node scripts/install-git-hooks.mjs',
    'setup:models': source.scripts?.['setup:models'],
    'preflight:dist': source.scripts?.['preflight:dist'],
    'test:listen': source.scripts?.['test:listen'],
    'test:listen:local': source.scripts?.['test:listen:local'],
    'test:tap': source.scripts?.['test:tap'],
    'test:translate': source.scripts?.['test:translate']
  }
  for (const [key, value] of Object.entries(scripts)) {
    if (typeof value !== 'string' || value.length === 0) delete scripts[key]
  }
  return {
    ...source,
    name: 'jidou-tsuuyaku-personal',
    private: true,
    description: 'OpenAI APIキーで使う自動通訳くんPersonal版',
    scripts
  }
}

export function classifyDownstreamChange(path) {
  if (!safeRepositoryPath(path)) return 'boundary-risk'
  if (
    path === '.personal-upstream.json' ||
    path === 'package.json' ||
    path === 'package-lock.json' ||
    path === 'electron.vite.config.ts' ||
    path === 'electron-builder.config.cjs' ||
    path === 'scripts/check-personal-source-boundary.mjs' ||
    path.startsWith('.github/')
  ) return 'boundary-risk'
  if (
    path.startsWith('src/main/personal/') ||
    path.startsWith('src/preload/personal/') ||
    path.startsWith('src/renderer/src/personal/') ||
    path === 'README.md' ||
    path === 'CONTRIBUTING.md' ||
    path.startsWith('docs/')
  ) return 'personal-only'
  if (path.startsWith('src/') || path.startsWith('tests/') || path.startsWith('scripts/') || PERSONAL_NATIVE_EXACT.has(path)) {
    return 'shared-candidate'
  }
  return 'other'
}
