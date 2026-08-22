import type {
  FlushLanguageSetupProgressCommand,
  LanguageCatalog,
  LanguageCommand,
  LanguageControllerSnapshot,
  LanguageSetupProgressResult,
  LanguageProfileState,
  SaveLanguageSetupProgressCommand
} from '../../shared/languageProfile'
import { LanguageController } from './LanguageController'
import { LanguageSettingsStore } from './LanguageSettingsStore'
import { LanguageSetupProgressStore } from './LanguageSetupProgressStore'

export class LanguageBootstrap {
  readonly controller: LanguageController
  private readonly settings: LanguageSettingsStore
  private readonly progress: LanguageSetupProgressStore
  private runtimeCommand: ((command: Extract<LanguageCommand, { kind: 'change_active_capability' }>) => Promise<void>) | null = null

  constructor(
    userDataDirectory: string,
    readonly catalog: LanguageCatalog,
    private readonly legacySettings: Record<string, unknown>,
    locale = ''
  ) {
    this.settings = new LanguageSettingsStore(userDataDirectory, catalog, locale)
    this.progress = new LanguageSetupProgressStore(userDataDirectory)
    this.controller = new LanguageController(this.settings, catalog)
  }

  get snapshot(): LanguageControllerSnapshot {
    return this.controller.snapshot
  }

  setRuntimeCommandHandler(
    handler: (command: Extract<LanguageCommand, { kind: 'change_active_capability' }>) => Promise<void>
  ): void {
    this.runtimeCommand = handler
  }

  async readHydration(signal?: AbortSignal): Promise<LanguageProfileState> {
    const completed = await this.settings.load(this.legacySettings)
    signal?.throwIfAborted()
    if (completed.kind === 'ready') {
      return completed
    }
    if (completed.kind !== 'needs_setup') {
      return completed
    }
    const progress = await this.progress.load()
    signal?.throwIfAborted()
    if (progress.kind === 'progress') {
      const current =
        progress.progress.catalogRevision === this.catalog.identity.catalogRevision &&
        progress.progress.catalogManifestSha256 === this.catalog.identity.catalogManifestSha256
      const accepted = this.catalog.acceptedPredecessors?.some(
        (identity) =>
          identity.catalogRevision === progress.progress.catalogRevision &&
          identity.catalogManifestSha256 === progress.progress.catalogManifestSha256
      )
      if (!current && !accepted) {
        return {
          kind: 'catalog_update_required',
          foundRevision: progress.progress.catalogRevision,
          currentRevision: this.catalog.identity.catalogRevision
        }
      }
      return {
        kind: 'needs_setup',
        reason: completed.reason,
        draft: progress.progress.draft,
        setupProgressRevision: progress.progress.progressRevision
      }
    }
    if (progress.kind === 'setup_progress_corrupt' || progress.kind === 'setup_progress_future_version') return progress
    return { ...completed, setupProgressRevision: 0 }
  }

  async acceptHydration(result: LanguageProfileState, hydrateGeneration = this.snapshot.hydrateGeneration): Promise<LanguageControllerSnapshot> {
    if (hydrateGeneration !== this.snapshot.hydrateGeneration) return this.snapshot
    if (result.kind === 'ready') await this.progress.clear()
    if (hydrateGeneration !== this.snapshot.hydrateGeneration) return this.snapshot
    this.controller.finishHydration(result, hydrateGeneration)
    return this.snapshot
  }

  async hydrate(): Promise<LanguageControllerSnapshot> {
    const result = await this.readHydration()
    await this.acceptHydration(result)
    return this.snapshot
  }

  async command(command: LanguageCommand): Promise<LanguageControllerSnapshot> {
    if (command.kind === 'complete_setup') {
      await this.controller.completeSetup(command.profile, command.expectedSnapshotRevision)
      await this.progress.clear()
      return this.snapshot
    }
    if (command.kind === 'save_profile') {
      await this.controller.saveProfile(command.profile, command.expectedSnapshotRevision)
      return this.snapshot
    }
    if (!this.runtimeCommand) throw new Error('language_runtime_unavailable')
    await this.runtimeCommand(command)
    return this.snapshot
  }

  async lifecycle(
    command: SaveLanguageSetupProgressCommand | FlushLanguageSetupProgressCommand
  ): Promise<LanguageSetupProgressResult> {
    if (command.kind === 'save_setup_progress') return this.progress.save(command)
    return this.progress.flush(command.throughClientSaveSequence, command.expectedProgressRevision)
  }

  resetProgress(expectedRawSha256: string): ReturnType<LanguageSetupProgressStore['reset']> {
    return this.progress.reset(expectedRawSha256)
  }
}
