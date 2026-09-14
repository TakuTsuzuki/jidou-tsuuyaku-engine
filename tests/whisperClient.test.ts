import { describe, expect, it, vi } from 'vitest'

const helper = vi.hoisted(() => ({ ensureWhisperServer: vi.fn(async () => 8178) }))
vi.mock('../src/main/helperProcesses', () => helper)

import { inferWav } from '../src/main/pipeline/stt/whisperClient'

describe('S1-5 whisper inference deadline', () => {
  it.each(['ja', 'en', 'zh', 'ko', 'es', 'fr', 'de', 'pt', 'hi', 'id', 'vi', 'ar', 'auto'].flatMap(language =>
    (['remote', 'my'] as const).map(channel => ({ language, channel }))))(
    '$language/$channel: 初回・再試行とも追加言語解析を省略し回復を保持する', async ({ language, channel }) => {
    const bodies: string[] = []
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const request = new Request(url, init)
      expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/u)
      bodies.push(await request.text())
      if (bodies.length === 1) throw new Error('public fake transport failure')
      return new Response(JSON.stringify({ text: 'public result', language: 'en' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      await expect(inferWav({ serverBin: '/tmp/whisper-server', modelPath: '/tmp/model', threads: 1,
        ports: { remote: 8178, my: 8179 }, inferenceTimeoutMs: 1000 }, channel, new Uint8Array([1, 2]), language))
        .resolves.toEqual({ text: 'public result', lang: 'en' })
      expect(bodies).toHaveLength(2)
      for (const body of bodies) {
        expect(body).toContain('name="temperature"\r\n\r\n0\r\n')
        expect(body).toContain('name="temperature_inc"\r\n\r\n0.2\r\n')
        expect(body).toContain('name="no_language_probabilities"\r\n\r\ntrue\r\n')
        expect(body).toContain(`name="language"\r\n\r\n${language}\r\n`)
      }
    } finally {
      vi.unstubAllGlobals()
      helper.ensureWhisperServer.mockClear()
    }
  })
  it('hung fetchをabortし、既存の1回再起動/retry経路で復旧する', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ text: ' recovered ', language: 'en' }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(inferWav({
      serverBin: '/tmp/whisper-server', modelPath: '/tmp/model', threads: 1,
      ports: { remote: 8178, my: 8179 }, inferenceTimeoutMs: 5
    }, 'remote', new Uint8Array([1, 2]), 'auto')).resolves.toEqual({
      text: ' recovered ', lang: 'en'
    })
    expect(helper.ensureWhisperServer).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal)
    vi.unstubAllGlobals()
  })
})
