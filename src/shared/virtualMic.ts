/**
 * 仮想マイク(AI音声注入口)の候補デバイス名。**先頭が優先**。
 *
 * S30-14改(ユーザー決定 2026-08-12): **NinjaMic 16ch が主経路、BlackHole 16ch は非常口**。
 *
 * - **同梱しない理由**: BlackHole は GPL-3.0 で、上流は「GPLアプリ以外は要連絡」と明示している。
 *   pkg を製品へ同梱=頒布する限り紛争リスクと調達審査の説明コストが残る
 *   (根拠: ARCHITECTURE §12c)。よって**自動導入するのは NinjaMic だけ**
 * - **候補に残す理由**: NinjaMic が入らない/壊れた端末でも、ユーザーが自分で BlackHole を
 *   入れれば通訳音声を相手へ届けられる。**あくまで非常口**であって推奨経路ではない
 *
 * **順序がそのまま事故防止の機構**である(AP-13)。両方入っている端末で
 * 「アプリは片方へ出す/診断と会議アプリはもう片方を見る」食い違いが起きると、
 * AI音声が届かないのに原因が見えない(実測: 相手が聞く音の録音が25分間RMS=0)。
 * 再発防止は「候補を1つに減らすこと」ではなく **全消費者が同じ `resolveVirtualMicName` を
 * 同じ順序で通ること**なので、NinjaMic を必ず先頭に置く。S33-4bで再生・sink解決・診断は
 * すべてmainへ一元化され、消費者は `config.virtualMic.candidates`(JIDO_VIRTUAL_MIC
 * 上書き込み)だけを参照する(旧: AppStatus.virtualMicCandidatesでrendererへも伝搬していた)
 */
export const VIRTUAL_MIC_CANDIDATES = ['NinjaMic 16ch', 'BlackHole 16ch'] as const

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
