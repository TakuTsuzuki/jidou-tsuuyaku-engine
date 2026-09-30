import type { Lang } from '@shared/types'
import { SENTENCE_END_PATTERN as SENTENCE_END } from '@shared/sentenceEnd'
import { textJoiner } from '@shared/segmentMerge'

/**
 * S44-1: 字幕の速報(暫定)訳レーン。
 * STT partialの成長するテキストを文単位でキャッシュしながら訳し、確定(清書)前に
 * 「直して直して」型の暫定訳を表示へ流す。ユーザー決定(2026-08-23):
 * 速報=画面上で書き換わってよい / 清書=確定時に文脈込みで訳し直して置換(既存レーン)。
 *
 * 設計:
 * - ターゲット別状態: 1セグメント×Nターゲットが文キャッシュ・latest-winsを独立に持つ
 * - デバウンス+latest-wins: セグメントごとに同時飛行1。ターゲット別の待機要求を直列に
 *   消化し、飛行中の新partialは完了後に1回だけ追走。翻訳キュー(S43-6)を詰まらせない
 * - 文キャッシュ: 完結した文は1回だけ訳す。再訳対象は末尾の未完部分だけなので、
 *   1飛行の翻訳量はセグメント長に比例しない
 * - settle(確定)後・reset(セッション境界)後は一切emitしない(清書レーンとの競合防止)
 */


export interface ProvisionalConfig {
  /** partial到着からこの時間まとめてから訳す(細かい揺れの合流) */
  debounceMs: number
  /** 末尾未完部分がこの文字数未満なら訳さない(1〜2文字の点滅防止) */
  minTailChars: number
}

export interface ProvisionalRequest {
  text: string
  targetLang: Lang
  sourceLang?: Lang
  /** S45-1: 翻訳レーン選択用(remote/meで別プロセス。CORE-1) */
  track: 'remote' | 'me'
}

type TranslateFn = (req: ProvisionalRequest) => Promise<string>
type EmitFn = (segmentId: string, target: Lang, text: string) => void

interface SegmentState {
  targets: Map<Lang, TargetState>
  queue: Lang[]
  inFlight: boolean
  closed: boolean
}

interface TargetState {
  target: Lang
  sourceLang?: Lang
  track: 'remote' | 'me'
  latestText: string
  lastTranslatedText: string
  sentenceCache: Map<string, string>
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
  queued: boolean
  dirty: boolean
}

/** 完結文の列と末尾未完部分に分ける */
export function splitSentences(text: string): { complete: string[]; tail: string } {
  const complete: string[] = []
  let rest = text
  for (;;) {
    const idx = rest.search(SENTENCE_END)
    if (idx < 0) break
    complete.push(rest.slice(0, idx + 1).trim())
    rest = rest.slice(idx + 1)
  }
  return { complete: complete.filter(Boolean), tail: rest.trim() }
}

// D-8: 連結の区切りは発言ログの段落連結と同じ規則(textJoiner)
const joinFor = (target: Lang, parts: string[]): string => parts.filter(Boolean).join(textJoiner(target))

export class ProvisionalTranslator {
  private segments = new Map<string, SegmentState>()

  constructor(
    private readonly translate: TranslateFn,
    private readonly emit: EmitFn,
    private readonly cfg: () => ProvisionalConfig
  ) {}

  /** partial到着ごとに呼ぶ。デバウンス後にlatest-winsで訳す */
  offer(
    segmentId: string,
    target: Lang,
    fullText: string,
    sourceLang: Lang | undefined,
    track: 'remote' | 'me'
  ): void {
    let segment = this.segments.get(segmentId)
    if (segment?.closed) return
    if (!segment) {
      segment = {
        targets: new Map(),
        queue: [],
        inFlight: false,
        closed: false
      }
      this.segments.set(segmentId, segment)
    }

    let targetState = segment.targets.get(target)
    if (!targetState) {
      targetState = {
        target,
        sourceLang,
        track,
        latestText: fullText,
        lastTranslatedText: '',
        sentenceCache: new Map(),
        timer: null,
        inFlight: false,
        queued: false,
        dirty: false
      }
      segment.targets.set(target, targetState)
      // 初回partialはデバウンスを待たず即訳する(訳初出レイテンシの短縮)。
      // 他targetが飛行中なら同一セグメントの直列キューで待つ。
      this.enqueue(segmentId, target)
      return
    }
    targetState.latestText = fullText
    targetState.sourceLang = sourceLang
    targetState.track = track
    if (targetState.inFlight) {
      targetState.dirty = true
      return
    }
    if (targetState.queued || targetState.timer) return // 待機中(最新textは上で更新済み)
    targetState.timer = setTimeout(() => {
      targetState.timer = null
      this.enqueue(segmentId, target)
    }, this.cfg().debounceMs)
  }

