import { existsSync } from 'node:fs'
import { config } from '../../config'
import { SELECTABLE_LANGUAGE_IDS } from '@shared/coreLanguages'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { DiarizingStt } from '../diarize/DiarizingStt'
import { createAppleSpeechProvider } from '../../helperProcesses'
import type { SttProvider } from './SttProvider'

/** Current release uses Apple SpeechAnalyzer only, including recovery and legacy overrides. */
export function isLocalSttProviderName(name: string): boolean {
  return name === 'apple-speech'
}

export function createListenStt(opts?: {
  diarize?: boolean
  notify?: (message: string) => void
  /** Retained caller context; neither mode nor transport changes the recognizer. */
  cloudProvider?: SttProvider
  forceLocal?: boolean
}): SttProvider {
  const apple = createAppleSpeechProvider(config.appleStt)
  const provider: SttProvider = {
    name: apple.name,
    async start(options) {
      if (!SELECTABLE_LANGUAGE_IDS.some(language => toWireV1(language) === options.language)) {
        throw new Error('Select one of the eight supported speech languages before starting recognition')
      }
      return apple.start(options)
    }
  }
  return opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)
    ? new DiarizingStt(provider, config.diarize)
    : provider
}
