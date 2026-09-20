import type { Lang, ListenLang } from './types'

/**
 * S49-6: 端末内の原文言語判定(NLLanguageRecognizer)を**その文が実際に取りうる言語**へ限定する
 * 純関数。
 *
 * 前提(CORE-0b): `sourceLang`が渡せない呼び出し(生成済みproseの言語修復)でも、原文が取りうる
 * 言語は会議の実績言語という**有界集合**で分かっている。にもかかわらず全対応言語を候補にすると、
 * "Test corpus" のような短い見出しが別言語へ誤判定され、その端末に未導入のペアが選ばれて
 * `not-installed`(再試行不可)で落ちる。翻訳が落ちた本文は削除されるため、要約済みの根拠が
 * 「未要約の発言」へ化け、議事録が未完了になる(AP-105)。
 *
 * 候補を絞れないとき(観測言語が無い・target以外が残らない)は`null`を返し、呼び出し側は
 * 従来どおり全対応言語での判定へ戻す。**判定を勝手に1言語へ固定しない**(CORE-5: 特定の
 * 言語ペアを前提にしない)。targetを必ず含めるのは、既にtarget言語で書かれている本文を
 * 「翻訳不要」として返す経路を残すため。
 *
 * @param targetLang 翻訳先
 * @param observed この本文が取りうる原文言語の観測値(`auto`・未知・重複を含んでよい)
 * @param supported providerが実際に扱える言語
 */
export function boundedSourceCandidates(
  targetLang: Lang,
  observed: Iterable<ListenLang | undefined | null>,
  supported: readonly Lang[]
): Lang[] | null {
  const allowed = new Set<string>(supported)
  const others: Lang[] = []
  for (const lang of observed) {
    if (!lang || lang === 'auto' || lang === targetLang) continue
    if (!allowed.has(lang) || others.includes(lang)) continue
    others.push(lang)
  }
  if (others.length === 0) return null
  return allowed.has(targetLang) ? [targetLang, ...others] : others
}
