/** 仮想マイク(AI音声注入口)の候補デバイス名。先頭が優先。 */
export const VIRTUAL_MIC_CANDIDATES = ['NinjaMic 16ch', 'BlackHole 16ch'] as const

const sameName = (left: string, right: string): boolean =>
  left.toLowerCase() === right.toLowerCase()

/** 名前が仮想マイク候補か(大文字小文字無視・完全一致) */
export function isVirtualMicName(name: string): boolean {
  return VIRTUAL_MIC_CANDIDATES.some((candidate) => sameName(name, candidate))
}

/** 候補リスト順で最初に見つかったものを返す共通解決ヘルパ(名前配列→当選名 or null) */
export function resolveVirtualMicName(
  names: string[],
  candidates: readonly string[] = VIRTUAL_MIC_CANDIDATES
): string | null {
  for (const candidate of candidates) {
    const match = names.find((name) => sameName(name, candidate))
    if (match) return match
  }
  return null
}
