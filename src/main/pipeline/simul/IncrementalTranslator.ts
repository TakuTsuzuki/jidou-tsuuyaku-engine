import type { Lang } from '@shared/types'
import { LANG_LABEL } from '@shared/types'
import { guardAppend } from '@shared/simul/appendOnly'

/**
 * S16-5: 逐次翻訳(INV-2/INV-3)。
 * 「確定訳(dst)+全ソース(src)→続きだけをappend」プロンプトでLLMをストリーミング呼び出しし、
 * 出力はguardAppendを通して文境界単位でのみdstCommittedへ昇格→onCommit(delta)。
 * - flightは直列(同時に1つ)。実行中に届いた新コミットはdirtyで完了後1回だけ追走
 * - finalize()はソース全量をカバーする訳の確定まで完走する(INV-3)
 * - guardAppendのabort時はdstを変えずフライトを破棄し、再フライトで回復する
 *
 * LLM呼び出しはコンストラクタ注入(TranslateFn)でテスト可能にする。
 */

export type TranslateFn = (system: string, user: string) => AsyncIterable<string>

export interface IncrementalTranslatorConfig {
  /** srcがこの文字数伸びたらフライト開始 */
  minCommitChars: number
  /** フライト開始のデバウンス(細かいコミットの合流) */
  debounceMs: number
}

export interface IncrementalTranslatorCallbacks {
  /** dstCommittedへ昇格した訳の増分(文境界単位。単調。INV-2) */
  onCommit(delta: string): void
  /** フライト失敗(ネットワーク・abort連発)。縮退判断は上位 */
  onError?(err: Error): void
  /** フライト正常完了(上位の連続失敗カウンタのリセット用) */
  onFlightSuccess?(): void
}

/** 文末記号(dst昇格の境界)。sentenceChunkのSENTENCE_ENDと同じ集合 */
const SENTENCE_END = /[。.!?!?]/

/**
 * S30-1: 小型オンデバイスLLM(Apple FM 3B)はプロンプトのXML風タグを出力へ漏らすことがある
 * (実測: <committed_translation>等)。訳文にタグが現れることは無いため、完成タグと
 * 末尾の未完タグ(次チャンクで閉じる途中)を出力から除去してから昇格判定する
 */
export function stripTagJunk(text: string): string {
  // タグ形(<name>や</name>。空白を含まない)のみ除去し、数式等の不等号は保持する
  return text
    .replace(/<\/?[a-zA-Z_][^<>\s]{0,40}>/g, '')
    .replace(/<\/?[a-zA-Z_]?[^<>\s]{0,40}$/, '')
}

/** pendingのうち文境界までを返す(最後の文末記号まで。なければ'') */
function completeSentences(pending: string): string {
  for (let i = pending.length - 1; i >= 0; i--) {
    if (SENTENCE_END.test(pending[i])) return pending.slice(0, i + 1)
  }
  return ''
}

export class IncrementalTranslator {
  private src = ''
  private dst = ''
  private targetLang: Lang
  private context: string
  private inFlight = false
  private dirty = false
  private closed = false
  private debounceTimer: ReturnType<typeof setTimeout> | null = null
  /** 直近フライト開始時点のsrc長(minCommitChars判定の基準) */
  private coveredSrcLen = 0
  private finalizeWaiters: Array<() => void> = []
  private finalizePending = false

  constructor(
    private translate: TranslateFn,
    private cfg: IncrementalTranslatorConfig,
    private cb: IncrementalTranslatorCallbacks,
    opts: { targetLang: Lang; context: string }
  ) {
    this.targetLang = opts.targetLang
    this.context = opts.context
  }

  get srcCommitted(): string {
    return this.src
  }

  get dstCommitted(): string {
    return this.dst
  }

  setTargetLang(lang: Lang): void {
    this.targetLang = lang
  }

  /** S16: simulは文脈注入可能(S8-6v2でrealtimeに不可能だった対応)。次フライトから反映 */
  setContext(context: string): void {
    this.context = context
  }

  /** コミット済みソースの増分を足す */
  addSource(delta: string): void {
    if (this.closed || delta === '') return
    this.src += delta
    if (this.inFlight) {
      this.dirty = true
      return
    }
    if (this.src.length - this.coveredSrcLen >= this.cfg.minCommitChars) {
      this.scheduleFlight()
    }
  }

  /** 発話確定。ソース全量をカバーする訳が確定するまで完走する(INV-3) */
  finalize(): Promise<void> {
    if (this.closed) return Promise.resolve()
    this.finalizePending = true
    const done = new Promise<void>((resolve) => this.finalizeWaiters.push(resolve))
    if (!this.inFlight) {
      this.clearDebounce()
      void this.runFlight()
    } else {
      this.dirty = true
    }
    return done
  }

  close(): void {
    this.closed = true
    this.clearDebounce()
    this.resolveFinalize()
  }

