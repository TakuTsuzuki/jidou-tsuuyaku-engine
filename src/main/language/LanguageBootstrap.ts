import type { LanguageCatalog } from '../../shared/languageProfile'
import { LanguageController } from './LanguageController'
import { LanguageSettingsStore } from './LanguageSettingsStore'

export class LanguageBootstrap {
  readonly controller: LanguageController

  constructor(
    userDataDirectory: string,
    readonly catalog: LanguageCatalog
  ) {
    // V1 repository remains read-compatible through the major+2 tombstone window;
    // the retired setup hydration/progress lifecycle has no runtime entry point.
    this.controller = new LanguageController(
      new LanguageSettingsStore(userDataDirectory, catalog),
      catalog
    )
  }
}
