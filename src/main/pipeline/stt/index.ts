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
      const selectable = (language: string | undefined): boolean =>
        SELECTABLE_LANGUAGE_IDS.some(id => toWireV1(id) === language)
      if (!selectable(options.language)) {
        throw new Error('Select one of the eight supported speech languages before starting recognition')
      }
      // S62-5: 並走言語は現行8言語に限る。外れた値はレーンを止めず単一言語で続ける。
      return apple.start(selectable(options.secondaryLanguage) ? options : { ...options, secondaryLanguage: undefined })
    }
  }
  return opts?.diarize && config.diarize.enabled && existsSync(config.diarize.modelPath)
    ? new DiarizingStt(provider, config.diarize)
    : provider
}