  private clearDebounce(): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer)
      this.debounceTimer = null
    }
  }

  private scheduleFlight(): void {
    if (this.debounceTimer) return
    if (this.cfg.debounceMs <= 0) {
      void this.runFlight()
      return
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null
      if (!this.inFlight && !this.closed) void this.runFlight()
    }, this.cfg.debounceMs)
  }

  private resolveFinalize(): void {
    const waiters = this.finalizeWaiters
    this.finalizeWaiters = []
    this.finalizePending = false
    for (const w of waiters) w()
  }

  /** 1フライト実行し、dirty/finalizeが残っていれば追走する(直列化の唯一の入口) */
  private async runFlight(): Promise<void> {
    if (this.inFlight || this.closed) return
    this.inFlight = true
    let failStreak = 0
    try {
      while (!this.closed) {
        this.dirty = false
        const finalizing = this.finalizePending
        const ok = await this.flightOnce(finalizing ? 'finalize' : 'continue')
        failStreak = ok ? 0 : failStreak + 1
        if (failStreak >= 3) {
          // 連続失敗はここで打ち切る(致命判断は上位がonErrorの連続回数で行う)
          this.resolveFinalize()
          break
        }
        if (ok && finalizing && !this.dirty) {
          this.resolveFinalize()
          break
        }
        // dirty=実行中に新コミット(1回だけ追走) / !ok=abort・失敗後の再開
        if (ok && !this.dirty && !this.finalizePending) break
      }
    } finally {
      this.inFlight = false
      if (this.closed) this.resolveFinalize()
    }
  }

  /** 1回のLLM呼び出し。文境界単位でdstへ昇格。戻り値=正常完走したか */
  private async flightOnce(mode: 'continue' | 'finalize'): Promise<boolean> {
    const srcSnapshot = this.src
    const dstBase = this.dst
    this.coveredSrcLen = srcSnapshot.length
    let raw = ''
    let output = ''
    try {
      for await (const chunk of this.translate(this.buildSystem(), this.buildUser(srcSnapshot, dstBase, mode))) {
        if (this.closed) return false
        raw += chunk
        output = stripTagJunk(raw)
        const { appendDelta, abort } = guardAppend(dstBase, output)
        if (abort) {
          // dstは不変のまま破棄。追走で再開する(abort後の再開)
          this.dirty = true
          this.cb.onError?.(new Error('simul translate: LLMが確定訳の書き換えを試みた(abort)'))
          return false
        }
        this.promote(dstBase, appendDelta, false)
      }
      // ストリーム完走。finalize時は文末がなくても残りを昇格する(INV-3)
      const { appendDelta, abort } = guardAppend(dstBase, output)
      if (!abort) this.promote(dstBase, appendDelta, mode === 'finalize')
      this.cb.onFlightSuccess?.()
      return true
    } catch (err) {
      this.cb.onError?.(err as Error)
      this.dirty = true // ネットワーク失敗も追走で回復を試みる
      return false
    }
  }

  /** dstBase+pendingのうち昇格可能な部分(文境界/finalize時は全量)をdstへ確定する */
  private promote(dstBase: string, pending: string, all: boolean): void {
    const target = all ? pending : completeSentences(pending)
    const promoted = dstBase + target
    if (promoted.length > this.dst.length && promoted.startsWith(this.dst)) {
      const delta = promoted.slice(this.dst.length)
      this.dst = promoted
      this.cb.onCommit(delta)
    }
  }

  private buildSystem(): string {
    const langName = LANG_LABEL[this.targetLang]
    // S30-1: systemは固定規則のみ(完全静的=prompt cachingが最大化)。可変のcontextはuser側へ。
    // Apple FMはinstructionsに日英混在の用語集等が入ると言語判定に失敗し
    // unsupportedLanguageOrLocaleで全滅する(E2E offline実測)ため、混在テキストを置かない
    return [
      `あなたはプロの同時通訳者です。話者の発話を${langName}へ逐次通訳しています。`,
      '確定済み訳は既に音声として相手に流れており、絶対に変更できません。',
      `- 確定済み訳の続きとして自然につながる${langName}の増分だけを出力する`,
      '- 繰り返し・言い直し・訂正・前置き・注記を一切出力しない',
      '- ソース末尾が文として未完でも、確定して訳せる部分までを訳す。安全に追加できる訳がなければ何も出力しない',
      '- <context>内の用語集の訳語を必ず使う',
      '- 出力は訳文増分のプレーンテキストのみ。タグ・原文・話者名を出力しない'
    ].join('\n')
  }

  private buildUser(src: string, dst: string, mode: 'continue' | 'finalize'): string {
    const contextBlock = this.context ? `<context>${this.context}</context>` : ''
    return `${contextBlock}<source>${src}</source><committed_translation>${dst}</committed_translation><mode>${mode}</mode>`
  }
}
