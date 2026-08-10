export interface AiOutInterval {
  startMs: number
  endMs: number
}

export interface ArbiterHistory {
  /** S-Tが送出した訳文(直近windowMs) */
  spoken: Array<{ text: string; atMs: number }>
  /** 採択済み相手発話(原文+訳文フラット、直近windowMs) */
  remote: Array<{ text: string; atMs: number }>
}

export interface ArbiterConfig {
  windowMs: number
  containmentThreshold: number
  aiOutTailMs: number
  remoteActiveMs: number
}

export type ArbiterVerdict = 'accept' | 'drop-echo' | 'drop-reverse'

const LATIN_WORD_RE = /[\p{Script=Latin}\p{N}]+/gu
const CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u

/**
 * S19-1: NFKC→小文字化→句読点/記号除去。
 * ラテン単語の境界を保つため空白は残し、その後のトークン化で使う。
 */
function normalizeForNgrams(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}]/gu, '')
}

/** ラテン=空白区切り単語、CJK=文字バイグラム。混在文は両方の和集合。 */
export function textNgrams(text: string): Set<string> {
  const normalized = normalizeForNgrams(text)
  const grams = new Set<string>()

  for (const match of normalized.matchAll(LATIN_WORD_RE)) grams.add(match[0])

  const cjk = Array.from(normalized).filter((char) => CJK_CHAR_RE.test(char))
  for (let i = 0; i + 1 < cjk.length; i += 1) grams.add(`${cjk[i]}${cjk[i + 1]}`)

  return grams
}

/** containment = |candidate∩reference| / |candidate|。 */
export function containment(candidate: Set<string>, reference: Set<string>): number {
  if (candidate.size === 0) return 0
  let matches = 0
  for (const gram of candidate) {
    if (reference.has(gram)) matches += 1
  }
  return matches / candidate.size
}

function inPastWindow(eventAtMs: number, candidateAtMs: number, windowMs: number): boolean {
  const ageMs = candidateAtMs - eventAtMs
  return ageMs >= 0 && ageMs <= windowMs
}

function maximumContainment(
  candidateText: string,
  references: Array<{ text: string; atMs: number }>,
  atMs: number,
  windowMs: number
): number {
  const candidate = textNgrams(candidateText)
  if (candidate.size === 0) return 0

  let maximum = 0
  for (const reference of references) {
    if (!inPastWindow(reference.atMs, atMs, windowMs)) continue
    maximum = Math.max(maximum, containment(candidate, textNgrams(reference.text)))
  }
  return maximum
}

export function judgeRemoteCandidate(
  text: string,
  atMs: number,
  aiOut: AiOutInterval[],
  history: ArbiterHistory,
  cfg: ArbiterConfig
): ArbiterVerdict {
  const duringAiOutput = aiOut.some(
    (interval) => atMs >= interval.startMs && atMs <= interval.endMs + cfg.aiOutTailMs
  )
  if (!duringAiOutput) return 'accept'

  return maximumContainment(text, history.spoken, atMs, cfg.windowMs) >=
    cfg.containmentThreshold
    ? 'drop-echo'
    : 'accept'
}

export function judgeMeCandidate(
  text: string,
  atMs: number,
  aiOut: AiOutInterval[],
  history: ArbiterHistory,
  cfg: ArbiterConfig
): ArbiterVerdict {
  // S19-1(v3): 自送出訳のセルフエコー(仮想マイク誤解決・スピーカー漏れ等で
  // AI音声がmeマイク経路へ回り込むケース。実地2026-08-10: 同文meセグメント7連発)。
  // 判定窓はjudgeRemoteCandidateと同じAI送出タイムライン+tailに限定し、
  // 窓外で本当に自分が同じ内容を話した場合は守る
  const duringAiOutput = aiOut.some(
    (interval) => atMs >= interval.startMs && atMs <= interval.endMs + cfg.aiOutTailMs
  )
  if (
    duringAiOutput &&
    maximumContainment(text, history.spoken, atMs, cfg.windowMs) >= cfg.containmentThreshold
  ) {
    return 'drop-echo'
  }
  return maximumContainment(
    text,
    history.remote,
    atMs,
    Math.min(cfg.windowMs, cfg.remoteActiveMs)
  ) >= cfg.containmentThreshold
    ? 'drop-reverse'
    : 'accept'
}

/** S19-4: 履歴だけを保持し、採否自体は上の純関数へ委譲する薄いクラス。 */
export class LogArbiter {
  private readonly history: ArbiterHistory = { spoken: [], remote: [] }

  constructor(
    private readonly cfg: ArbiterConfig,
    private readonly aiOutIntervals: () => AiOutInterval[] = () => []
  ) {}

  judgeRemote(text: string, atMs: number): ArbiterVerdict {
    this.prune(atMs)
    return judgeRemoteCandidate(text, atMs, this.aiOutIntervals(), this.history, this.cfg)
  }

  judgeMe(text: string, atMs: number): ArbiterVerdict {
    this.prune(atMs)
    return judgeMeCandidate(text, atMs, this.aiOutIntervals(), this.history, this.cfg)
  }

  rememberSpoken(text: string, atMs: number): void {
    this.remember(this.history.spoken, text, atMs)
  }

  rememberRemote(text: string, atMs: number): void {
    this.remember(this.history.remote, text, atMs)
  }

  reset(): void {
    this.history.spoken = []
    this.history.remote = []
  }

  private remember(
    entries: Array<{ text: string; atMs: number }>,
    text: string,
    atMs: number
  ): void {
    const normalized = text.trim()
    if (!normalized) return
    entries.push({ text: normalized, atMs })
    this.prune(atMs)
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.cfg.windowMs
    this.history.spoken = this.history.spoken.filter((entry) => entry.atMs >= cutoff)
    this.history.remote = this.history.remote.filter((entry) => entry.atMs >= cutoff)
  }
}