  /** 確定(清書レーンが引き継ぐ)。以後このセグメントへはemitしない */
  settle(segmentId: string): void {
    const segment = this.segments.get(segmentId)
    if (!segment) return
    segment.closed = true
    segment.queue = []
    for (const targetState of segment.targets.values()) {
      if (targetState.timer) clearTimeout(targetState.timer)
      targetState.timer = null
      targetState.queued = false
    }
    // 飛行中のflightはclosedを見て結果を捨てる。stateはreset()まで残す(再offer拒否)
  }

  /** セッション境界。全状態を破棄する */
  reset(): void {
    for (const segment of this.segments.values()) {
      segment.closed = true
      segment.queue = []
      for (const targetState of segment.targets.values()) {
        if (targetState.timer) clearTimeout(targetState.timer)
        targetState.timer = null
        targetState.queued = false
      }
    }
    this.segments.clear()
  }

  private enqueue(segmentId: string, target: Lang): void {
    const segment = this.segments.get(segmentId)
    const targetState = segment?.targets.get(target)
    if (!segment || segment.closed || !targetState || targetState.queued) return
    targetState.queued = true
    segment.queue.push(target)
    this.drain(segmentId)
  }

  private drain(segmentId: string): void {
    const segment = this.segments.get(segmentId)
    if (!segment || segment.closed || segment.inFlight) return
    for (;;) {
      const target = segment.queue.shift()
      if (!target) return
      const targetState = segment.targets.get(target)
      if (!targetState) continue
      targetState.queued = false
      void this.fly(segmentId, target)
      return
    }
  }

  private async fly(segmentId: string, target: Lang): Promise<void> {
    const segment = this.segments.get(segmentId)
    const targetState = segment?.targets.get(target)
    if (!segment || segment.closed || segment.inFlight || !targetState || targetState.inFlight) return
    segment.inFlight = true
    targetState.inFlight = true
    const source = targetState.latestText
    try {
      const { complete, tail } = splitSentences(source)
      const parts: string[] = []
      for (const sentence of complete) {
        let cached = targetState.sentenceCache.get(sentence)
        if (cached === undefined) {
          cached = await this.translate({
            text: sentence,
            targetLang: targetState.target,
            sourceLang: targetState.sourceLang,
            track: targetState.track
          })
          if (segment.closed) return
          targetState.sentenceCache.set(sentence, cached)
        }
        parts.push(cached)
      }
      if (tail.length >= this.cfg().minTailChars) {
        const tailTr = await this.translate({
          text: tail,
          targetLang: targetState.target,
          sourceLang: targetState.sourceLang,
          track: targetState.track
        })
        if (segment.closed) return
        parts.push(tailTr)
      }
      if (segment.closed || parts.length === 0) return
      const joined = joinFor(targetState.target, parts)
      if (joined && source !== targetState.lastTranslatedText) {
        targetState.lastTranslatedText = source
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] provisional emit ${segmentId} len=${joined.length}`)
        }
        this.emit(segmentId, targetState.target, joined)
      }
    } catch (err) {
      // 速報レーンの失敗は黙って次のpartialに任せる(清書レーンが最終品質を担保)
      if (process.env.JIDO_E2E === '1') {
        console.log(`[dbg] provisional FAIL ${segmentId}: ${(err as Error).message}`)
      }
    } finally {
      targetState.inFlight = false
      segment.inFlight = false
      if (targetState.dirty && !segment.closed) {
        targetState.dirty = false
        this.enqueue(segmentId, target)
      }
      this.drain(segmentId)
    }
  }
}
