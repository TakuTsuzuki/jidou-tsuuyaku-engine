import { existsSync } from 'node:fs'
import { config } from '../../config'
import { DiarizingStt } from '../diarize/DiarizingStt'
import type { SttProvider } from './SttProvider'
import { DeepgramStt } from './deepgram'
import { LocalWhisperStt } from './localWhisper'

/** Listen用STTプロバイダの生成(選択は config.listen.stt.provider) */
export function createListenStt(opts?: { diarize?: boolean }): SttProvider {
  const c = config.listen.stt
  let provider: SttProvider
  switch (c.provider) {
    case 'local-whisper':
      provider = new LocalWhisperStt({
        serverBin: config.localWhisper.serverBin,
        modelPath: config.localWhisper.modelPath,
        threads: config.localWhisper.threads,
        minUtteranceSec: config.listen.stt.minUtteranceSec
      })
      break
    case 'deepgram':
      provider = new DeepgramStt(c.model)
      break
    default:
      throw new Error(`unknown stt provider: ${c.provider satisfies never}`)
  }
  if (opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)) {
    return new DiarizingStt(provider, config.diarize)
  }
  return provider
}
