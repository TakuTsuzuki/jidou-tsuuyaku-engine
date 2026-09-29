import { containment, textNgrams } from '@shared/logArbiter'
import { config } from '../config'
import type { SpeechTerminalOutcome } from '@shared/speechOutcome'
import type { TranslationFailure } from '@shared/translationRetry'
import { TRAILING_SENTENCE_END_PATTERN as SENTENCE_END } from '@shared/sentenceEnd'

export type TranscriptStream = 'source' | 'spoken'

export interface SpeakTranscriptDraft {
  id: string
  source: string
  spoken: string
  isFinal: boolean
  speechOutcome?: SpeechTerminalOutcome
  /** S66-2: set when the consecutive lane fell back to speaking the source because translation failed. */
  translationFailure?: TranslationFailure
  /**
   * S35 Phase2: 発話の実区間(壁時計ms)。逐次通訳の確定経路のみコーディネータが付与し、
   * 発言ログのstartMs/endMs実尺(録音チャンクへのオフセット参照の前提)になる。
   * live S-Tは付与しない(ドラフトが実時間で流れるため現在時刻で足りる)
   */
  window?: { startWallMs: number; endWallMs: number }
}

interface ActiveTranscript {
  id: string
  source: string
  spoken: string
  lastDeltaAt: number
}

interface RecentFinal {
  draft: SpeakTranscriptDraft
  finalizedAt: number
}

export interface TranscriptAgentState {
  sequence: number
  prefix: string
  active: ActiveTranscript | null
  recentFinal: RecentFinal | null
  /**
   * S17-9: セッション中の最後のfinal(時間窓なし)。訳出バックログ(spoken-only)の
   * finalをここへ同一IDでマージし、spokenがsourceへ昇格して「meが相手言語で
   * 話した」扱いになるのを防ぐ(実地2026-08-08: 発話終了後もspokenが約3分継続)
   */
  lastFinal: SpeakTranscriptDraft | null
}

export interface TranscriptTransition {
  state: TranscriptAgentState
  emissions: SpeakTranscriptDraft[]
}

export const TRANSCRIPT_IDLE_FINALIZE_MS = 3_000
export const TRANSCRIPT_PAIRING_WINDOW_MS = 3_000


export function createTranscriptState(prefix = 'st-me'): TranscriptAgentState {
  return { sequence: 0, prefix, active: null, recentFinal: null, lastFinal: null }
}

/** S17-9: spoken同士の連結。デルタ由来の前後空白を正規化して1スペースで繋ぐ。 */
function joinSpoken(head: string, tail: string): string {
  const a = head.trim()
  const b = tail.trim()
  if (!a) return b
  if (!b) return a
  return `${a} ${b}`
}

/**
 * S17-5: 逐次/liveで共有するsource/spokenの確定正規化。
 * 片側しか届かない異常系でも空のmeセグメントを作らない。
 */
export function finalizeTranscriptPair(
  source: string,
  spoken: string
): { source: string; spoken: string } | null {
  const normalizedSource = source.trim()
  const normalizedSpoken = spoken.trim()
  if (!normalizedSource && !normalizedSpoken) return null
  return {
    source: normalizedSource || normalizedSpoken,
    spoken: normalizedSpoken
  }
}

/**
 * デルタ到着ごとに必ずpartialを即時emitする純状態機械。
 * source/spokenの遅延は独立しているため、source確定直後のspokenは
 * 3秒窓内なら同じfinal IDへ投機的に追記する。
 */
export function pushTranscriptDelta(
  state: TranscriptAgentState,
  stream: TranscriptStream,
  delta: string,
  atMs: number
): TranscriptTransition {
  if (!delta) return { state, emissions: [] }

  const recent = state.recentFinal
  if (
    stream === 'spoken' &&
    recent &&
    atMs - recent.finalizedAt <= TRANSCRIPT_PAIRING_WINDOW_MS &&
    !SENTENCE_END.test(recent.draft.spoken)
  ) {
    const draft = { ...recent.draft, spoken: recent.draft.spoken + delta }
    return {
      state: {
        ...state,
        recentFinal: SENTENCE_END.test(draft.spoken) ? null : { draft, finalizedAt: atMs },
        lastFinal: draft
      },
      emissions: [draft]
    }
  }

  const active = state.active ?? {
    id: `${state.prefix}-${state.sequence}`,
    source: '',
    spoken: '',
    lastDeltaAt: atMs
  }
  const nextActive: ActiveTranscript = {
    ...active,
    [stream]: active[stream] + delta,
    lastDeltaAt: atMs
  }
  const partial: SpeakTranscriptDraft = {
    id: nextActive.id,
    source: nextActive.source,
    spoken: nextActive.spoken,
    isFinal: false
  }
  const shouldFinalize =
    SENTENCE_END.test(nextActive.source) ||
    (nextActive.source.length > 0 && SENTENCE_END.test(nextActive.spoken))

  if (!shouldFinalize) {
    return {
      state: {
        ...state,
        sequence: state.active ? state.sequence : state.sequence + 1,
        active: nextActive,
        recentFinal:
          recent && atMs - recent.finalizedAt <= TRANSCRIPT_PAIRING_WINDOW_MS ? recent : null
      },
      emissions: [partial]
    }
  }

  const pair = finalizeTranscriptPair(nextActive.source, nextActive.spoken)
  if (!pair) return { state: { ...state, active: null }, emissions: [partial] }
  const final: SpeakTranscriptDraft = { id: nextActive.id, ...pair, isFinal: true }
  return {
    state: {
      ...state,
      sequence: state.active ? state.sequence : state.sequence + 1,
      active: null,
      recentFinal: { draft: final, finalizedAt: atMs },
      lastFinal: final
    },
    emissions: [partial, final]
  }
}

