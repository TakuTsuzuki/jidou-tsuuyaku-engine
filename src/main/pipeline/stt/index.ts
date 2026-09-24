import { existsSync } from 'node:fs'
import { config } from '../../config'
import { SELECTABLE_LANGUAGE_IDS } from '@shared/coreLanguages'
import { toWireV1 } from '@shared/generated/languageCapabilities'
import { DiarizingStt } from '../diarize/DiarizingStt'
import { createAppleSpeechProvider } from '../../helperProcesses'
import type { SttProvider } from './SttProvider'

/**
 * S62-1: 文字起こしは Local/Boost・Personal/Commercial を問わず Apple SpeechAnalyzer だけ。
 * 処理モードや輸送(relay)で認識器を選び分けない(Whisper・cloud STT は experimental/)。
 */
export function createListenStt(opts?: {
  diarize?: boolean
  notify?: (message: string) => void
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
