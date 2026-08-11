export interface SpeakerProfile {
  glossary: Array<{ term: string; translation: string }>
  /**
   * R23/CORE-5: 言語ペアをハードコードしない。`source`=話者が話した言語、
   * `target`=相手へ届けた言語。旧形式`{ja, en}`はloadProfileが読み込み時に変換する
   */
  stylePairs: Array<{ source: string; target: string }>
  topics: string[]
  updatedAt: number
}

export const EMPTY_PROFILE: SpeakerProfile = {
  glossary: [],
  stylePairs: [],
  topics: [],
  updatedAt: 0
}
