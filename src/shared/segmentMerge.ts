export interface MergeableSegment {
  id: string
  speaker: string
  lang: string
  text: string
  startMs: number
  endMs?: number
}

export const MERGE_GAP_MS = 2_000

/** 既存のwhisper定型出力。空白・周辺記号だけの出力もノイズとして扱う。 */
const WHISPER_NOISE_RE =
  /^[\s([{♪.]*(?:\[?(?:BLANK_AUDIO|MUSIC|inaudible|silence)\]?|ご視聴ありがとうございました。?|Thank you\.?)?[\s)\]}♪.]*$/i

/**
 * S27-12: 同語反復の検出(無音・低品質入力での幻覚の典型形)。
 *
 * 実ログ実例:
 *   `I, I, I, I, I, I, I, I, I stand this schedule`(相手ch / Apple SpeechAnalyzer)
 *   `Oh, oh, oh, oh, oh, oh, oh, oh.`(自分ch / whisper)
 *
 * **エンジン非依存**の後段防御。正常な発話の反復(「はいはい」「そうそう」)を落とさないため、
 * 判定は「**短い同一トークンが連続してREPEAT_MIN回以上**」に限る。
 * 閾値は上の実データと、下限側の実データ(正常な反復)の両方で確かめること(AP-15/AP-20)。
 */
const REPEAT_MIN = 4
/** これより長いトークンの反復は、詠唱ではなく意味のある繰り返しとみなす */
const REPEAT_TOKEN_MAX_LEN = 4

export function hasRunawayRepetition(text: string): boolean {
  // 記号・空白で区切る(「I, I, I」「Oh, oh, oh」「はいはいはい」の両形に効くよう
  // CJKは区切りが無いので連続文字列としても見る)
  const tokens = text
    .toLowerCase()
    .split(/[\s,、。.!?！?]+/)
    .filter((t) => t !== '')
  let run = 1
  for (let i = 1; i < tokens.length; i++) {
    if (tokens[i] === tokens[i - 1] && tokens[i].length <= REPEAT_TOKEN_MAX_LEN) {
      run += 1
      if (run >= REPEAT_MIN) return true
    } else {
      run = 1
    }
  }
  return false
}

/**
 * S1-2/S1-7/S27-12: Whisper定型ノイズ・括弧囲みの効果音表記・同語反復の幻覚を除外する。
 * 文中に括弧を含む通常文は除外しない。
 */
export function isNoiseText(text: string): boolean {
  const trimmed = text.trim()
  if (WHISPER_NOISE_RE.test(trimmed)) return true
  if (hasRunawayRepetition(trimmed)) return true
  return (
    /^\*[\s\S]+\*$/.test(trimmed) ||
    /^\[[\s\S]+\]$/.test(trimmed) ||
    /^\([\s\S]+\)$/.test(trimmed) ||
    /^【[\s\S]+】$/.test(trimmed)
  )
}

/** 直前セグメントに結合すべきか(R17): 同一話者・同一言語・時間近接(gapMs以内) */
export function shouldMerge(
  prev: MergeableSegment | null,
  next: MergeableSegment,
  gapMs = MERGE_GAP_MS
): boolean {
  if (!prev || prev.speaker !== next.speaker || prev.lang !== next.lang) return false
  const prevEndMs = prev.endMs ?? prev.startMs
  return next.startMs - prevEndMs <= gapMs
}

/** 結合後のテキスト(日中は無空白連結、それ以外はスペース連結) */
export function mergeText(prevText: string, nextText: string, lang: string): string {
  const prev = prevText.trim()
  const next = nextText.trim()
  if (!prev) return next
  if (!next) return prev
  return lang === 'ja' || lang === 'zh' ? `${prev}${next}` : `${prev} ${next}`
}
