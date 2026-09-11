import { expect, it, vi } from 'vitest'
import { config } from '../src/main/config'
import { LocalWhisperStt } from '../src/main/pipeline/stt/localWhisper'
import { ensureWhisperServer } from '../src/main/helperProcesses'

vi.mock('../src/main/helperProcesses', () => ({ ensureWhisperServer: vi.fn() }))

it('S32-5 prepares only on Whisper start and never loads the server before preparation', async () => {
  const prepareModel = vi.fn(() => false)
  const provider = new LocalWhisperStt({ ...config.localWhisper, serverBin: '/missing-whisper-test', prepareModel })
  expect(prepareModel).not.toHaveBeenCalled()
  const options = { language: 'ja', sampleRate: 16000, onEvent: vi.fn(), onError: vi.fn() }
  await expect(provider.start(options)).rejects.toThrow('Whisperモデルを準備しています')
  expect(prepareModel).toHaveBeenCalledOnce()
  expect(ensureWhisperServer).not.toHaveBeenCalled()
  prepareModel.mockReturnValue(true)
  await expect(provider.start(options)).rejects.toThrow('whisper-server not found')
})
