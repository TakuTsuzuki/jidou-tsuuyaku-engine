import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttProvider, SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

const { openaiStart, whisperStart } = vi.hoisted(() => ({
  openaiStart: vi.fn(),
  whisperStart: vi.fn()
}))

// Provider choice tests use controlled local readiness, never this Mac's XPC/assets.
vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  probeAppleSpeechReadiness: vi.fn(async () => 'unknown')
}))

vi.mock('../src/main/pipeline/stt/openaiSpeech', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/main/pipeline/stt/openaiSpeech')>()
  return {
    ...actual,
    OpenAiRealtimeStt: class {
      readonly name = 'openai-realtime-stt'
      start = openaiStart
    }
  }
})

vi.mock('../src/main/pipeline/stt/localWhisper', () => ({
  LocalWhisperStt: class {
    readonly name = 'local-whisper'
    start = whisperStart
  },
  stopWhisperServer: vi.fn()
}))

vi.mock('../src/main/pipeline/llm', () => ({
  getProcessingMode: () => 'cloud'
}))

import {
  configureCloudSttAvailability,
  getCloudHealth
} from '../src/main/cloudHealth'
import {
  configureOpenAiCredentials,
  setStoredOpenAiApiKey
} from '../src/main/credentials'
import { createListenStt } from '../src/main/pipeline/stt'

const session = (label: string): SttSession => ({
  sendAudio: vi.fn(),
  close: vi.fn(async () => undefined),
  ...({ label } as unknown as object)
})

const opts: SttSessionOptions = {
  language: 'hi',
  sampleRate: 16_000,
  channel: 'remote',
  onEvent: vi.fn(),
  onError: vi.fn()
}

describe('S39/S32 クラウドSTT活性の構成別SSoT', () => {
  beforeEach(() => {
    openaiStart.mockReset()
    whisperStart.mockReset()
    delete process.env.OPENAI_API_KEY
    setStoredOpenAiApiKey('')
    configureOpenAiCredentials({ relayConfigured: false })
    configureCloudSttAvailability(null)
    getCloudHealth().stop()
    vi.unstubAllGlobals()
  })

  it.each(['remote', 'my'] as const)('S69-2: %sのzh-Hans(内部zh)はrelayを使わない', async (channel) => {
    configureOpenAiCredentials({ relayConfigured: true })
    configureCloudSttAvailability(() => true)
    const start = vi.fn()
    const local = session('whisper')
    whisperStart.mockResolvedValue(local)
    expect(await createListenStt({ cloudProvider: { name: 'relay', start } }).start({ ...opts, language: 'zh', channel })).toBe(local)
    expect(start).not.toHaveBeenCalled()
    expect(openaiStart).not.toHaveBeenCalled()
  })

  it('relay活性ならprovider keyなしでも注入cloudProviderへ到達する', async () => {
    configureOpenAiCredentials({ relayConfigured: true })
    configureCloudSttAvailability(() => true)
    const relaySession = session('relay')
    const relayStart = vi.fn().mockResolvedValue(relaySession)
    const relayProvider: SttProvider = { name: 'commercial-relay-stt', start: relayStart }

    const returned = await createListenStt({ cloudProvider: relayProvider }).start(opts)

    expect(returned).toBe(relaySession)
    expect(relayStart).toHaveBeenCalledOnce()
    expect(openaiStart).not.toHaveBeenCalled()
    expect(whisperStart).not.toHaveBeenCalled()
  })

  it('relay非活性(WS断)ならcloudProviderへ当てずwhisperへ縮退する', async () => {
    configureOpenAiCredentials({ relayConfigured: true })
    configureCloudSttAvailability(() => false)
    const relayStart = vi.fn()
    const relayProvider: SttProvider = { name: 'commercial-relay-stt', start: relayStart }
    const localSession = session('whisper')
    whisperStart.mockResolvedValue(localSession)

    const returned = await createListenStt({ cloudProvider: relayProvider }).start(opts)

    expect(returned).toBe(localSession)
    expect(relayStart).not.toHaveBeenCalled()
    expect(whisperStart).toHaveBeenCalledOnce()
  })

  it('Personal構成はキーあり+オンラインならOpenAI、キーなしならlocal', async () => {
    const cloudSession = session('openai')
    const localSession = session('whisper')
    openaiStart.mockResolvedValue(cloudSession)
    whisperStart.mockResolvedValue(localSession)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 200 })))
    const observed: boolean[] = []
    const monitor = getCloudHealth()
    monitor.onChange((active) => observed.push(active))

    setStoredOpenAiApiKey('personal-key')
    monitor.refresh()
    monitor.start()
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    expect(observed.at(-1)).toBe(true)
    expect(await createListenStt().start(opts)).toBe(cloudSession)

    setStoredOpenAiApiKey('')
    expect(await createListenStt().start(opts)).toBe(localSession)
    expect(openaiStart).toHaveBeenCalledOnce()
    expect(whisperStart).toHaveBeenCalledOnce()
    monitor.stop()
  })
})
