import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  AppleFmClient,
  buildFmRequest,
  disposeAppleFmClients,
  getAppleFmClient,
  type AppleFmOptions
} from '../src/main/pipeline/appleFm'

/**
 * S30-1: ローカルLLM=Apple Foundation Models。
 * OpenAI SDK互換アダプタ(chat.completions.create)の形状変換と、
 * llm-apple serveプロトコル(delta/done/error)の消費をフェイクヘルパーで検証する。
 */

const baseOpts: AppleFmOptions = {
  helperSrc: '/nonexistent',
  helperBin: '/nonexistent',
  label: 'apple-fm-test',
  maxPromptChars: 6_000,
  defaultMaxTokens: 700,
  idleShutdownMs: 90_000,
  inactivityTimeoutMs: 3_000,
  temperature: 0.3
}

describe('S30-1 buildFmRequest(OpenAI形状→FM要求の純変換)', () => {
  it('議事録だけがnativeの型付き生成を要求する', () => {
    expect(buildFmRequest({ model: 'apple-fm', structuredOutput: 'minutes-v1', messages: [] }, baseOpts))
      .toHaveProperty('structuredOutput', 'minutes-v1')
    expect(buildFmRequest({ model: 'apple-fm', messages: [] }, baseOpts))
      .not.toHaveProperty('structuredOutput')
  })
  it('systemを統合し、非systemメッセージを結合してpromptにする', () => {
    const req = buildFmRequest(
      {
        model: 'apple-fm',
        messages: [
          { role: 'system', content: 'instr A' },
          { role: 'system', content: 'instr B' },
          { role: 'user', content: 'hello' },
          { role: 'assistant', content: 'hi' },
          { role: 'user', content: 'again' }
        ]
      },
      baseOpts
    )
    expect(req.system).toBe('instr A\n\ninstr B')
    expect(req.prompt).toBe('hello\n\nhi\n\nagain')
    expect(req.maxTokens).toBe(baseOpts.defaultMaxTokens) // S30-10: 既定上限が必ず付く
    expect(req.temperature).toBe(0.3)
  })

  it('コンテキスト超過を黙って切り詰めず、生成前に拒否する', () => {
    const opts = { ...baseOpts, maxPromptChars: 10 }
    expect(() => buildFmRequest(
      {
        model: 'apple-fm',
        messages: [{ role: 'user', content: 'aaaaabbbbbccccc' }]
      },
      opts
    )).toThrow(/prompt exceeds limit/i)
  })

  it('S30-10: 呼び出し側が上限を指定しなければ既定上限を必ず付ける(暴走生成の防止)', () => {
    const req = buildFmRequest(
      { model: 'apple-fm', messages: [{ role: 'user', content: 'x' }] },
      { ...baseOpts, defaultMaxTokens: 700 }
    )
    expect(req.maxTokens).toBe(700)
  })

  it('max_tokens/max_completion_tokensとtemperatureを引き継ぐ', () => {
    const req = buildFmRequest(
      {
        model: 'apple-fm',
        messages: [{ role: 'user', content: 'x' }],
        max_completion_tokens: 64,
        temperature: 0.7
      },
      baseOpts
    )
    expect(req.maxTokens).toBe(64)
    expect(req.temperature).toBe(0.7)
  })
})

const dir = mkdtempSync(join(tmpdir(), 'apple-fm-client-'))
const helper = join(dir, 'fake-llm-apple')
// フェイク: promptにERRORを含むとerror、それ以外は2 delta+doneを返す
writeFileSync(
  helper,
  `#!/usr/bin/env node
const readline = require('node:readline')
const rl = readline.createInterface({ input: process.stdin })
console.log(JSON.stringify({ type: 'ready' }))
let blocked = null
rl.on('line', (line) => {
  if (!line.trim()) return
  const req = JSON.parse(line)
  if (req.cancel) { if (blocked === req.id) blocked = null; return }
  if (req.prompt.includes('HANG')) { blocked = req.id; return }
  if (blocked !== null) {
    console.log(JSON.stringify({ id: req.id, error: 'orphaned generation still running' }))
    return
  }
  if (req.structuredOutput === 'minutes-v1') {
    console.log(JSON.stringify({ id: req.id, delta: '' }))
    console.log(JSON.stringify({ id: req.id, delta: '{"sections":[]}' }))
    console.log(JSON.stringify({ id: req.id, done: true }))
    return
  }
  if (req.prompt.includes('ERROR')) {
    console.log(JSON.stringify({ id: req.id, error: 'guardrail violation' }))
    return
  }
  console.log(JSON.stringify({ id: req.id, delta: 'Hello ' }))
  console.log(JSON.stringify({ id: req.id, delta: 'world' }))
  console.log(JSON.stringify({ id: req.id, done: true }))
})
`
)
chmodSync(helper, 0o755)

const clientOpts: AppleFmOptions = { ...baseOpts, helperSrc: helper, helperBin: helper }
const clients: AppleFmClient[] = []
function makeClient(): AppleFmClient {
  const client = new AppleFmClient(clientOpts)
  clients.push(client)
  return client
}

afterAll(() => {
  for (const c of clients) c.dispose()
  rmSync(dir, { recursive: true, force: true })
})

