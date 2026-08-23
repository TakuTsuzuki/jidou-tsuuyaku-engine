import type { Lang } from '@shared/types'

/**
 * S44-1: 字幕の速報(暫定)訳レーン。
 * STT partialの成長するテキストを文単位でキャッシュしながら訳し、確定(清書)前に
 * 「直して直して」型の暫定訳を表示へ流す。ユーザー決定(2026-08-23):
 * 速報=画面上で書き換わってよい / 清書=確定時に文脈込みで訳し直して置換(既存レーン)。
 *
 * 設計:
 * - デバウンス+latest-wins: セグメントごとに同時飛行1。飛行中の新partialはdirtyで
 *   完了後に1回だけ追走(IncrementalTranslatorと同型)。翻訳キュー(S43-6)を詰まらせない
 * - 文キャッシュ: 完結した文は1回だけ訳す。再訳対象は末尾の未完部分だけなので、
 *   1飛行の翻訳量はセグメント長に比例しない
 * - settle(確定)後・reset(セッション境界)後は一切emitしない(清書レーンとの競合防止)
 */

const SENTENCE_END = /[。.!?！？]/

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
  target: Lang
  sourceLang?: Lang
  track: 'remote' | 'me'
  /**
   * S45-3改: 'live'=末尾未完部分も訳す(自分の行を持つ新規発話) /
   * 'sentence'=完結文のみ・キャッシュ増分のみ訳す(結合継続)。
   * 結合継続をliveで訳すと密集地帯で速報飛行がMTレーンを飽和させ、
   * 清書が押し出された(ストレス実測: 未訳5件・滞留47s)。負荷を1飛行≦新規1文に有界化
   */
  mode: 'live' | 'sentence'
  latestText: string
  lastTranslatedText: string
  sentenceCache: Map<string, string>
  timer: ReturnType<typeof setTimeout> | null
  inFlight: boolean
  dirty: boolean
  closed: boolean
  /**
   * S45-3: settle(確定)で+1する世代。確定前に開始した飛行の結果を、確定後の
   * 清書の上へ遅れて書かないためのガード。結合継続(確定済みidへの新しいpartial)は
   * 再オープンして新世代で速報を再開する(文キャッシュは持ち越す=増分だけ訳す)
   */
  version: number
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

const joinFor = (target: Lang, parts: string[]): string =>
  parts.filter(Boolean).join(target === 'ja' || target === 'zh' ? '' : ' ')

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
    track: 'remote' | 'me',
    mode: 'live' | 'sentence' = 'live'
  ): void {
    let s = this.segments.get(segmentId)
    if (!s) {
      s = {
        target,
        sourceLang,
        track,
        mode,
        latestText: fullText,
        lastTranslatedText: '',
        sentenceCache: new Map(),
        timer: null,
        inFlight: false,
        dirty: false,
        closed: false,
        version: 0
      }
      this.segments.set(segmentId, s)
      // 初回partialはデバウンスを待たず即訳する(訳初出レイテンシの短縮)。
      // 以後の更新はデバウンス+latest-winsで合流する
      void this.fly(segmentId)
      return
    }
    if (s.closed) {
      // S45-3: 結合継続(確定済みセグメントへ後続発話が結合される)の再オープン。
      // 旧世代の飛行結果は捨てられ、文キャッシュだけを持ち越す
      s.closed = false
      s.version++
      s.inFlight = false
      s.dirty = false
      s.mode = mode
      s.latestText = fullText
      s.sourceLang = sourceLang
      void this.fly(segmentId)
      return
    }
    s.latestText = fullText
    s.sourceLang = sourceLang
    s.mode = mode
    if (s.inFlight) {
      s.dirty = true
      return
    }
    if (s.timer) return // 既にデバウンス待ち(最新textは上で更新済み)
    s.timer = setTimeout(() => {
      s.timer = null
      void this.fly(segmentId)
    }, this.cfg().debounceMs)
  }

  /**
   * 確定(清書レーンが引き継ぐ)。settle前に開始した飛行の結果は捨てる。
   * S45-3: 結合継続の新しいofferは再オープンされる(打ち切りではなく世代切替)
   */
  settle(segmentId: string): void {
    const s = this.segments.get(segmentId)
    if (!s) return
    s.closed = true
    s.version++
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
  }

  /** セッション境界。全状態を破棄する */
  reset(): void {
    for (const s of this.segments.values()) {
      if (s.timer) clearTimeout(s.timer)
      s.closed = true
    }
    this.segments.clear()
  }

  private async fly(segmentId: string): Promise<void> {
    const s = this.segments.get(segmentId)
    if (!s || s.closed || s.inFlight) return
    s.inFlight = true
    const version = s.version
    const source = s.latestText
    try {
      const { complete, tail } = splitSentences(source)
      if (s.mode === 'sentence' && complete.every((c) => s.sentenceCache.has(c))) {
        return // 新規の完結文なし=訳す増分なし(負荷有界化)
      }
      const parts: string[] = []
      for (const sentence of complete) {
        let cached = s.sentenceCache.get(sentence)
        if (cached === undefined) {
          cached = await this.translate({
            text: sentence,
            targetLang: s.target,
            sourceLang: s.sourceLang,
            track: s.track
          })
          if (s.closed || s.version !== version) return
          s.sentenceCache.set(sentence, cached)
        }
        parts.push(cached)
      }
      if (s.mode === 'live' && tail.length >= this.cfg().minTailChars) {
        const tailTr = await this.translate({
          text: tail,
          targetLang: s.target,
          sourceLang: s.sourceLang,
          track: s.track
        })
        if (s.closed || s.version !== version) return
        parts.push(tailTr)
      }
      if (s.closed || s.version !== version || parts.length === 0) return
      const joined = joinFor(s.target, parts)
      if (joined && source !== s.lastTranslatedText) {
        s.lastTranslatedText = source
        if (process.env.JIDO_E2E === '1') {
          console.log(`[dbg] provisional emit ${segmentId} len=${joined.length}`)
        }
        this.emit(segmentId, s.target, joined)
      }
    } catch (err) {
      // 速報レーンの失敗は黙って次のpartialに任せる(清書レーンが最終品質を担保)
      if (process.env.JIDO_E2E === '1') {
        console.log(`[dbg] provisional FAIL ${segmentId}: ${(err as Error).message}`)
      }
    } finally {
      s.inFlight = false
      if (s.dirty && !s.closed) {
        s.dirty = false
        void this.fly(segmentId)
      }
    }
  }
}
