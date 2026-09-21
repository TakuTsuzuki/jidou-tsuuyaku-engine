import { request } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { startNoteOpenerServer, type NoteOpenerServer } from '../src/main/noteOpener'

const ID = '123e4567-e89b-12d3-a456-426614174000'
let server: NoteOpenerServer | null = null

function call(method: string, path: string, host?: string, origin?: string): Promise<{ status: number; body: string }> {
  const address = server!.address() as AddressInfo
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port: address.port, method, path, headers: { ...(host ? { host } : {}), ...(origin ? { origin } : {}) } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()))
  server = null
})

describe('S74-4 loopback note opener の受理境界', () => {
  it('T146 audit: external Origin GET opens a known UUID but returns no note content', async () => {
    const onOpenNote = vi.fn()
    server = await startNoteOpenerServer({ port: 0, onOpenNote })
    const result = await call('GET', `/note/${ID}`, undefined, 'https://other.example')
    expect(result.status).toBe(200)
    expect(onOpenNote).toHaveBeenCalledWith(ID)
    expect(result.body).toBe(`<!doctype html><meta http-equiv="refresh" content="0;url=jido://note/${ID}">`)
  })

  it('T146 audit: occupied port rejects with EADDRINUSE', async () => {
    server = await startNoteOpenerServer({ port: 0, onOpenNote: vi.fn() })
    await expect(startNoteOpenerServer({ port: (server.address() as AddressInfo).port, onOpenNote: vi.fn() }))
      .rejects.toMatchObject({ code: 'EADDRINUSE' })
  })

  it('127.0.0.1:0 で実サーバを立て、正しい GET だけ meta refresh を返して開く', async () => {
    const onOpenNote = vi.fn()
    server = await startNoteOpenerServer({ port: 0, onOpenNote })
    const address = server.address() as AddressInfo
    const result = await call('GET', `/note/${ID}`, `127.0.0.1:${address.port}`)
    expect(result.status).toBe(200)
    expect(result.body).toContain(`content="0;url=jido://note/${ID}"`)
    expect(result.body).not.toContain('議事録')
    expect(onOpenNote).toHaveBeenCalledWith(ID)
    expect((await call('GET', `/note/${ID}`, `localhost:${address.port}`)).status).toBe(200)
  })

  it.each([
    ['POST', `/note/${ID}`, undefined],
    ['GET', '/note/not-a-uuid', undefined],
    ['GET', `/other/${ID}`, undefined],
    ['GET', `/note/${ID}`, 'example.com']
  ])('%s %s (host=%s) は 404', async (method, path, host) => {
    const onOpenNote = vi.fn()
    server = await startNoteOpenerServer({ port: 0, onOpenNote })
    const result = await call(method, path, host)
    expect(result.status).toBe(404)
    expect(result.body).toBe('')
    expect(onOpenNote).not.toHaveBeenCalled()
  })
})
