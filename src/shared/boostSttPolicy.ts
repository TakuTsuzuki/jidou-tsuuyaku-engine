import { appleSpeechSupports } from './languageCoverage'
import type { CoreLaneSnapshot } from './processingState'

/** S69-2: policy uses catalog IDs; STT still receives legacy ISO hints (CORE-4). */
export function usesLocalBoostStt(language: string): boolean {
  return appleSpeechSupports(language === 'zh' ? 'zh-Hans' : language === 'pt' ? 'pt-BR' : language)
}

export function boostSttLanes(pair: { meetingLanguage: string; myLanguage: string }):
  Pick<CoreLaneSnapshot, 'remoteStt' | 'myStt'> {
  return {
    remoteStt: usesLocalBoostStt(pair.meetingLanguage) ? 'local' : 'cloud',
    myStt: usesLocalBoostStt(pair.myLanguage) ? 'local' : 'cloud'
  }
}

/** Caption translation may be on-device or supplied alongside relay STT. */
export function boostCoreLanesReady(
  lanes: CoreLaneSnapshot,
  pair: { meetingLanguage: string; myLanguage: string }
): boolean {
  const expected = boostSttLanes(pair)
  return lanes.remoteStt === expected.remoteStt && lanes.myStt === expected.myStt &&
    (lanes.translation === 'local' || lanes.translation === 'cloud')
}