describe('S30-1 AppleFmClient(OpenAI互換アダプタ)', () => {
  it.each([undefined, 'minutes-v1'] as const)('timeoutした生成(%s)をnativeへcancelし、次の要求を滞留させない', async (structuredOutput) => {
    const client = new AppleFmClient({ ...clientOpts, inactivityTimeoutMs: 80 })
    clients.push(client)
    await expect(client.chat.completions.create({ model: 'apple-fm', structuredOutput, messages: [{ role: 'user', content: 'HANG' }] }))
      .rejects.toThrow('inactivity timeout')
    await expect(client.chat.completions.create({ model: 'apple-fm', messages: [{ role: 'user', content: 'greet' }] }))
      .resolves.toMatchObject({ choices: [{ message: { content: 'Hello world' } }] })
  })

  it('S49-5: deadline AbortSignal cancels native work and frees the next request', async () => {
    const client = makeClient()
    await client.chat.completions.create({ model: 'apple-fm', messages: [{ role: 'user', content: 'warm up' }] })
    const controller = new AbortController()
    const work = client.chat.completions.create({ model: 'apple-fm', structuredOutput: 'minutes-edit-v1', messages: [{ role: 'user', content: 'HANG' }] }, { signal: controller.signal })
    setTimeout(() => controller.abort(), 40)
    await expect(work).rejects.toThrow('aborted')
    await expect(client.chat.completions.create({ model: 'apple-fm', messages: [{ role: 'user', content: 'greet' }] })).resolves.toMatchObject({ choices: [{ message: { content: 'Hello world' } }] })
  })

  it('型付き生成の進捗は本文にせず確定JSONを一度だけ返す', async () => {
    const result = await makeClient().chat.completions.create({
      model: 'apple-fm', structuredOutput: 'minutes-v1', messages: [{ role: 'user', content: 'minutes' }]
    }) as { choices: Array<{ message: { content: string } }> }
    expect(result.choices[0].message.content).toBe('{"sections":[]}')
  })

  it('非ストリーミングはdeltaを連結してchoices[0].message.contentへ返す', async () => {
    const res = (await makeClient().chat.completions.create({
      model: 'apple-fm',
      messages: [{ role: 'user', content: 'greet' }]
    })) as { choices: Array<{ message: { content: string } }> }
    expect(res.choices[0].message.content).toBe('Hello world')
  })

  it('stream:trueはOpenAI chunk形状(choices[0].delta.content)で逐次yieldする', async () => {
    const stream = (await makeClient().chat.completions.create({
      model: 'apple-fm',
      stream: true,
      messages: [{ role: 'user', content: 'greet' }]
    })) as AsyncIterable<{ choices: Array<{ delta?: { content?: string } }> }>
    const deltas: string[] = []
    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta?.content
      if (delta) deltas.push(delta)
    }
    expect(deltas).toEqual(['Hello ', 'world'])
  })

  it('ヘルパーのerrorは例外として伝わる(議事録側の失敗表示経路)', async () => {
    await expect(
      makeClient().chat.completions.create({
        model: 'apple-fm',
        messages: [{ role: 'user', content: 'ERROR please' }]
      })
    ).rejects.toThrow(/guardrail/)
  })
})


/**
 * S30-15: レーン別プロセスの固定。**これが再発防止の本体**。
 * 「重い生成(議事録)がリアルタイム処理を待たせる」事故(S30-9)は、
 * 複数の用途が1つのヘルパープロセスを共有したことが原因だった。
 */
describe('S30-15 レーン別クライアント', () => {
  afterAll(() => disposeAppleFmClients())

  it('レーンが違えば必ず別インスタンス(=別プロセス)になる', () => {
    const liveMinutes = getAppleFmClient('live-minutes', clientOpts)
    const minutes = getAppleFmClient('minutes', clientOpts)
    const distill = getAppleFmClient('distill', clientOpts)
    expect(liveMinutes).not.toBe(minutes)
    expect(minutes).not.toBe(distill)
    expect(liveMinutes).not.toBe(distill)
    expect(liveMinutes.lane).toBe('live-minutes')
    expect(minutes.lane).toBe('minutes')
  })

  it('同じレーンは使い回す(レーンごとに1プロセス)', () => {
    expect(getAppleFmClient('minutes', clientOpts)).toBe(getAppleFmClient('minutes', clientOpts))
  })

  it('生成前はプロセスを起こさない(使わないレーンは無コスト)', () => {
    expect(getAppleFmClient('unused-lane', clientOpts).isRunning()).toBe(false)
  })

  it('無操作が続いたレーンのプロセスは停止する(常駐を増やしっぱなしにしない)', async () => {
    const client = getAppleFmClient('idle-test', { ...clientOpts, idleShutdownMs: 120 })
    await client.chat.completions.create({
      model: 'apple-fm',
      messages: [{ role: 'user', content: 'greet' }]
    })
    expect(client.isRunning()).toBe(true)
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(client.isRunning()).toBe(false)
  })

  it('停止後の要求でプロセスが再起動する(畳んでも使える)', async () => {
    const client = getAppleFmClient('idle-restart', { ...clientOpts, idleShutdownMs: 120 })
    await client.chat.completions.create({
      model: 'apple-fm',
      messages: [{ role: 'user', content: 'greet' }]
    })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(client.isRunning()).toBe(false)
    const res = (await client.chat.completions.create({
      model: 'apple-fm',
      messages: [{ role: 'user', content: 'greet' }]
    })) as { choices: Array<{ message: { content: string } }> }
    expect(res.choices[0].message.content).toBe('Hello world')
    expect(client.isRunning()).toBe(true)
  })
})
