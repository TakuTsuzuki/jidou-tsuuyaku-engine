import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'

let authorizedContents: WebContents | null = null
let authorizedEntry: URL | null = null

function normalizedEntry(value: string): URL | null {
  try {
    const parsed = new URL(value)
    parsed.hash = ''
    parsed.search = ''
    return parsed
  } catch {
    return null
  }
}

/** One main frame is the sole renderer authority for privileged product IPC. */
export function authorizeRendererWebContents(contents: WebContents, entryUrl: string): void {
  const entry = normalizedEntry(entryUrl)
  if (!entry || !['file:', 'http:', 'https:'].includes(entry.protocol)) {
    throw new Error('renderer-entry-invalid')
  }
  authorizedContents = contents
  authorizedEntry = entry
}

export function revokeRendererWebContents(contents: WebContents): void {
  if (authorizedContents === contents) {
    authorizedContents = null
    authorizedEntry = null
  }
}

export function isTrustedIpcInvoke(event: IpcMainInvokeEvent): boolean {
  if (!authorizedContents || !authorizedEntry || event.sender !== authorizedContents ||
    !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return false
  const actual = normalizedEntry(event.senderFrame.url)
  if (!actual || actual.protocol !== authorizedEntry.protocol) return false
  if (authorizedEntry.protocol === 'file:') {
    return actual.href === authorizedEntry.href
  }
  return actual.origin === authorizedEntry.origin && actual.pathname === authorizedEntry.pathname
}

/** Drop-in registration surface. The guard executes before payload or product authorization. */
export const trustedIpcMain = {
  handle<TArgs extends unknown[]>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => unknown
  ): void {
    ipcMain.handle(channel, (event, ...args) => {
      if (!isTrustedIpcInvoke(event)) throw new Error('ipc_sender_forbidden')
      const maximumPayloads = Math.max(0, listener.length - 1)
      if (args.length > maximumPayloads) throw new Error('ipc_payload_shape_forbidden')
      return listener(event, ...(args as TArgs))
    })
  }
}

export function externalHttpsHosts(raw: string | undefined): ReadonlySet<string> {
  return new Set((raw ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean))
}

export function allowedExternalHttpsUrl(value: string, hosts: ReadonlySet<string>): string | null {
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password ||
      parsed.port || !hosts.has(parsed.hostname.toLowerCase())) return null
    return parsed.href
  } catch {
    return null
  }
}
