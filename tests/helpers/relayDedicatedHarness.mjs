// Test-only child process. Every peer is bound to loopback; no environment credentials are read.
import http from 'node:http'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { createRelay } from '../../../billing/relay/src/relay.js'
const state = { reserves: [], settles: [], providerConnections: 0, audioBytes: 0, denial: null }
const reservations = new Map()
const listen = async server => {
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}
const backend = http.createServer(async (req, res) => {
  const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (req.url === '/auth/v1/user') return json(req.headers.authorization === 'Bearer fixture' ? 200 : 401, { id: '22222222-2222-4222-8222-222222222222' })
  const chunks = []; for await (const chunk of req) chunks.push(chunk)
  const value = JSON.parse(Buffer.concat(chunks).toString())
  if (req.url === '/internal/v2/reserve') {
    state.reserves.push(value)
    if (state.denial) return json(402, { error: state.denial })
    const replayed = reservations.has(value.request_key)
    const reservation = reservations.get(value.request_key) ?? { ...value, reserved_micro: value.quantity, rate_version: 'audio-v1', state: 'reserved', used_micro: null, used_quantity: null, month: '2026-09', created_at: new Date().toISOString() }
    reservations.set(value.request_key, reservation)
    return json(200, { ...reservation, replayed })
  }
  state.settles.push(value)
  const reservation = reservations.get(value.request_key)
  Object.assign(reservation, { state: 'settled', used_quantity: value.used_quantity, used_micro: value.used_quantity })
  json(200, { ...reservation, replayed: false })
})
const backendUrl = await listen(backend)
const providerHttp = http.createServer(), provider = new WebSocketServer({ server: providerHttp })
provider.on('connection', ws => {
  state.providerConnections++
  ws.on('message', raw => {
    const event = JSON.parse(raw.toString())
    if (event.type === 'session.update') ws.send(JSON.stringify({ type: 'session.updated' }))
    if (event.type === 'session.input_audio_buffer.append') {
      state.audioBytes += Buffer.from(event.audio, 'base64').length
      ws.send(JSON.stringify({ type: 'session.input_transcript.delta', delta: 'mock input' }))
    }
  })
})
const providerUrl = (await listen(providerHttp)).replace('http:', 'ws:')
const relay = createRelay({ publicUrl: 'https://dedicated.example', supabaseUrl: backendUrl, supabaseKey: 'public-fixture',
  billingUrl: backendUrl, billingSecret: 'meter-fixture', openaiKey: 'provider-fixture', providerUrl,
  disabled: () => false, maxSessions: 4, maxDurationMs: 60000, idleMs: 30000, dailyBytes: 32000000,
  runwayMs: 30000, refillMs: 25000, heartbeatMs: 30000, requestTimeoutMs: 1000, attempts: 2, retryMs: 5,
  recoveryMs: 30, shutdownMs: 1000, providerReadyMs: 1000, sweepMs: 10, maxPending: 128, audioRateVersion: 'audio-v1'
}, { log() {} })
const relayUrl = await listen(relay.server)
process.on('message', async message => {
  if (message.cmd === 'deny') state.denial = message.reason
  if (message.cmd === 'close') {
    await relay.close()
    for (const ws of provider.clients) ws.terminate()
    provider.close(); providerHttp.close(); backend.closeAllConnections(); backend.close()
    process.disconnect(); return
  }
  process.send({ id: message.id, state })
})
process.send({ ready: relayUrl })
