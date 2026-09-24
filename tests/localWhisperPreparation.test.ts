import { whisperConfig } from '../experimental/whisper/config'
import { expect, it, vi } from 'vitest'
import { LocalWhisperStt } from '../experimental/whisper/localWhisper'
import { ensureServer } from '../experimental/whisper/serverPool'

vi.mock('../experimental/whisper/serverPool', () => ({ ensureServer: vi.fn() }))

it('S32-5 prepares only on Whisper start and never loads the server before preparation', async () => {
  const prepareModel = vi.fn(() => false)
  const provider = new LocalWhisperStt({ ...whisperConfig, serverBin: '/missing-whisper-test', prepareModel })
  expect(prepareModel).not.toHaveBeenCalled()
  const options = { language: 'ja' as const, sampleRate: 16000, onEvent: vi.fn(), onError: vi.fn() }
  await expect(provider.start(options)).rejects.toThrow('Whisperモデルを準備しています')
  expect(prepareModel).toHaveBeenCalledOnce()
  expect(ensureServer).not.toHaveBeenCalled()
  prepareModel.mockReturnValue(true)
  await expect(provider.start(options)).rejects.toThrow('whisper-server not found')
})
