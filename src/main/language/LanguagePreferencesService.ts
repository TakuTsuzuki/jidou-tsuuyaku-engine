import { SELECTABLE_LANGUAGE_IDS, isCoreLanguageId } from '../../shared/coreLanguages'
import {
  changeSelfLanguage,
  migrateLanguagePreferencesV1,
  selectInitialPair,
  type LanguagePair,
  type LanguagePreferencesCommand,
  type LanguagePreferencesCommandResult,
  type LanguagePreferencesSnapshot,
  type LanguagePreferencesV2
} from '../../shared/languagePreferences'
import type {
  LanguagePreferencesLoadResult,
  LanguagePreferencesSaveResult
} from './LanguagePreferencesStore'

const MAIN_HANDLER_DEADLINE_MS = 8_000

export interface LanguagePreferencesRepository {
  load(): Promise<LanguagePreferencesLoadResult>
  latestV1Mtime(): Promise<number | null>
  save(
    next: LanguagePreferencesV2,
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<LanguagePreferencesSaveResult>
}

export interface LanguagePreferencesServiceOptions {
  readonly store: LanguagePreferencesRepository
  readonly preferredSystemLanguages: readonly string[]
  readonly requestRuntimePairTransition?: (
    pair: LanguagePair,
    preferencesRevision: number
  ) => void
}

type SnapshotListener = (snapshot: LanguagePreferencesSnapshot) => void
type ValidatedCommand = LanguagePreferencesCommand

function initialPreferences(): LanguagePreferencesV2 {
  return {
    schemaVersion: 2,
    revision: 0,
    selfLanguage: 'en',
    otherLanguage: null,
    selfLanguageSource: 'system',
    v1MtimeAtMigration: null
  }
}

function snapshot(
  hydration: LanguagePreferencesSnapshot['hydration'],
  preferences: LanguagePreferencesV2,
  issue: LanguagePreferencesSnapshot['issue'] = 'none',
  pending = false
): LanguagePreferencesSnapshot {
  return {
    hydration,
    preferences,
    selectableLanguages: SELECTABLE_LANGUAGE_IDS,
    pending,
    issue
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value).sort()
  const expected = [...keys].sort()
  return actual.length === expected.length && actual.every((key, index) => key === expected[index])
}

function validateCommand(value: unknown):
  | { readonly ok: true; readonly command: ValidatedCommand }
  | { readonly ok: false; readonly reason: 'invalid_command' | 'unknown_language' } {
  if (!isRecord(value) || typeof value.kind !== 'string') return { ok: false, reason: 'invalid_command' }
  if (value.kind === 'set_pair') {
    if (!hasExactKeys(value, ['kind', 'selfLanguage', 'otherLanguage', 'expectedRevision'])) {
      return { ok: false, reason: 'invalid_command' }
    }
    if (!Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0) {
      return { ok: false, reason: 'invalid_command' }
    }
    if (
      !isCoreLanguageId(value.selfLanguage) ||
      !SELECTABLE_LANGUAGE_IDS.includes(value.selfLanguage as never) ||
      (value.otherLanguage !== null &&
        (!isCoreLanguageId(value.otherLanguage) || !SELECTABLE_LANGUAGE_IDS.includes(value.otherLanguage as never)))
    ) {
      return { ok: false, reason: 'unknown_language' }
    }
    // S46: 同一言語ペア=翻訳なしの議事録モードとして正当(拒否しない)
    return {
      ok: true,
      command: {
        kind: 'set_pair',
        selfLanguage: value.selfLanguage,
        otherLanguage: value.otherLanguage,
        expectedRevision: value.expectedRevision as number
      }
    }
  }
  if (value.kind === 'set_self_language') {
    if (!hasExactKeys(value, ['kind', 'selfLanguage', 'expectedRevision'])) {
      return { ok: false, reason: 'invalid_command' }
    }
    if (!Number.isSafeInteger(value.expectedRevision) || (value.expectedRevision as number) < 0) {
      return { ok: false, reason: 'invalid_command' }
    }
    if (!isCoreLanguageId(value.selfLanguage) || !SELECTABLE_LANGUAGE_IDS.includes(value.selfLanguage as never)) {
      return { ok: false, reason: 'unknown_language' }
    }
    return {
      ok: true,
      command: {
        kind: 'set_self_language',
        selfLanguage: value.selfLanguage,
        expectedRevision: value.expectedRevision as number
      }
    }
  }
  return { ok: false, reason: 'invalid_command' }
}

function sameIntent(actual: LanguagePreferencesV2, intended: LanguagePreferencesV2): boolean {
  return (
    actual.selfLanguage === intended.selfLanguage &&
    actual.otherLanguage === intended.otherLanguage &&
    actual.selfLanguageSource === intended.selfLanguageSource
  )
}

export class LanguagePreferencesService {
  private current = snapshot('loading', initialPreferences())
  private readonly listeners = new Set<SnapshotListener>()
  private preferredSystemLanguages: readonly string[] | null
  private hydratePromise: Promise<LanguagePreferencesSnapshot> | null = null
  private commandQueue: Promise<void> = Promise.resolve()
  private writeBarrier: Promise<void> = Promise.resolve()

