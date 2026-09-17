import { appleSpeechSupports } from './languageCoverage'
import type { CoreLaneSnapshot } from './processingState'

/** S69-2: policy uses catalog IDs; STT still receives legacy ISO hints (CORE-4). */
export function usesLocalBoostStt(language: string): boolean {
  return appleSpeechSupports(language === 'zh' ? 'zh-Hans' : language === 'pt' ? 'pt-BR' : language)
}

/**
 * S69-2: **現行の選択可能 8 言語はすべて Apple SpeechAnalyzer 対応**なので、この関数は製品の経路では
 * 常に `{ local, local }` を返す。`cloud` 分岐は歴史的 Core 12 の ID(hi/id/vi/ar)や旧設定から来た値
 * だけが踏むもので、「Boost なら cloud STT に出る」経路ではない。
 * 不変条件は `tests/appleOnlyPolicy.test.ts`(選択可能 8 言語 × 全ペア = 端末内固定)が機械で守る。
 */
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
