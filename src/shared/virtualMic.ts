/**
 * 仮想マイク(AI音声注入口)の候補デバイス名。先頭が優先。
 *
 * S30-14(ユーザー決定 2026-08-11): **NinjaMic 16chのみ**。旧ドライバ(BlackHole)は
 * 候補・同梱・開発機のいずれからも撤去済み。仮想マイクが2つ入っている端末では
 * 「アプリは片方へ出す/会議アプリと診断はもう片方を見る」という食い違いが起き、
 * AI音声が相手に届かないのに原因が見えない事故になった(実測: 相手が聞く音の録音が
 * 25分間RMS=0のまま)。候補を1つに固定して曖昧さを機構的に消す。
 * 別ドライバを使う場合は JIDO_VIRTUAL_MIC で明示的に上書きする
 */
export const VIRTUAL_MIC_CANDIDATES = ['NinjaMic 16ch'] as const

const normalize = (name: string): string => name.toLowerCase().replace(/\s+/g, ' ').trim()

const containsCandidate = (name: string, candidate: string): boolean =>
  normalize(name).includes(normalize(candidate))

/**
 * 名前が仮想マイク候補系か(大文字小文字無視・部分一致)。
 * Chromium/Electronのデバイスラベルは "Default - <名前>" 等CoreAudio名と完全一致
 * しないことがあるため部分一致が必須(完全一致化はDiscord実機テストで無音退行を
 * 起こした)。候補名を含む集約デバイスもtrue: マイク自動選択からの除外用途では
 * それを実マイク扱いするとAI音声のエコーになるため、包含判定が安全側。
 */
export function isVirtualMicName(
  name: string,
  candidates: readonly string[] = VIRTUAL_MIC_CANDIDATES
): boolean {
  return candidates.some((candidate) => containsCandidate(name, candidate))
}

/**
 * 候補リスト順で最初に見つかったものを返す共通解決ヘルパ(名前配列→当選ラベル or null)。
 * 同一候補内では完全一致を部分一致より優先する(集約デバイスが実デバイスに勝たない)。
 */
export function resolveVirtualMicName(
  names: string[],
  candidates: readonly string[] = VIRTUAL_MIC_CANDIDATES
): string | null {
  for (const candidate of candidates) {
    const exact = names.find((name) => normalize(name) === normalize(candidate))
    if (exact) return exact
    const partial = names.find((name) => containsCandidate(name, candidate))
    if (partial) return partial
  }
  return null
}
