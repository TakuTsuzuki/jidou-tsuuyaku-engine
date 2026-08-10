/**
 * mainから通知された仮想マイク候補リスト(AppStatus.virtualMicCandidates)の保持。
 * 未受信の間は共有デフォルト候補で動く。単一ソース=mainのconfig
 * (JIDO_VIRTUAL_MIC上書き込み)。
 */
import { VIRTUAL_MIC_CANDIDATES } from '@shared/virtualMic'

let candidates: readonly string[] = VIRTUAL_MIC_CANDIDATES

export function setVirtualMicCandidates(next?: readonly string[]): void {
  if (next && next.length > 0) candidates = next
}

export function virtualMicCandidates(): readonly string[] {
  return candidates
}
