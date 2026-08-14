/**
 * S15-2/S18-1: 逐次・同時通訳の再生位置ハイライト用の純ロジック。
 *
 * mainは出力transcriptに、その時点の受信音声バイト数(24k PCM16)を対応づけて送る
 * (SPEAK_AUDIO_MARKER)。再生位置はS33-4bでmain所有のネイティブ再生になり、
 * mainがヘルパーの排水位置(入力レートフレーム)から`SPEAK_PLAYBACK_POSITION`
 * (playedBytes=入力24k PCM16バイト)をrendererへ表示イベントとして送る。
 * rendererはマーカーのendByteOffsetとplayedBytesを比較して再生状況を解決する。
 * transcriptと音声のdelta到着は厳密同期ではないため、精度は±1秒程度。
 */
export interface SpeakMarker {
  id: number
  text: string
  /** このテキスト到着時点の受信音声の累計バイト数(24kHz PCM16) */
  endByteOffset: number
}

/**
 * S33-4b: mainネイティブ再生の再生位置イベント(M2R.SPEAK_PLAYBACK_POSITION)。
 * playedBytesはプレイヤー世代相対(liveのplayback-stalled自動復旧=世代交代で0へ戻る。
 * rendererはgenerationの変化で保持マーカーを破棄して整合させる=S18-1)
 */
export interface SpeakPlaybackPosition {
  /** 実際に排水(再生出力)した入力レート基準のバイト数(24k PCM16換算はframes*2) */
  playedBytes: number
  /** 実出力アクティビティ(S15-3のhangover付き) */
  playing: boolean
  /** S6-1のsink(仮想マイク)へ経路確立済みか(falseで⚠「相手に未送出」表示) */
  routed: boolean
  /** プレイヤー世代(新規プレイヤー・abortで進む) */
  generation: number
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

// 旧playedInputBytes(worklet出力レート→入力バイト換算)はS33-4bで撤去:
// ネイティブ再生ヘルパーは入力レートのフレーム数を直接報告するためレート換算が不要になった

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