  constructor(private readonly options: LanguagePreferencesServiceOptions) {
    this.preferredSystemLanguages = [...options.preferredSystemLanguages]
  }

  get snapshot(): LanguagePreferencesSnapshot {
    return this.current
  }

  subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  async hydrate(): Promise<LanguagePreferencesSnapshot> {
    this.hydratePromise ??= this.hydrateOnce()
    await this.hydratePromise
    return this.current
  }

  execute(command: unknown): Promise<LanguagePreferencesCommandResult> {
    const operation = this.commandQueue.then(() => this.executeLocked(command))
    this.commandQueue = operation.then(() => undefined, () => undefined)
    return operation
  }

  private publish(next: LanguagePreferencesSnapshot): LanguagePreferencesSnapshot {
    this.current = next
    for (const listener of this.listeners) listener(next)
    return next
  }

  private startRuntimePairTransition(preferences: LanguagePreferencesV2): void {
    try {
      this.options.requestRuntimePairTransition?.(
        {
          selfLanguage: preferences.selfLanguage,
          otherLanguage: preferences.otherLanguage
        },
        preferences.revision
      )
    } catch {
      // The durable preference remains authoritative. Runtime keeps its old
      // pair and the next feature start consumes the saved pair.
    }
  }

  private async safeSave(
    next: LanguagePreferencesV2,
    expectedRevision: number,
    signal?: AbortSignal
  ): Promise<LanguagePreferencesSaveResult> {
    try {
      return await this.options.store.save(next, expectedRevision, signal)
    } catch {
      return { ok: false, reason: 'write_failed', currentRevision: this.current.preferences.revision }
    }
  }

  private async hydrateOnce(): Promise<LanguagePreferencesSnapshot> {
    const preferred = this.preferredSystemLanguages ?? []
    try {
      const loaded = await this.options.store.load()
      if (loaded.kind === 'ready') {
        if (!SELECTABLE_LANGUAGE_IDS.includes(loaded.preferences.selfLanguage as never) ||
            (loaded.preferences.otherLanguage !== null && !SELECTABLE_LANGUAGE_IDS.includes(loaded.preferences.otherLanguage as never))) {
          const next = { ...loaded.preferences,
            selfLanguage: SELECTABLE_LANGUAGE_IDS.includes(loaded.preferences.selfLanguage as never)
              ? loaded.preferences.selfLanguage : selectInitialPair(preferred, SELECTABLE_LANGUAGE_IDS).selfLanguage,
            otherLanguage: null }
          const saved = await this.safeSave(next, loaded.preferences.revision)
          return this.publish(snapshot(saved.ok ? 'ready' : 'read_error', saved.ok ? saved.preferences : next,
            saved.ok ? 'migration_review_required' : 'save_failed'))
        }

        const currentV1Mtime = await this.options.store.latestV1Mtime()
        const fingerprint = loaded.preferences.v1MtimeAtMigration
        if (currentV1Mtime !== null && (fingerprint === null || currentV1Mtime > fingerprint)) {
          const updated = { ...loaded.preferences, v1MtimeAtMigration: currentV1Mtime }
          const saved = await this.safeSave(updated, loaded.preferences.revision)
          if (saved.ok) {
            return this.publish(snapshot('ready', saved.preferences, 'v1_modified_after_rollback'))
          }
          return this.publish(snapshot('ready', loaded.preferences, 'save_failed'))
        }
        return this.publish(snapshot('ready', loaded.preferences))
      }
      if (loaded.kind === 'fresh_candidate' || loaded.kind === 'migration_candidate') {
        const currentV1Mtime = await this.options.store.latestV1Mtime()
        const migrated = loaded.kind === 'fresh_candidate'
          ? {
              preferences: {
                schemaVersion: 2 as const,
                revision: 0,
                ...selectInitialPair(preferred, SELECTABLE_LANGUAGE_IDS),
                selfLanguageSource: 'system' as const,
                v1MtimeAtMigration: null
              },
              issue: 'none' as const
            }
          : migrateLanguagePreferencesV1({
              languageSettings: loaded.languageSettings,
              legacySettings: loaded.legacySettings,
              preferredSystemLanguages: preferred,
              selectableLanguages: SELECTABLE_LANGUAGE_IDS,
              v1MtimeAtMigration: currentV1Mtime ?? loaded.v1MtimeAtMigration
            })
        const saved = await this.safeSave(migrated.preferences, 0)
        if (saved.ok) return this.publish(snapshot('ready', saved.preferences, migrated.issue))
        return this.publish(snapshot('ready', migrated.preferences, 'save_failed'))
      }
      const pair = selectInitialPair(preferred, SELECTABLE_LANGUAGE_IDS)
      return this.publish(snapshot('read_error', { ...initialPreferences(), ...pair }))
    } catch {
      const pair = selectInitialPair(preferred, SELECTABLE_LANGUAGE_IDS)
      return this.publish(snapshot('read_error', { ...initialPreferences(), ...pair }))
    } finally {
      this.preferredSystemLanguages = null
    }
  }

