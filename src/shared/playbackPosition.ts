/**
 * S15-2/R22-3: 逐次通訳の再生位置ハイライト(文/フレーズ単位)の純ロジック。
 *
 * mainはRealtimeの出力transcriptを文に切り、文末時点の受信音声バイト数(24k PCM16)を
 * マーカーとして送る。rendererはworkletの再生位置(出力レートのサンプル数)を
 * 入力バイトへ換算し、「いま再生中の文」を解決する。精度は±1秒程度
 * (transcriptと音声のdelta到着は厳密同期ではない)。
 */
export interface SpeakMarker {
  id: number
  text: string
  /** この文の終端に対応する受信音声の累計バイト数(24kHz PCM16) */
  endByteOffset: number
}

export interface SentenceSplit {
  sentences: string[]
  rest: string
}

/**
 * 確定した文だけを取り出す(言語非依存: CJK句点・!?は即区切り、
 * ラテン語のピリオドは直後が空白のときのみ区切り=小数点3.5等を守る。R23)。
 * 末尾の未確定分はrestとして次のdeltaへ持ち越す。
 */
export function takeCompleteSentences(buf: string): SentenceSplit {
  const sentences: string[] = []
  let start = 0
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i]
    const cjkBoundary = '。!?'.includes(ch)
    const latinBoundary = (ch === '.' || ch === '!' || ch === '?') && i + 1 < buf.length && /\s/.test(buf[i + 1])
    if (cjkBoundary || latinBoundary) {
      const sentence = buf.slice(start, i + 1).trim()
      if (sentence) sentences.push(sentence)
      start = i + 1
    }
  }
  return { sentences, rest: buf.slice(start).replace(/^\s+/, '') }
}

/** workletの再生位置(出力レートサンプル)→ 入力(24k PCM16)バイトへの換算 */
export function playedInputBytes(
  playedSamples: number,
  outputRate: number,
  inputRate = 24_000
): number {
  if (!Number.isFinite(outputRate) || outputRate <= 0) return 0
  return Math.max(0, Math.floor((playedSamples / outputRate) * inputRate) * 2)
}

/** いま再生中の文のindex(-1=マーカーなし)。再生が全マーカーを超えたら最後の文。 */
export function currentMarkerIndex(markers: SpeakMarker[], playedBytes: number): number {
  if (markers.length === 0) return -1
  for (let i = 0; i < markers.length; i++) {
    if (playedBytes < markers[i].endByteOffset) return i
  }
  return markers.length - 1
}
