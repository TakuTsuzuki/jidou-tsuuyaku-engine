// Chromium 110+ で実装済みだが lib.dom.d.ts に未収載のAPIを補う
interface AudioContext {
  /** 出力先デバイスの指定(S6-7診断で使用) */
  setSinkId(sinkId: string): Promise<void>
}
