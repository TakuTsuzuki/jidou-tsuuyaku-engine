import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SttProvider, SttSession, SttSessionOptions } from '../src/main/pipeline/stt/SttProvider'

const { appleStart } = vi.hoisted(() => ({
  appleStart: vi.fn()
}))

// Provider choice tests use controlled local readiness, never this Mac's XPC/assets.
vi.mock('../src/main/pipeline/stt/appleSpeech', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/main/pipeline/stt/appleSpeech')>(),
  probeAppleSpeechReadiness: vi.fn(async () => 'installed'),
  AppleSpeechStt: class { readonly name = 'apple-speech'; start = appleStart }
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

describe('Apple-only STT is independent of cloud transport', () => {
  beforeEach(() => { appleStart.mockReset() })
  it.each([true,false])('relay availability %s cannot select another recognizer', async active => {
    configureCloudSttAvailability(() => active)
    const expected=session('apple');appleStart.mockResolvedValue(expected)
    const actual=await createListenStt().start({...opts,language:'zh'})
    actual.sendAudio(Buffer.alloc(2));expect(expected.sendAudio).toHaveBeenCalled()
  })
  it.each(['vi','hi','id','ar'] as const)('cloud cannot unlock deferred language %s', async language => {
    await expect(createListenStt().start({...opts,language})).rejects.toThrow()
    expect(appleStart).not.toHaveBeenCalled()
  })
})
