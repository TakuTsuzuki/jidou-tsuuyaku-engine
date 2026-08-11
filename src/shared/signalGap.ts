/**
 * S14-4: 送出信号のギャップ検出と原因の自動診断(純ロジック)。
 * 仮想マイク入力(=会議アプリが受け取る最終信号)のRMS時系列から「発話中の穴」を検出し、
 * 実マイク入力のギャップ・再生バッファのアンダーランと突き合わせてホップを特定する。
 */

export interface GapDetectorConfig {
  /** これ以上のRMSを有声とみなす */
  voicedRms: number
  /** これ未満の落ち込みは穴として扱わない(自然な間・句読点) */
  gapMinMs: number
  /** これ以上の無音は発話終了とみなす(穴ではない) */
  gapMaxMs: number
}

export type GapEvent =
  | { type: 'speech-start'; atMs: number }
  | { type: 'gap'; atMs: number; gapMs: number }
  | { type: 'speech-end'; atMs: number }

/** RMSサンプル列(等間隔でなくてよい)から発話中の穴を検出する。 */
export class GapDetector {
  private voicedSince: number | null = null
  private silentSince: number | null = null
  /** 検出した穴の累計(セッション単位でreset) */
  gaps = 0

  constructor(private readonly cfg: GapDetectorConfig) {}

  reset(): void {
    this.voicedSince = null
    this.silentSince = null
    this.gaps = 0
  }

  observe(atMs: number, rms: number): GapEvent | null {
    const voiced = rms >= this.cfg.voicedRms
    if (voiced) {
      if (this.voicedSince === null) {
        this.voicedSince = atMs
        this.silentSince = null
        return { type: 'speech-start', atMs }
      }
      if (this.silentSince !== null) {
        const gapMs = atMs - this.silentSince
        this.silentSince = null
        if (gapMs >= this.cfg.gapMinMs && gapMs <= this.cfg.gapMaxMs) {
          this.gaps += 1
          return { type: 'gap', atMs, gapMs }
        }
      }
      return null
    }
    if (this.voicedSince === null) return null
    if (this.silentSince === null) {
      this.silentSince = atMs
      return null
    }
    if (atMs - this.silentSince > this.cfg.gapMaxMs) {
      this.voicedSince = null
      this.silentSince = null
      return { type: 'speech-end', atMs }
    }
    return null
  }
}

export type GapCause = 'mic-input' | 'network-jitter' | 'renderer-path'

/**
 * 仮想マイク側で穴を検出した瞬間の状況から原因ホップを特定する。
 * - 直近に実マイク入力にも穴 → Bluetoothマイク/OS入力段
 * - マイクは連続だが再生アンダーランが増えた → 翻訳ストリームの受信ジッタ
 * - どちらでもない → rendererのミックス/仮想マイク書き込み段
 */
export function diagnoseOutputGap(micGapRecently: boolean, underrunsIncreased: boolean): GapCause {
  if (micGapRecently) return 'mic-input'
  if (underrunsIncreased) return 'network-jitter'
  return 'renderer-path'
}

export const GAP_CAUSE_LABEL: Record<GapCause, string> = {
  'mic-input': 'マイク入力由来(Bluetooth/OS入力段。有線マイクで検証を推奨)',
  'network-jitter': '翻訳ストリームの受信ジッタ由来(再生バッファ調整で対処)',
  'renderer-path': '再生経路(ミックス/仮想マイク書き込み)由来'
}
