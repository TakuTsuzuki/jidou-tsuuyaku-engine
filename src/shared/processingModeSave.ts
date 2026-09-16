import type { ProcessingMode } from './types'

/**
 * S42-3: 設定保存時の実効processingMode反映の判定。
 * 旧実装は「保存値が変わったときだけ」再評価しており、保存値が既にcloudのまま
 * localへ縮退している状態から「クラウド」を保存し直しても何も起きなかった
 * (ユーザー操作から復帰する経路がゼロ。AP-34の実地で露見)。
 * 同じ値の保存し直しは明示的な再試行要求として扱う。
 */
export function decideProcessingModeOnSave(opts: {
  /** 保存された希望モード */
  savedMode: ProcessingMode
  /** 保存前の希望モード */
  prevSavedMode: ProcessingMode
  /** クラウド活性と合成した実効モード(effectiveProcessingMode) */
  desired: ProcessingMode
  /** いま動いている実効モード */
  currentMode: ProcessingMode
  /** Speakがidle(即時反映してよい境界)か */
  speakIdle: boolean
  /** JIDO_PROCESSING_MODE指定(E2E決定性の逃がし弁)か */
  envOverride: boolean
}): 'apply-now' | 'pending' | 'none' {
  if (opts.envOverride) return 'none'
  if (opts.desired === opts.currentMode && opts.savedMode === opts.prevSavedMode) return 'none'
  return opts.speakIdle ? 'apply-now' : 'pending'
}

/**
 * S42-3: cloud希望の保存(同値含む)とAPIキー変更は、クラウド活性の再probe対象。
 * 活性が反転すれば onCloudAvailability が実効モードを追従させる。
 */
export function shouldRefreshCloudHealthOnSave(
  _savedMode: ProcessingMode,
  keyPatched: boolean
): boolean {
  // AP-94: S61以降、保存値のprocessingModeは実効モードと無関係(Boostは会議単位)。旧buildが
  // 残した `processingMode:'cloud'` を持つ利用者では、任意の設定保存(表示切替等)のたびに
  // refresh()が走り、進行中のBoost会議が縮退→再起動を繰り返した。再probeはキー変更だけ。
  return keyPatched
}
