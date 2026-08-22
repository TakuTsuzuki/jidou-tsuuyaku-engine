import { IPC } from '../../shared/ipc'
import type { LanguagePreferencesService } from './LanguagePreferencesService'

interface LanguagePreferencesIpcEvent {
  readonly senderFrame?: { readonly url: string } | null
}

type LanguagePreferencesHandler = (
  event: LanguagePreferencesIpcEvent,
  payload?: unknown
) => unknown

export interface LanguagePreferencesIpcMain {
  handle(channel: string, handler: LanguagePreferencesHandler): void
}

const registeredOwners = new WeakSet<object>()

function isAllowedRenderer(event: LanguagePreferencesIpcEvent): boolean {
  if (!event.senderFrame) return false
  try {
    const url = new URL(event.senderFrame.url)
    if (url.protocol === 'file:') return url.pathname.endsWith('/renderer/index.html')
    // Unpackaged Vite is loopback-only. IPv6/custom schemes are intentionally not inferred.
    return (
      url.protocol === 'http:' &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    )
  } catch {
    return false
  }
}

export function registerLanguagePreferencesIpc(
  ipcMain: LanguagePreferencesIpcMain,
  service: LanguagePreferencesService
): { readonly ok: true } | { readonly ok: false; readonly reason: 'already_registered' } {
  if (registeredOwners.has(ipcMain as object)) return { ok: false, reason: 'already_registered' }
  registeredOwners.add(ipcMain as object)

  ipcMain.handle(IPC.R2M.LANGUAGE_PREFERENCES_SNAPSHOT_GET, async (event, payload) => {
    if (!isAllowedRenderer(event)) return { ok: false as const, reason: 'invalid_sender' as const }
    if (payload !== undefined) return { ok: false as const, reason: 'invalid_query' as const }
    try {
      return { ok: true as const, snapshot: await service.hydrate() }
    } catch {
      return { ok: false as const, reason: 'read_error' as const }
    }
  })
  ipcMain.handle(IPC.R2M.LANGUAGE_PREFERENCES_COMMAND, async (event, payload) => {
    if (!isAllowedRenderer(event)) return { ok: false as const, reason: 'invalid_sender' as const }
    try {
      return await service.execute(payload)
    } catch {
      return { ok: false as const, reason: 'read_error' as const }
    }
  })
  return { ok: true }
}
