import { createServer, type Server } from 'node:http'
import { app } from 'electron'
import { parseNoteOpenRequest } from '@shared/noteLink'
import { config } from './config'

export type NoteOpenerServer = Server

interface NoteOpenerServerOptions {
  port: number
  onOpenNote(meetingId: string): void
}

const isLoopbackHost = (host: string | undefined): boolean => {
  const name = (host ?? '').split(':', 1)[0].toLowerCase()
  return name === '127.0.0.1' || name === 'localhost'
}

const isLoopbackOrigin = (origin: string | undefined): boolean => {
  if (!origin) return true
  try {
    const hostname = new URL(origin).hostname.toLowerCase()
    return hostname === '127.0.0.1' || hostname === 'localhost'
  } catch { return false }
}

/** S74-4: 内容は渡さず、アプリを開く HTML だけを loopback で返す。 */
export function startNoteOpenerServer(options: NoteOpenerServerOptions): Promise<NoteOpenerServer> {
  const server = createServer((request, response) => {
    const parsed = request.method === 'GET' && isLoopbackHost(request.headers.host) &&
      isLoopbackOrigin(request.headers.origin)
      ? parseNoteOpenRequest(request.url ?? '')
      : null
    if (!parsed) {
      response.writeHead(404).end()
      return
    }
    options.onOpenNote(parsed.meetingId)
    const target = `jido://note/${parsed.meetingId}`
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    response.end(`<!doctype html><meta http-equiv="refresh" content="0;url=${target}">`)
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(options.port, '127.0.0.1', () => {
      server.off('error', reject)
      resolve(server)
    })
  })
}

/** Electron boot の1本の入口。不正・未知 ID の最終判定は callback 側が持つ。 */
export function startNoteOpener(onOpenNote: (meetingId: string) => void): void {
  let ready = false
  const pending: string[] = []
  const open = (value: string): void => {
    if (!ready) {
      pending.push(value)
      return
    }
    const parsed = parseNoteOpenRequest(value)
    if (parsed) onOpenNote(parsed.meetingId)
  }
  app.on('open-url', (event, url) => {
    event.preventDefault()
    open(url)
  })
  app.on('second-instance', (_event, argv) => {
    for (const value of argv) open(value)
  })
  void app.whenReady().then(() => setImmediate(() => {
    ready = true
    app.setAsDefaultProtocolClient('jido')
    for (const value of [...process.argv, ...pending.splice(0)]) open(value)
    void startNoteOpenerServer({ port: config.noteOpener.port, onOpenNote }).catch((error: unknown) => {
      console.warn(`[note-opener] loopback unavailable: ${(error as Error).message}`)
    })
  })).catch((error: unknown) => {
    console.warn(`[note-opener] startup unavailable: ${(error as Error).message}`)
  })
}
