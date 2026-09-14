import { readPricingModelPreview } from './pricingModelPreview'
import type { BrowserWindow } from 'electron'
import { app } from 'electron'
import type { ProcessingMode, UiLanguage } from '@shared/types'
import { resolveUiLanguage } from '@shared/uiLanguage'
import { PendingMeetingModeTransition } from '../meetingProcessingMode'
import { loadSettings } from '../settings'
import type { ListenPipeline } from '../listen'
import type { SpeakController } from '../speak'
import type { ProcessLifecycleJournal } from '../lifecycleJournal'
import type { createCommercialEdition } from '@edition/main'
import type { commercialProviderBootstrap } from '../editionProviderBootstrap'
import type { LanguageRuntimeCoordinator } from '../language/LanguageRuntimeCoordinator'
import type { LanguagePreferencesService } from '../language/LanguagePreferencesService'
import type { LocalTranslationReadinessService } from '../language/LocalTranslationReadinessService'
import type { LanguageBootstrap } from '../language/LanguageBootstrap'
import type { TranslationFeature } from '../language/translationFeatureAvailability'
import { createEpochRegistry } from '../kernel/epoch'
import { MeetingRuntimeCoordinator } from './MeetingRuntimeCoordinator'

/**
 * Phase 9 composition-root split (move-only).
 *
 * These bindings were module-scope `let`/`const`s of `src/main/index.ts`. The three
 * runtimes (`UiIpcRegistry` / `BillingRuntime` / `AudioRuntime`) read them as ES live
 * bindings so the moved function bodies stay textually identical; only the owning
 * runtime assigns, through the setter next to each binding. Nothing here has
 * behaviour: no logic, no side effects beyond the two coordinator singletons that
 * `index.ts` created at import time before the split.
 *
 * Owner column: UI = UiIpcRegistry, BILLING = BillingRuntime, AUDIO = AudioRuntime,
 * ROOT = index.ts.
 */

/** ROOT: process lifecycle journal (S57). */
export let lifecycleJournal: ProcessLifecycleJournal | null = null
export function setLifecycleJournal(value: ProcessLifecycleJournal | null): void {
  lifecycleJournal = value
}

/** UI: the cockpit window. `null` once closed (S51-4). */
export let cockpit: BrowserWindow | null = null
export function setCockpit(value: BrowserWindow | null): void {
  cockpit = value
}

/** AUDIO: the two audio pipelines. Assigned once inside whenReady. */
export let listen: ListenPipeline
export function setListen(value: ListenPipeline): void {
  listen = value
}
export let speak: SpeakController
export function setSpeak(value: SpeakController): void {
  speak = value
}

/** BILLING: edition adapter and its relay/provider bootstrap decision. */
export let commercialEdition: ReturnType<typeof createCommercialEdition> | null = null
export function setCommercialEdition(value: ReturnType<typeof createCommercialEdition> | null): void {
  commercialEdition = value
}
export let providerBootstrap: ReturnType<typeof commercialProviderBootstrap>
export function setProviderBootstrap(value: ReturnType<typeof commercialProviderBootstrap>): void {
  providerBootstrap = value
}

/** ROOT: meeting epoch registry and runtime coordinator (A-12/A-16). */
export const runtimeEpochs = createEpochRegistry()
export const meetingRuntime = new MeetingRuntimeCoordinator(runtimeEpochs)

/** AUDIO (language wiring): controller bootstrap, assigned once inside whenReady. */
export let languageBootstrap: LanguageBootstrap
export function setLanguageBootstrap(value: LanguageBootstrap): void {
  languageBootstrap = value
}

/**
 * AUDIO: feature-start gate (pair capability, local readiness, NinjaMic, quota).
 * Billing calls it for the Listen lane when Boost is admitted (LF-18〜20).
 */
export let prepareFeatureStart: (
  feature: TranslationFeature,
  requestedProcessingMode?: ProcessingMode,
  stillAuthorized?: () => boolean
) => Promise<boolean>
export function setPrepareFeatureStart(value: typeof prepareFeatureStart): void {
  prepareFeatureStart = value
}

/** AUDIO (language wiring): runtime coordinator built over listen/speak. */
export let languageRuntime: LanguageRuntimeCoordinator | null = null
export function setLanguageRuntime(value: LanguageRuntimeCoordinator | null): void {
  languageRuntime = value
}

/** UI (Language Settings V2 services behind the preload contract). */
export let languagePreferences: LanguagePreferencesService
export function setLanguagePreferences(value: LanguagePreferencesService): void {
  languagePreferences = value
}
export let localTranslationReadiness: LocalTranslationReadinessService
export function setLocalTranslationReadiness(value: LocalTranslationReadinessService): void {
  localTranslationReadiness = value
}

/**
 * BILLING: meeting-mode intent generation. Every `++`/`+= 1` of the former
 * module variable goes through `bumpMeetingModeIntentGeneration()` (returns the
 * new value, exactly like the prefix increment it replaces).
 */
export let meetingModeIntentGeneration = 0
export function bumpMeetingModeIntentGeneration(): number {
  meetingModeIntentGeneration += 1
  return meetingModeIntentGeneration
}

/** BILLING: pending effective processing mode (S43-2). */
export const pendingProcessingMode = new PendingMeetingModeTransition()

export const languageUiParityRun =
  process.env.JIDO_E2E_UI_PARITY === '1' &&
  process.env.JIDO_E2E === '1' &&
  process.env.NODE_ENV === 'test' &&
  !app.isPackaged
export const commercialUiPreviewRun = languageUiParityRun &&
  process.env.JIDO_E2E_COMMERCIAL_UI_PREVIEW === '1'
export const parityFixtureRequested =
  process.env.JIDO_E2E_UI_PARITY === '1' &&
  process.env.JIDO_E2E === '1' &&
  process.env.NODE_ENV === 'test'

export function currentUiLanguage(): UiLanguage {
  const preference = loadSettings({
    deferOpenAiCredential: true
  }).uiLanguage
  return resolveUiLanguage(preference, app.getLocale())
}

export function pricingModelPreview(): import('@shared/billing/pricingModel').PricingModelOverride | null {
  return readPricingModelPreview(commercialUiPreviewRun, process.env)
}
