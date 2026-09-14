import {
  prepareAppleSpeechAsset,
  probeAppleSpeechReadiness,
  type AppleSpeechOptions
} from './appleSpeech'

/** First-use setup, resumed at startup. OS inventory is the completion record. */
export async function prepareSpeechLanguages(options: AppleSpeechOptions, languages: readonly string[], activeLanguages: readonly string[] = []): Promise<void> {
  // Serial installation avoids competing downloads. A failed language is retried
  // next launch and must not prevent the remaining languages from being prepared.
  for (const language of new Set(languages)) {
    if (await probeAppleSpeechReadiness(options, language) === 'supported') {
      await prepareAppleSpeechAsset(options, language, [...languages, ...activeLanguages])
    }
  }
}
