import { fork, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { resolve } from 'node:path'
import WebSocket from 'ws'
import { describe, expect, it, vi } from 'vitest'
import { RelaySessionApi } from '../src/main/commercial/relay/http'
import { RelayClient, type RelaySocketLike } from '../src/main/commercial/relay/client'
import { origin, attempt } from './helpers/relayDedicatedFixture'

function receive(child: ChildProcess, match: (message: any) => boolean): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(Error('harness timeout')) }, 5000)
    const onExit = () => { cleanup(); reject(Error('harness exited')) }
    const onMessage = (message: any) => { if (match(message)) { cleanup(); resolve(message) } }
    const cleanup = () => { clearTimeout(timer); child.off('exit', onExit); child.off('message', onMessage) }
    child.on('message', onMessage); child.on('exit', onExit)
  })
}
describe('S39-U3b real dedicated relay / engine HTTP + WS (loopback transports)', () => {
  it('lost POST response and WS reconnect preserve operation; explicit restart changes session/source; quota reaches client', async () => {
    const child = fork(resolve('tests/helpers/relayDedicatedHarness.mjs'), [], { env: { PATH: process.env.PATH }, stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    let client: RelayClient | undefined
    const sockets: WebSocket[] = [], httpCalls: Array<{ method: string; key: string | null; body?: string }> = []
    let counter = 0
    const command = (cmd = 'stats', reason?: string) => {
      const id = ++counter, response = receive(child, m => m.id === id)
      child.send({ id, cmd, reason }); return response.then(m => m.state)
    }
    try {
      const localOrigin = (await receive(child, m => !!m.ready)).ready as string
      let loseResponse = true
      const api = new RelaySessionApi({ apiUrl: origin, dedicated: true, accessToken: async () => 'fixture',
        fetch: async (url, init) => {
          expect(String(url).startsWith(origin + '/')).toBe(true)
          httpCalls.push({ method: init?.method ?? 'GET', key: new Headers(init?.headers).get('Idempotency-Key'), body: init?.body as string })
          const response = await fetch(localOrigin + String(url).slice(origin.length), init)
          if (loseResponse && init?.method === 'POST') { loseResponse = false; await response.text(); throw Error('response lost after commit') }
          return response
        } })
      const session = await api.start({ meetingId: 'meeting-u3b', cloudAttempt: attempt() })
      expect(httpCalls.map(x => x.method)).toEqual(['POST', 'POST'])
      expect(httpCalls[0]).toEqual(httpCalls[1])
      expect((await command()).reserves).toHaveLength(1)
      const events: Record<string, unknown>[] = [], ready = vi.fn()
      const connect = async (value: typeof session) => {
        client = new RelayClient({ session: value, accessToken: async () => 'fixture', onEvent: e => events.push(e), onUnavailable() {}, onReady: ready,
          reconnectBaseMs: 10, stopDrainMaxMs: 10, stopDrainSettleMs: 1,
          socketFactory: (url, headers) => {
            const parsed = new URL(url)
            expect(parsed.origin).toBe(origin.replace('https:', 'wss:'))
            const ws = new WebSocket(localOrigin.replace('http:', 'ws:') + parsed.pathname + parsed.search, { headers })
            sockets.push(ws); return ws as unknown as RelaySocketLike
          } })
        await client.start()
      }
      await connect(session)
      const pcm = Buffer.alloc(3200); for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(1000, i)
      client!.sendAudio('remote', pcm)
      await vi.waitFor(async () => expect((await command()).audioBytes).toBe(4800))
      sockets[0].terminate()
      await vi.waitFor(() => expect(ready).toHaveBeenCalledTimes(2))
      expect(session.session_generation).toBe(2)
      expect((await command()).providerConnections).toBe(2)
      expect(httpCalls.filter(x => x.method === 'POST')).toHaveLength(2)
      expect((await command()).reserves).toHaveLength(1)
      client!.sendAudio('remote', pcm)
      await vi.waitFor(async () => expect((await command()).audioBytes).toBe(9600))
      client!.stop(); await api.end(session.session_id)
      const next = await api.start({ meetingId: 'meeting-u3b', cloudAttempt: attempt(), billingSource: 'prepaid' })
      expect(next.session_id).not.toBe(session.session_id)
      expect(httpCalls.filter(x => x.method === 'POST').at(-1)?.key).not.toBe(httpCalls[0].key)
      await connect(next)
      await command('deny', 'prepaid_insufficient')
      // A second lane needs its own reserve; reject that reserve after session admission.
      client!.sendAudio('my', pcm)
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'quota_exhausted', reason: 'prepaid_insufficient' })))
      await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: 'session_ended', reason: 'quota_exhausted' })))
      const state = await command()
      expect(new Set(state.reserves.map((r: any) => r.operation_key)).size).toBe(2)
      expect(state.reserves.at(-1).source).toBe('prepaid')
      expect(state.settles.some((s: any) => s.used_quantity === 200)).toBe(true)
    } finally {
      client?.stop(); for (const ws of sockets) ws.terminate()
      if (child.connected) { const exited = once(child, 'exit'); child.send({ cmd: 'close' }); await exited }
      else child.kill()
    }
  }, 20000)
})
