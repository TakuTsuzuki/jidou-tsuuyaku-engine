/**
 * S15-2/S18-1: 逐次・同時通訳の再生位置ハイライト用の純ロジック。
 *
 * mainは出力transcriptに、その時点の受信音声バイト数(24k PCM16)を対応づけて送る。
 * rendererはworkletの再生位置を入力バイトへ換算し、マーカーの再生状況を解決する。
 * transcriptと音声のdelta到着は厳密同期ではないため、精度は±1秒程度。
 */
export interface SpeakMarker {
  id: number
  text: string
  /** このテキスト到着時点の受信音声の累計バイト数(24kHz PCM16) */
  endByteOffset: number
}

export interface SentenceSplit {
  sentences: string[]
  rest: string
}

export interface LiveKaraokeView {
  /** 表示するマーカー列(現在文の先頭〜最新) */
  markers: SpeakMarker[]
  /** markersのうち送出済み(色付け)の個数 */
  playedCount: number
}

/** takeCompleteSentencesとlive表示窓が共有する文末位置(end-exclusive)。 */
function sentenceBoundaryEnds(buf: string): number[] {
  const ends: number[] = []
  for (let i = 0; i < buf.length; i++) {
    const ch = buf[i]
    const cjkBoundary = '。!?'.includes(ch)
    const latinBoundary =
      (ch === '.' || ch === '!' || ch === '?') &&
      i + 1 < buf.length &&
      /\s/.test(buf[i + 1])
    if (cjkBoundary || latinBoundary) ends.push(i + 1)
  }
  return ends
}

/**
 * 確定した文だけを取り出す(言語非依存: CJK句点・!?は即区切り、
 * ラテン語のピリオドは直後が空白のときのみ区切り=小数点3.5等を守る。R23)。
 * 末尾の未確定分はrestとして次のdeltaへ持ち越す。
 */
export function takeCompleteSentences(buf: string): SentenceSplit {
  const sentences: string[] = []
  let start = 0
  for (const end of sentenceBoundaryEnds(buf)) {
    const sentence = buf.slice(start, end).trim()
    if (sentence) sentences.push(sentence)
    start = end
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

/**
 * S18-1: liveのdeltaマーカーから、再生中の文を先頭にしたカラオケ表示窓を作る。
 * 文境界はtakeCompleteSentencesと同じ規則を使い、古い完結文だけを落とす。
 */
export function liveKaraokeWindow(
  markers: SpeakMarker[],
  playedBytes: number,
  maxChars = 300
): LiveKaraokeView {
  if (markers.length === 0) return { markers: [], playedCount: 0 }

  const text = markers.map((marker) => marker.text).join('')
  const boundaries = sentenceBoundaryEnds(text)
  const firstUnplayed = markers.findIndex((marker) => marker.endByteOffset > playedBytes)
  let sentenceStart = 0

  if (firstUnplayed >= 0) {
    const markerStart = markers
      .slice(0, firstUnplayed)
      .reduce((chars, marker) => chars + marker.text.length, 0)
    for (const boundary of boundaries) {
      if (boundary > markerStart) break
      sentenceStart = boundary
    }
  } else {
    // 全送出済みでも最後の文は残す。末尾の境界自身は「最後の文の終端」なので、
    // その次に実テキストがある境界だけを文頭候補にする。
    for (const boundary of boundaries) {
      let nextText = boundary
      while (nextText < text.length && /\s/.test(text[nextText])) nextText += 1
      if (nextText < text.length) sentenceStart = nextText
    }
  }

  while (sentenceStart < text.length && /\s/.test(text[sentenceStart])) sentenceStart += 1

  let startIndex = 0
  let markerEnd = markers[0].text.length
  while (startIndex < markers.length - 1 && markerEnd <= sentenceStart) {
    startIndex += 1
    markerEnd += markers[startIndex].text.length
  }

  let window = markers.slice(startIndex)
  let chars = window.reduce((sum, marker) => sum + marker.text.length, 0)
  const limit = Number.isFinite(maxChars) ? Math.max(0, maxChars) : 300
  while (window.length > 1 && chars > limit) {
    chars -= window[0].text.length
    window = window.slice(1)
  }

  return {
    markers: window,
    playedCount: window.filter((marker) => marker.endByteOffset <= playedBytes).length
  }
}