  private intendedPreferences(command: ValidatedCommand):
    | { readonly ok: true; readonly preferences: LanguagePreferencesV2; readonly changed: boolean }
    | { readonly ok: false; readonly reason: 'unknown_language' } {
    const current = this.current.preferences
    if (command.kind === 'set_pair') {
      const changed = current.selfLanguage !== command.selfLanguage || current.otherLanguage !== command.otherLanguage
      return {
        ok: true,
        changed,
        preferences: {
          ...current,
          selfLanguage: command.selfLanguage,
          otherLanguage: command.otherLanguage,
          selfLanguageSource: changed ? 'user' : current.selfLanguageSource
        }
      }
    }
    const changed = changeSelfLanguage(current, command.selfLanguage, SELECTABLE_LANGUAGE_IDS)
    if (!changed.ok) return changed
    return {
      ok: true,
      changed: changed.changed,
      preferences: {
        ...current,
        ...changed.pair,
        selfLanguageSource: changed.changed ? 'user' : current.selfLanguageSource
      }
    }
  }

  private async executeLocked(rawCommand: unknown): Promise<LanguagePreferencesCommandResult> {
    const validation = validateCommand(rawCommand)
    if (!validation.ok) return { ok: false, reason: validation.reason, snapshot: this.current }
    await this.hydrate()
    await this.writeBarrier
    const command = validation.command
    const intended = this.intendedPreferences(command)
    if (!intended.ok) return { ok: false, reason: intended.reason, snapshot: this.current }
    if (command.expectedRevision !== this.current.preferences.revision) {
      if (sameIntent(this.current.preferences, intended.preferences)) return { ok: true, snapshot: this.current }
      return { ok: false, reason: 'stale_revision', snapshot: this.current }
    }
    if (!intended.changed) return { ok: true, snapshot: this.current }

    const previous = this.current
    this.publish({ ...previous, pending: true })
    const controller = new AbortController()
    const save = this.safeSave(intended.preferences, command.expectedRevision, controller.signal)
    let timer: ReturnType<typeof setTimeout> | null = null
    const timeout = new Promise<{ readonly timeout: true }>((resolve) => {
      timer = setTimeout(() => {
        resolve({ timeout: true })
        controller.abort()
      }, MAIN_HANDLER_DEADLINE_MS)
    })
    const outcome = await Promise.race([save, timeout])
    if ('timeout' in outcome) {
      this.writeBarrier = save.then(() => undefined, () => undefined)
      this.publish(previous)
      return { ok: false, reason: 'deadline_exceeded', snapshot: previous }
    }
    if (timer !== null) clearTimeout(timer)
    if (outcome.ok) {
      const next = this.publish(snapshot('ready', outcome.preferences))
      this.startRuntimePairTransition(outcome.preferences)
      return { ok: true, snapshot: next }
    }
    if (outcome.reason === 'stale_revision') {
      const reloaded = await this.options.store.load()
      if (reloaded.kind === 'ready' && sameIntent(reloaded.preferences, intended.preferences)) {
        const next = this.publish(snapshot('ready', reloaded.preferences))
        this.startRuntimePairTransition(reloaded.preferences)
        return { ok: true, snapshot: next }
      }
      this.publish(previous)
      return { ok: false, reason: 'stale_revision', snapshot: previous }
    }
    const failed = this.publish({ ...previous, pending: false, issue: 'save_failed' })
    return { ok: false, reason: 'save_failed', snapshot: failed }
  }
}
