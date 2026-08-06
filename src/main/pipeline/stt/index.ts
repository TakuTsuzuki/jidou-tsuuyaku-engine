import { existsSync } from 'node:fs'
import { config } from '../../config'
import { DiarizingStt } from '../diarize/DiarizingStt'
import type { SttProvider } from './SttProvider'
import { LocalWhisperStt } from './localWhisper'

/** Listen用STTプロバイダの生成(ローカルwhisper固定。パラメータは config.localWhisper に集約) */
export function createListenStt(opts?: { diarize?: boolean }): SttProvider {
  const provider = new LocalWhisperStt(config.localWhisper)
  if (opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)) {
    return new DiarizingStt(provider, config.diarize)
  }
  return provider
}
