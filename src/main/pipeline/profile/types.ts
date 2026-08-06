export interface SpeakerProfile {
  glossary: Array<{ term: string; translation: string }>
  stylePairs: Array<{ ja: string; en: string }>
  topics: string[]
  updatedAt: number
}

export const EMPTY_PROFILE: SpeakerProfile = {
  glossary: [],
  stylePairs: [],
  topics: [],
  updatedAt: 0
}