/**
 * 3秒のデルタ途絶、またはセッション境界(force)で末尾を確定する。
 * S16-7: forceはセッション破棄・再接続の境界を意味するため、投機ペアリング状態
 * (recentFinal/lastFinal)も畳む。残すと次セッション最初のspoken(別発話の訳)が
 * 3秒窓・訳出バックログ経由で旧セグメントへ追記され「訳が1つずれる」誤対応になる
 */
export function flushTranscriptState(
  state: TranscriptAgentState,
  atMs: number,
  force = false,
  dupThreshold = config.speak.spokenBacklogDupThreshold
): TranscriptTransition {
  if (force) {
    const t = flushActive(state, atMs, true, dupThreshold)
    return { state: { ...t.state, recentFinal: null, lastFinal: null }, emissions: t.emissions }
  }
  return flushActive(state, atMs, false, dupThreshold)
}

function flushActive(
  state: TranscriptAgentState,
  atMs: number,
  force: boolean,
  dupThreshold: number
): TranscriptTransition {
  const active = state.active
  if (!active || (!force && atMs - active.lastDeltaAt < TRANSCRIPT_IDLE_FINALIZE_MS)) {
    return { state, emissions: [] }
  }
  // S17-9: source無し(訳出バックログ)のfinalは新規セグメントにせず、直前finalへ
  // 「訳の続き」として同一IDで追記する。spokenをsourceへ昇格させない
  if (!active.source.trim() && active.spoken.trim() && state.lastFinal) {
    // S17-9(v2): 直前final訳の焼き直し(エコー由来の再訳等)は訳の続きではない。
    // 追記すると同一フレーズがfinal訳へ連結増殖する(実地2026-08-10: 約7回連結)
    if (
      containment(textNgrams(active.spoken), textNgrams(state.lastFinal.spoken)) >=
      dupThreshold
    ) {
      return { state: { ...state, active: null }, emissions: [] }
    }
    const merged: SpeakTranscriptDraft = {
      ...state.lastFinal,
      spoken: joinSpoken(state.lastFinal.spoken, active.spoken),
      isFinal: true
    }
    return {
      state: {
        ...state,
        active: null,
        recentFinal: { draft: merged, finalizedAt: atMs },
        lastFinal: merged
      },
      emissions: [merged]
    }
  }
  const pair = finalizeTranscriptPair(active.source, active.spoken)
  if (!pair) return { state: { ...state, active: null }, emissions: [] }
  const final: SpeakTranscriptDraft = { id: active.id, ...pair, isFinal: true }
  return {
    state: {
      ...state,
      active: null,
      recentFinal: { draft: final, finalizedAt: atMs },
      lastFinal: final
    },
    emissions: [final]
  }
}

export interface TranscriptAgentOptions {
  onTranscript(draft: SpeakTranscriptDraft): void
  now?: () => number
  prefix?: string
}

/** S-T runtime: S-Vのtranscript eventを購読するだけで音声経路には触れない。 */
export class TranscriptAgent {
  private state: TranscriptAgentState
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private readonly now: () => number

  constructor(private readonly options: TranscriptAgentOptions) {
    this.now = options.now ?? Date.now
    this.state = createTranscriptState(options.prefix)
  }

  push(stream: TranscriptStream, delta: string): void {
    const transition = pushTranscriptDelta(this.state, stream, delta, this.now())
    this.apply(transition)
    if (delta) this.armIdleFinalize()
  }

  /** live OFF/再接続時は残った投機partialを失わず確定する。 */
  flush(): void {
    this.clearIdleTimer()
    this.apply(flushTranscriptState(this.state, this.now(), true))
  }

  reset(prefix = this.options.prefix): void {
    this.clearIdleTimer()
    this.state = createTranscriptState(prefix)
  }

  private armIdleFinalize(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null
      this.apply(flushTranscriptState(this.state, this.now()))
    }, TRANSCRIPT_IDLE_FINALIZE_MS)
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = null
  }

  private apply(transition: TranscriptTransition): void {
    this.state = transition.state
    for (const draft of transition.emissions) this.options.onTranscript(draft)
  }
}
