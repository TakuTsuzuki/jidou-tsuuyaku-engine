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
 * S1-2/S1-7: Whisper定型ノイズと、全体が括弧で囲まれた効果音表記を除外する。
 * 文中に括弧を含む通常文は除外しない。
 */
export function isNoiseText(text: string): boolean {
  const trimmed = text.trim()
  if (WHISPER_NOISE_RE.test(trimmed)) return true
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
