import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { IPC } from '../src/shared/ipc'
import { compositionRootFile } from './helpers/compositionRoot'

/**
 * Phase 9 (move-only composition-root split). The oracle is the exact set of R2M
 * channels the pre-split `src/main/index.ts` (master 815c8b6) registered itself, plus
 * the four Language Settings V2 channels it registered through
 * `registerLanguagePreferencesIpc` / `registerLocalTranslationReadinessIpc`.
 * Edition-owned handlers (`COMMERCIAL_*`, installed by `commercialEdition.install()`)
 * were never registered by index.ts and stay out of scope.
 */
const ORACLE_INDEX_CHANNELS = [
  'BILLING_PARITY_FIXTURE', 'BOOST_ENTRY_CHECK', 'CALENDAR_BACKFILL', 'CALENDAR_BACKFILL_CANDIDATES', 'CALENDAR_CANDIDATES', 'CALENDAR_LIST', 'CALENDAR_MY_CALENDARS', 'CALENDAR_REQUEST_ACCESS', 'CALENDAR_SYNC_NOTE', 'MINUTES_DRAFT_CANCEL', 'MINUTES_DRAFT_OPTIONS', 'MINUTES_DRAFT_SAVE', 'MINUTES_DRAFT_START', 'CAPTION_CLOSE', 'CAPTION_OPEN_MAIN',
  'CAPTION_SHOW', 'CAPTION_TOGGLE', 'HEADER_MENU', 'HISTORY_BATCH', 'HISTORY_CONTEXT_MENU',
  'HISTORY_CREATE_FOLDER', 'HISTORY_GET', 'HISTORY_LIST', 'HISTORY_RENAME', 'LISTEN_START',
  'LISTEN_STOP', 'LIVE_MINUTES_GET', 'MEETING_ACTIVITY_GET', 'MEETING_ACTIVITY_STOP', 'MEETING_IDLE_GET', 'MEETING_IDLE_RESPOND', 'MEETING_PROCESSING_MODE_SET', 'MINUTES_CHOOSE_FOLDER',
  'MINUTES_CONFIRM', 'MINUTES_RECORD_GET', 'MINUTES_REFRESH', 'OPEN_PRIVACY_SETTINGS', 'PANE_MENU', 'RECORDING_SET',
  'HOTKEYS_INSPECT', 'SETTINGS_GET', 'SETTINGS_SET', 'SETUP_DIAG', 'SETUP_RUN', 'SPEAK_COMMIT', 'SPEAK_LIVE',
  'SPEAK_PTT', 'SPEAK_STATE_GET', 'PRICING_MODEL_PREVIEW', 'STATUS_GET', 'THREAD_RESET',
  'TRANSCRIPT_EXPORT',
  'TRANSCRIPT_GET', 'TRANSLATION_RETRY', 'UI_LANGUAGE_GET',
  'SHORTCUTS_GET', 'SHORTCUTS_SET', 'SHORTCUT_CAPTURE_BEGIN', 'SHORTCUT_CAPTURE_END',
  'SHORTCUT_LOGIN_SET', 'SPEAK_ASSIST_SHOW', 'SPEAK_ASSIST_CLOSE', 'SPEAK_CANCEL'
] as const
const ORACLE_LANGUAGE_CHANNELS = [
  'LANGUAGE_PREFERENCES_SNAPSHOT_GET', 'LANGUAGE_PREFERENCES_COMMAND',
  'LANGUAGE_LOCAL_READINESS', 'LANGUAGE_LOCAL_PREPARE'
] as const

const REGISTRY = 'src/main/runtime/UiIpcRegistry.ts'
const INDEX = 'src/main/index.ts'
const LANGUAGE_REGISTRARS = {
  registerLanguagePreferencesIpc: 'src/main/language/registerLanguagePreferencesIpc.ts',
  registerLocalTranslationReadinessIpc: 'src/main/language/registerLocalTranslationReadinessIpc.ts'
} as const

function read(relative: string): string {
  const path = compositionRootFile(relative)
  return existsSync(path) ? readFileSync(path, 'utf8') : ''
}

/** Every `ipcMain.handle(IPC.R2M.X` occurrence, in source order (multi-line tolerant). */
function handledChannels(source: string): string[] {
  return [...source.matchAll(/ipcMain\.handle\(\s*IPC\.R2M\.([A-Z_]+)/gu)].map((match) => match[1])
}

describe('Phase 9 UiIpcRegistry: IPC registration oracle', () => {
  const registry = read(REGISTRY)
  const index = read(INDEX)

  it('the registry alone registers exactly the pre-split channel set; index.ts registers nothing', () => {
    const registered = handledChannels(registry)
    expect(new Set(registered).size, 'duplicate registrations').toBe(registered.length)
    expect([...registered].sort()).toEqual([...ORACLE_INDEX_CHANNELS].sort())
    expect(handledChannels(index)).toEqual([])
    expect(index).not.toContain('ipcMain')
  })

  it('the language V2 channels are registered only through the registry', () => {
    for (const [registrar, file] of Object.entries(LANGUAGE_REGISTRARS)) {
      expect(registry, registrar).toContain(`${registrar}(ipcMain, `)
      expect(index, registrar).not.toContain(`${registrar}(`)
    }
    const viaModules = Object.values(LANGUAGE_REGISTRARS).flatMap((file) => handledChannels(read(file)))
    expect(viaModules.sort()).toEqual([...ORACLE_LANGUAGE_CHANNELS].sort())
  })

  it('every oracle channel exists as a constant in src/shared/ipc.ts (no renamed channels)', () => {
    for (const name of [...ORACLE_INDEX_CHANNELS, ...ORACLE_LANGUAGE_CHANNELS]) {
      expect(IPC.R2M, name).toHaveProperty(name)
    }
  })

  it('registrations use channel constants only, through the trusted ipcMain', () => {
    expect(registry).toContain('const ipcMain = trustedIpcMain')
    expect(registry).not.toMatch(/ipcMain\.handle\(\s*['"`]/u)
    expect(registry).not.toMatch(/from ['"]\.\/(BillingRuntime|AudioRuntime)['"]/u)
  })
})
