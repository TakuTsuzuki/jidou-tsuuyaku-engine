import type { AppleHelperEvent, AppleHelperToken } from './appleSpeech'
import type { SttEvent } from './SttProvider'
import { SENTENCE_END_PATTERN as SENTENCE_END } from '@shared/sentenceEnd'

/**
 * S62-5: 1つのレーンで2つの言語を並走させ、話された言語で書き起こす。
 *
 * Apple SpeechTranscriberはlocale固定で、別言語の音声には空か当て字を返す(実測: 英語認識に
 * 日本語→確信度0.1〜0.5、日本語認識に英語→ローマ字)。レーンの言語(主言語A)を優先し、Aが
 * 聞き取れていない時間だけ相手側の言語(並走言語B)で埋める。AとBは同じ`LanguageStream`で持ち、
 * 規則は言語に対して対称にする。
 *
 * **表示(速報)**: 各言語の速報のうち、まだ確定に使っていない部分を出す。当て字は出さない。
 * - CJKの言語はラテン文字の連なりを除き、本来の文字(漢字・ひらがな・ハングル)を含むものだけ。
 * - 句が確定した速報は、確信度が`TRUST`未満なら出さない(当て字0.16〜0.54、本物0.91〜0.97)。
 * - ラテン文字の言語の途中の速報は、もう一方(CJK)がいま本来の文字で伸びている間は出さない。
 * - もう一方の言語が確信度高く話した時間の速報は出さない(実測: 英語認識が「はいそうですね」を
 *   "Hi, so Destiny." 確信度0.54〜0.6で書いた)。
 *
 * **確定**: Aの確定文(精度優先)と、Aの速報が句を確定したもの(1〜2秒で届き確信度を持つ)を、
 * 文末記号と文字種で区間に分ける。Aの本文は精度優先から、聞き取れているかの判定は早い方から取る。
 * - 精度優先の区間で確信度`STRONG`以上(CJKなら本来の文字を含む)ならそのまま確定する。
 * - 確信度が足りない区間と、Aの確定の間の空きを「穴」とし、古い順に埋める。
 *   1. Bの速報の完全な文で、信頼できるもの(確信度`TRUST`以上、または確信度がなく文字種で
 *      言語が確かなもの)があればそれ。精度優先の確定を待たない(Bは別言語をまたいで長く束ね、
 *      待つと後の行より遅れる)。
 *   2. Bの精度優先の確定がその穴を過ぎたら、その単語がAより`MARGIN`以上良ければそれ、
 *      でなければAの本文。
 * - 確定文は話された順に出す。ある時刻の確定文は、それより前がすべて決着する(Aの精度優先が
 *   そこまで判定し、手前に埋まっていない穴がない)まで待つ。Listenは1秒を超えて遅れた確定を
 *   「いま」の位置へ置く(S1-13(v2))ので、順番を入れ替えて出すと行の順番が崩れる。待つ間も速報は
 *   表示されている。`HOLD_MS`を超えたら順番より表示を優先して出す。
 * - Bを発話の途中で確定させない(Appleは要求時点で切り、切れ目の語を落とす)。Aから
 *   `MAX_SECONDARY_LAG_MS`遅れたときだけ確定を求める。
 *
 * 時刻は発声区間で比べる。Appleの単語rangeは前の無音や別言語部分を先頭に抱える(実測「は」が
 * 9.8〜16.1秒)ので、単語の発声は終端から最大`CORE_MS`とみなす。
 */
export const DUAL_LOCALE = Object.freeze({
  STRONG: 0.75,
  MARGIN: 0.15,
  FLOOR: 0.5,
  TRUST: 0.6,
  CORE_MS: 400,
  GAP_MS: 300,
  HOLD_MS: 8_000,
  MAX_SECONDARY_LAG_MS: 20_000
})

export interface Final { text: string; lang: string; startMs: number; endMs: number }
export interface Draft { text: string; startMs: number; endMs: number }

type Script = 'cjk' | 'latin'
interface Span { startMs: number; endMs: number }

const NATIVE_CJK = /[぀-ゟ㐀-鿿가-힯]/
const ANY_CJK = /[぀-ヿ㐀-鿿가-힯]/
const LATIN = /[A-Za-zÀ-ɏ]/
const LATIN_RUN = /[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ0-9'’\-\s.,!?]*/g

export const scriptOfLang = (lang: string): Script =>
  lang === 'ja' || lang.startsWith('zh') || lang === 'ko' ? 'cjk' : 'latin'

const voicedStart = (token: AppleHelperToken): number =>
  token.endMs - Math.min(token.endMs - token.startMs, DUAL_LOCALE.CORE_MS)
const voicedAt = (token: AppleHelperToken): number => (voicedStart(token) + token.endMs) / 2
const overlapMs = (a: Span, b: Span): number => Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))

function meanConfidence(tokens: readonly AppleHelperToken[]): number | null {
  const scored = tokens.filter(token => token.confidence !== undefined)
  return scored.length ? scored.reduce((sum, token) => sum + token.confidence!, 0) / scored.length : null
}

/** 途中で区切られた結果の省略記号は語ではない(実測 "budget......., but")。 */
export function joinTokens(tokens: readonly AppleHelperToken[]): string {
  return tokens.map(token => token.text).join('').replace(/(?:\.{2,}|…+)/g, '').replace(/\s+([,、])/g, '$1').trim()
}

/** 単語列を文末記号の直後と文字種(ラテン⇔CJK)の切り替わりで区間へ分ける。 */
export function splitRegions(tokens: readonly AppleHelperToken[]): AppleHelperToken[][] {
  const regions: AppleHelperToken[][] = []
  let current: AppleHelperToken[] = []
  let script: 'cjk' | 'latin' | null = null
  for (const token of tokens) {
    const next = ANY_CJK.test(token.text) ? 'cjk' : LATIN.test(token.text) ? 'latin' : null
    if (current.length && next && script && next !== script) { regions.push(current); current = [] }
    current.push(token)
    if (next) script = next
    if (SENTENCE_END.test(token.text)) { regions.push(current); current = []; script = null }
  }
  if (current.length) regions.push(current)
  return regions
}

interface Phrase {
  startMs: number
  endMs: number
  text: string
  tokens?: AppleHelperToken[]
  final: boolean
  used: number
  /** 文末の文字位置→その文が初めて完成したときの句の終端(文の終わりの上限。速報は音声より遅れて伸びる) */
  seen: Map<number, number>
}
interface Sentence { from: number; to: number; endMs: number; complete: boolean; confidence: number | null }

/** 1つの言語の速報(句)と精度優先の単語。AにもBにも同じものを使う。 */
export class LanguageStream {
  readonly script: Script
  /** CJKの言語がラテン文字の言語と組む(ラテン文字は相手の音声の当て字) */
  private readonly stripLatin: boolean
  private phrases: Phrase[] = []
  private words: AppleHelperToken[] = []
  throughMs = 0

  constructor(readonly lang: string, otherLang: string) {
    this.script = scriptOfLang(lang)
    this.stripLatin = this.script === 'cjk' && scriptOfLang(otherLang) === 'latin'
  }

  /** 本文がこの言語で書かれたと文字種から言えるか(文字種の異なる対でだけ判定する)。 */
  native(text: string): boolean {
    return !this.stripLatin || NATIVE_CJK.test(text)
  }

  /**
   * L-A4: カタカナ(と記号)だけの本文。ラテン文字の言語と組むCJKでは、相手の音声の当て字か本来の外来語か
   * 文字種だけでは決められない(「テスト」「サーバー」は日本語の発話でもこうなる)。
   */
  ambiguous(text: string): boolean {
    return this.stripLatin && !NATIVE_CJK.test(text) && ANY_CJK.test(text)
  }

  pushFast(event: AppleHelperEvent): void {
    if (event.type !== 'partial' && event.type !== 'final') return
    const text = (event.text ?? '').trim()
    const startMs = event.startMs ?? 0
    const endMs = event.endMs ?? startMs
    const last = this.phrases.at(-1)
    const replacing = last && !last.final && last.startMs < endMs
    if (replacing) this.phrases.pop()
    const seen = new Map(replacing ? last!.seen : [])
    let offset = 0
    for (const char of text) {
      offset += char.length
      if (SENTENCE_END.test(char) && !seen.has(offset)) seen.set(offset, endMs)
    }
    this.phrases.push({ startMs, endMs, text, tokens: event.type === 'final' ? event.tokens : undefined,
      final: event.type === 'final', used: replacing ? Math.min(last!.used, text.length) : 0, seen })
  }

  /** `span`の間に話され始めた、まだ使っていない本文があるか(あれば決着を待つ)。 */
  pendingIn(span: Span): boolean {
    return this.phrases.some(phrase => phrase.endMs > span.startMs && phrase.startMs < span.endMs + 200 &&
      this.sentences(phrase).some((sentence, index, all) => sentence.from >= phrase.used &&
        sentence.endMs >= span.startMs - 200 && (all[index - 1]?.endMs ?? phrase.startMs) <= span.endMs + 200 &&
        this.native(this.clean(phrase.text.slice(sentence.from, sentence.to))) &&
        /[\p{L}]/u.test(this.clean(phrase.text.slice(sentence.from, sentence.to)))))
  }

  pushAccurate(event: AppleHelperEvent): void {
    for (const token of event.tokens ?? []) {
      if (!token.text.trim() || (this.stripLatin && !ANY_CJK.test(token.text) && LATIN.test(token.text))) continue
      this.words.push(token)
    }
    this.throughMs = Math.max(this.throughMs, event.finalizedThroughMs ?? event.endMs ?? 0)
  }

  /** いま本来の文字で速報が伸びているか(相手のラテン文字の速報を当て字とみなす手がかり)。 */
  hearingNative(): boolean {
    const last = this.phrases.at(-1)
    return this.script === 'cjk' && !!last && !last.final && NATIVE_CJK.test(this.clean(last.text).slice(-4))
  }

  /** 表示する速報。確定に使った部分、当て字、もう一方が話した時間(`otherSpoke`)を除く。 */
  draft(otherHearingNative: boolean, otherSpoke: readonly Span[]): Draft | null {
    const shown = this.phrases.filter(phrase => phrase.used < phrase.text.length &&
      otherSpoke.reduce((sum, span) => sum + overlapMs(phrase, span), 0) * 2 < phrase.endMs - phrase.startMs &&
      (phrase.final
        ? (meanConfidence(phrase.tokens ?? []) ?? 1) >= DUAL_LOCALE.TRUST
        : !(this.script === 'latin' && otherHearingNative)))
    const text = shown.map(phrase => this.clean(phrase.text.slice(phrase.used))).join(' ')
      .replace(/^[\s。、.,!?！？]+/, '').replace(/\s+/g, ' ').trim()
    if (!shown.length || !text || !this.native(text)) return null
    return { text, startMs: shown[0].startMs, endMs: shown.at(-1)!.endMs }
  }

  /**
   * `span`で話された、信頼できる完全な文(確信度`TRUST`以上、または確信度がなく文字種で
   * 言語が確かなもの)。`commit`するまで使用済みにしない。
   */
  trusted(span: Span): { text: string; commit(): void } | null {
    const picks: Array<{ phrase: Phrase; to: number }> = []
    let text = ''
    for (const phrase of this.phrases) {
      if (phrase.endMs <= span.startMs || phrase.startMs >= span.endMs) continue
      let to = phrase.used
      for (const sentence of this.sentences(phrase)) {
        if (sentence.from < phrase.used) continue
        const body = this.clean(phrase.text.slice(sentence.from, sentence.to))
        if (sentence.endMs < span.startMs - 200) {
          // 前の時間の文。当て字だけなら読み飛ばし、中身があれば先にそちらが出るのを待つ
          // (使用済みは先頭からの連続なので、飛び越すと未出力の文を失う)。
          if (!body.trim()) { to = sentence.to; continue }
          break
        }
        const trusted = sentence.confidence === null ? this.stripLatin : sentence.confidence >= DUAL_LOCALE.TRUST
        if (sentence.endMs > span.endMs + 200 || !sentence.complete || !trusted) break
        text += body
        to = sentence.to
      }
      if (to > phrase.used) picks.push({ phrase, to })
    }
    const cleaned = text.replace(/\s+/g, ' ').trim()
    if (!picks.length || !cleaned || !this.native(cleaned)) return null
    return { text: cleaned, commit: () => { for (const pick of picks) pick.phrase.used = Math.max(pick.phrase.used, pick.to) } }
  }

  /** 発声位置が`span`内の精度優先の単語を取り出す。 */
  takeWords(span: Span): AppleHelperToken[] {
    const taken = this.words.filter(token => voicedAt(token) >= span.startMs && voicedAt(token) <= span.endMs)
    this.words = this.words.filter(token => !taken.includes(token))
    return taken
  }

  /**
   * 確定した文に当たる速報を使用済みにする。
   * - 時間の重なる句の中で確定文とよく似た部分(文字の7割以上が共通)を探し、そこまでを使う。
   *   速報は語が揺れ(実測「くささい」)、確定文にない言いよどみを含む(実測 "er. y." が先頭に付く)。
   * - 確定文より前に終わった同じ言語の句の残りは、確定文にならなかった言いよどみなので片付ける
   *   (確定文は話された順に出る)。
   */
  consume(final: Final): void {
    const target = normalize(this.clean(final.text))
    if (!target) return
    for (const phrase of this.phrases) {
      if (phrase.used >= phrase.text.length || phrase.startMs >= final.endMs || phrase.endMs <= final.startMs) continue
      const through = this.findSimilar(phrase.text.slice(phrase.used), target)
      if (through !== null) { phrase.used += through; break }
    }
    for (const phrase of this.phrases) if (phrase.endMs <= final.startMs) phrase.used = phrase.text.length
    this.phrases = this.phrases.filter(phrase => phrase.used < phrase.text.length || (!phrase.final && phrase.endMs > final.startMs))
  }

  /** `text`の中で`target`に最もよく似た部分(7割以上が共通)が終わる位置。なければnull。 */
  private findSimilar(text: string, target: string): number | null {
    let best: { score: number; end: number } | null = null
    for (let from = 0; from < text.length; from++) {
      if (!normalize(this.clean(text[from]))) continue
      const length = advanceNormalized(text.slice(from), this.clean.bind(this), target.length)
      const score = similarity(normalize(this.clean(text.slice(from, from + length))), target)
      if (score >= 0.7 && (!best || score > best.score)) best = { score, end: from + length }
    }
    return best?.end ?? null
  }

  /** `throughMs`までに終わった文を使用済みにする(その時間を別の言語が取った)。 */
  consumeThrough(throughMs: number): void {
    for (const phrase of this.phrases) {
      for (const sentence of this.sentences(phrase)) {
        if (sentence.from >= phrase.used && sentence.endMs <= throughMs && (sentence.complete || phrase.final)) {
          phrase.used = sentence.to
        }
      }
    }
    this.words = this.words.filter(token => voicedAt(token) > throughMs)
    this.prune()
  }

  private prune(): void {
    this.phrases = this.phrases.filter(phrase => !phrase.final || phrase.used < phrase.text.length)
  }

  private clean(text: string): string {
    return this.stripLatin ? text.replace(LATIN_RUN, '') : text
  }

  /** 句の文。文末の時刻と確信度は、finalの単語があればそこから、なければ文字数の比から推定する。 */
  private sentences(phrase: Phrase): Sentence[] {
    const chars = [...phrase.text]
    const weights = chars.map(char => ANY_CJK.test(char) ? 1 : LATIN.test(char) ? 0.5 : 0.2)
    const total = weights.reduce((sum, weight) => sum + weight, 0) || 1
    const words = locateTokens(phrase)
    const out: Sentence[] = []
    let from = 0
    let weight = 0
    let offset = 0
    for (let index = 0; index < chars.length; index++) {
      weight += weights[index]
      offset += chars[index].length
      if (!SENTENCE_END.test(chars[index]) && index !== chars.length - 1) continue
      const inside = words.filter(word => word.end > from && word.end <= offset)
      const estimated = phrase.startMs + (phrase.endMs - phrase.startMs) * (weight / total)
      out.push({ from, to: offset, complete: SENTENCE_END.test(chars[index]),
        endMs: inside.at(-1)?.token.endMs ?? Math.min(estimated, phrase.seen.get(offset) ?? Infinity),
        confidence: meanConfidence(inside.map(word => word.token)) })
      from = offset
    }
    return out
  }
}

function locateTokens(phrase: Phrase): Array<{ end: number; token: AppleHelperToken }> {
  let offset = 0
  const out: Array<{ end: number; token: AppleHelperToken }> = []
  for (const token of phrase.tokens ?? []) {
    const at = phrase.text.indexOf(token.text.trim(), offset)
    if (at < 0) continue
    offset = at + token.text.trim().length
    out.push({ end: offset, token })
  }
  return out
}

const normalize = (text: string): string => text.replace(/[\s.,!?、。！？・「」'"’-]/g, '')

/** 2つの本文に共通する文字の割合(順序を問わない)。 */
function similarity(a: string, b: string): number {
  const counts = new Map<string, number>()
  for (const char of a) counts.set(char, (counts.get(char) ?? 0) + 1)
  let common = 0
  for (const char of b) {
    const left = counts.get(char) ?? 0
    if (left > 0) { common++; counts.set(char, left - 1) }
  }
  return common / Math.max(a.length, b.length, 1)
}

/** 正規化後の文字を`count`個進んだ元の文字位置(当て字は数えない。後続の記号・空白を含む)。 */
function advanceNormalized(text: string, clean: (text: string) => string, count: number): number {
  let seen = 0
  let index = 0
  while (index < text.length && seen < count) {
    if (normalize(clean(text[index]))) seen++
    index++
  }
  while (index < text.length && /[\s.,!?、。！？]/.test(text[index])) index++
  return index
}

interface Hole extends Span {
  /** Bの単語を集める始点。Aの単語rangeが抱え込んだ先頭の時間を含む */
  rivalStartMs: number
  /** Aの本文(空白の時間ならなし) */
  tokens: AppleHelperToken[]
  confidence: number
  /** Aの速報の確定から作った穴(Aの本文は精度優先が届くまで使わない。速報は語を落とす) */
  provisional: boolean
  /** 穴ができた時刻。`HOLD_MS`を過ぎたら待たずに決める */
  createdAtMs: number
}

export interface ArbiterOutput {
  finals: Final[]
  drafts: { primary: Draft | null; secondary: Draft | null }
}

/** 主言語Aの確定と並走言語Bの結果から、話された順の確定文と両言語の速報を出す。 */
export class DualLocaleArbiter {
  private readonly a: LanguageStream
  private readonly b: LanguageStream
  /**
   * 誰がその時間を取ったか。`lang`=その時間に話されたと決めた言語(null=何も出さなかった)、
   * `final`=決着済み(falseはAの速報だけが自分の言語で話していると判定した時間)。
   */
  private taken: Array<Span & { lang: string | null; final: boolean }> = []
  private holes: Hole[] = []
  /** 決まった確定文(話された順に出すまで待たせる。受け取った時刻つき) */
  private queue: Array<{ final: Final; atMs: number }> = []
  private nowMs = 0
  /** Aの確定(速報・精度優先)が覆った最後の発声時刻(空白の穴を見つける) */
  private primaryCoveredMs = 0
  /** Aが判定を済ませた時刻(速報・精度優先のどちらか) */
  private primaryJudgedMs = 0

  constructor(readonly primaryLang: string, readonly secondaryLang: string) {
    this.a = new LanguageStream(primaryLang, secondaryLang)
    this.b = new LanguageStream(secondaryLang, primaryLang)
  }

  push(event: AppleHelperEvent, nowMs: number): ArbiterOutput {
    if (event.stream === 'fast') {
      this.a.pushFast(event)
      if (event.type === 'final') this.acceptPrimary(event, nowMs, false)
    }
    else if (event.stream === 'secondary-fast') this.b.pushFast(event)
    else if (event.stream === 'secondary' && event.type === 'final') this.b.pushAccurate(event)
    else if (event.stream === 'accurate' && event.type === 'final') this.acceptPrimary(event, nowMs, true)
    else if (event.type === 'progress') this.b.throughMs = Math.max(this.b.throughMs, event.finalizedThroughMs ?? 0)
    return this.decide(nowMs, false)
  }

  tick(nowMs: number): ArbiterOutput {
    return this.decide(nowMs, false)
  }

  finish(nowMs: number): ArbiterOutput {
    this.addGap(this.primaryCoveredMs, Infinity)
    return this.decide(nowMs, true)
  }

  /** 次にtickを呼ぶ時刻(待たせている確定の期限)。 */
  nextDeadline(): number | null {
    const started = [...this.queue.map(entry => entry.atMs), ...this.holes.map(hole => hole.createdAtMs)]
    return started.length ? Math.min(...started) + DUAL_LOCALE.HOLD_MS : null
  }

  /** Bの確定を要求する時刻。BがAから大きく遅れて穴が埋まらないときだけ。 */
  wants(): number | null {
    return this.holes.length && this.a.throughMs - this.b.throughMs >= DUAL_LOCALE.MAX_SECONDARY_LAG_MS
      ? this.a.throughMs : null
  }

  /**
   * Aの確定を受ける。`accurate`なら確信度の高い区間を確定文にする。速報の確定は判定だけに使う
   * (本文は精度優先を待つ)。どちらでも、確信度の足りない区間と空白は穴になる。
   */
  private acceptPrimary(event: AppleHelperEvent, nowMs: number, accurate: boolean): void {
    this.nowMs = nowMs
    const through = event.finalizedThroughMs ?? event.endMs ?? 0
    if (accurate) this.a.throughMs = Math.max(this.a.throughMs, through)
    this.primaryJudgedMs = Math.max(this.primaryJudgedMs, through)
    const tokens = (event.tokens ?? []).filter(token => token.text.trim())
    if (!tokens.length) return
    this.addGap(this.primaryCoveredMs, voicedStart(tokens[0]))
    // 全区間が強い確定は、Appleの1発話を1区間のまま扱う(言語を切り替えない会話の行の単位を変えない)
    const split = splitRegions(tokens)
    const allStrong = accurate && split.every(region =>
      (meanConfidence(region) ?? 1) >= DUAL_LOCALE.STRONG && this.a.native(joinTokens(region)))
    const regions = allStrong ? [tokens] : split
    for (const region of regions) {
      const span = { startMs: voicedStart(region[0]), endMs: region.at(-1)!.endMs }
      // 既に決着した時間(Bで埋めた穴・確定済みのA)は二度扱わない
      if (this.mostlyClaimed(span)) continue
      const text = joinTokens(region)
      const confidence = meanConfidence(region) ?? 1
      const strong = confidence >= DUAL_LOCALE.STRONG && this.a.native(text)
      // 速報から作った仮の穴は、精度優先の区間が届いたらその判定と本文に置き換える。同じ発話を
      // 2通りに書き起こしたものなので、単語rangeが少しでも重なれば同じ時間とみなす。
      const raw = { startMs: region[0].startMs, endMs: span.endMs }
      const overlapping = this.holes.filter(hole => hole.provisional
        ? overlapMs(raw, { startMs: hole.rivalStartMs, endMs: hole.endMs }) > 0
        : overlapMs(span, hole) * 2 > span.endMs - span.startMs)
      if (overlapping.length && !(accurate && overlapping.every(hole => hole.provisional))) continue
      if (accurate) this.holes = this.holes.filter(hole => !overlapping.includes(hole))
      if (strong) {
        this.taken.push({ ...span, lang: this.primaryLang, final: accurate })
        if (!accurate) continue
        this.queue.push({ final: { text, lang: this.primaryLang, ...span }, atMs: nowMs })
      } else {
        this.holes.push({ ...span, rivalStartMs: Math.min(region[0].startMs, ...overlapping.map(hole => hole.rivalStartMs)),
          tokens: region, confidence, provisional: !accurate, createdAtMs: nowMs })
      }
    }
    this.primaryCoveredMs = Math.max(this.primaryCoveredMs, tokens.at(-1)!.endMs)
  }

  /** Aの確定文の間の空きを、Aの本文を持たない穴にする。 */
  private addGap(fromMs: number, toMs: number): void {
    if (toMs - fromMs < DUAL_LOCALE.GAP_MS) return
    this.holes.push({ startMs: fromMs, endMs: toMs, rivalStartMs: fromMs, tokens: [], confidence: 0,
      provisional: false, createdAtMs: this.nowMs })
  }

  private decide(nowMs: number, finishing: boolean): ArbiterOutput {
    this.nowMs = nowMs
    this.mergeHoles()
    // 穴は古い順に埋める。埋まらない穴があればそこで止め、話された順を保つ。
    while (this.holes.length) {
      // 待ちすぎた穴は、そのとき分かっていることで決める(表示を止めない)
      const overdue = finishing || nowMs >= this.holes[0].createdAtMs + DUAL_LOCALE.HOLD_MS
      const filled = this.fill(this.holes[0], overdue)
      if (filled === undefined) break
      const hole = this.holes.shift()!
      const filledSpan = { startMs: hole.rivalStartMs, endMs: Math.max(hole.endMs, ...filled.map(final => final.endMs)) }
      this.taken.push({ ...filledSpan, lang: filled.at(-1)?.lang ?? null, final: true })
      // 埋めた時間のBの精度優先の単語は使い終わった(速報で埋めたときも二度出さない)
      this.b.takeWords(filledSpan)
      this.queue.push(...filled.map(final => ({ final, atMs: nowMs })))
    }
    // 話された順に出す: 手前が決着するまで待つ(期限を過ぎたものは出す)
    this.queue.sort((x, y) => x.final.startMs - y.final.startMs)
    const decidedThrough = Math.min(this.holes[0]?.rivalStartMs ?? Infinity, this.a.throughMs)
    const finals: Final[] = []
    while (this.queue.length && (finishing || this.queue[0].final.startMs < decidedThrough ||
        this.queue.some(entry => nowMs >= entry.atMs + DUAL_LOCALE.HOLD_MS))) {
      finals.push(this.queue.shift()!.final)
    }
    for (const final of finals) {
      const [mine, other] = final.lang === this.primaryLang ? [this.a, this.b] : [this.b, this.a]
      mine.consume(final)
      // その時間は決着した。ただし手前に埋まっていない穴があれば、その比較材料は残す。
      if (!this.holes.some(hole => hole.rivalStartMs < final.endMs)) other.consumeThrough(final.endMs)
    }
    const drafts = finishing ? { primary: null, secondary: null } : {
      primary: this.a.draft(this.b.hearingNative(), this.spokenIn(this.secondaryLang)),
      secondary: this.b.draft(this.a.hearingNative(), this.spokenIn(this.primaryLang))
    }
    return { finals, drafts }
  }

  /**
   * Aの空白と、それに接するAの弱い区間は、Aが聞き取れなかった1つの時間としてまとめる。
   * Aの区間どうしはまとめない(本物の「ありがとうございます。」と当て字の「オケー。」を
   * 一緒に置き換えてしまう)。
   */
  private mergeHoles(): void {
    this.holes.sort((x, y) => x.rivalStartMs - y.rivalStartMs)
    const merged: Hole[] = []
    for (const hole of this.holes) {
      const last = merged.at(-1)
      if (last && (!last.tokens.length || !hole.tokens.length) && hole.rivalStartMs <= last.endMs + DUAL_LOCALE.GAP_MS) {
        const tokens = [...last.tokens, ...hole.tokens]
        merged[merged.length - 1] = { ...last, endMs: Math.max(last.endMs, hole.endMs), tokens,
          confidence: tokens.length ? meanConfidence(tokens) ?? 1 : 0,
          provisional: last.provisional || hole.provisional }
      } else merged.push(hole)
    }
    this.holes = merged
  }

  /** 穴を埋める確定文(文ごと)。空配列=埋めたが出す文がない、`undefined`=まだ決められない。 */
  private fill(pending: Hole, finishing: boolean): Final[] | undefined {
    let hole = pending
    let aText = joinTokens(hole.tokens)
    // 穴はAが次に話し始めるまで続く(分からなければAの判定が済んだ時刻まで)。Aが黙っている間は
    // Bが埋めてよい時間で、Bの文はAの当て字の区間より長く続くことがある(実測 "Okay, thank you."
    // が「オケー」の区間の後ろへはみ出した)。
    const nextPrimary = Math.min(...[...this.holes.slice(1).map(next => next.rivalStartMs),
      ...this.spokenIn(this.primaryLang).map(speech => speech.startMs)].filter(start => start >= hole.rivalStartMs))
    const span = { startMs: hole.rivalStartMs, endMs: Math.min(Math.max(hole.endMs, nextPrimary), this.primaryJudgedMs) }
    // Bの速報で先に埋めるのは、Aが聞き取れていない時間だけ(CJKのAが本来の文字を書けなかった、
    // またはAの確信度が低い)。本来の文字で書けたCJKのAは、精度優先どうしで比べる。
    const foreign = !hole.tokens.length || !this.a.native(aText) ||
      (this.a.script === 'latin' && hole.confidence < DUAL_LOCALE.STRONG)
    const quick = foreign ? this.b.trusted(span) : null
    if (quick) {
      quick.commit()
      return sentencesOf(quick.text, this.secondaryLang, { startMs: hole.startMs, endMs: span.endMs })
    }
    // 仮の穴はAの精度優先を待つ。精度優先がこの時間を過ぎても区間が来なければ、Aは何も言っていない。
    if (hole.provisional && !finishing && this.a.throughMs < hole.endMs) return undefined
    if (hole.provisional) { hole = { ...hole, tokens: [], confidence: 0, provisional: false }; aText = '' }
    // Bがこの時間にまだ何か言いかけているなら精度優先の確定を待つ。何も言っていなければ今決める。
    if (!finishing && this.b.throughMs < span.endMs && this.b.pendingIn(span)) return undefined
    const rivals = this.b.takeWords(span).filter(token => !this.mostlyClaimed(token))
    const rivalText = joinTokens(rivals)
    const better = rivals.length > 0 && this.b.native(rivalText) &&
      (meanConfidence(rivals) ?? 0) >= Math.max(DUAL_LOCALE.FLOOR, (hole.tokens.length ? hole.confidence : 0) + DUAL_LOCALE.MARGIN)
    if (better) {
      // 最後の文末より後ろの断片は、Bの言語で書かれているときだけ残す(Aの次の発話の出だしを
      // Bが当て字にした "オケ" を落とす)。
      const cut = rivals.reduce((last, token, index) => SENTENCE_END.test(token.text) ? index + 1 : last, 0)
      const keepTail = this.b.native(joinTokens(rivals.slice(cut)))
      return sentencesOf(joinTokens(keepTail ? rivals : rivals.slice(0, cut)), this.secondaryLang,
        { startMs: hole.startMs, endMs: span.endMs })
    }
    // L-A4: カタカナだけのAは当て字とも外来語とも取れる。Bに本来の文字で確かな対抗があればBを、
    // 無ければ確信度の高いAを残す(両方とも出さない=発話の消失を作らない)。確信度の低いAは雑音の当て字として落とす
    if (aText && !hole.provisional && this.a.ambiguous(aText)) {
      if (rivals.length > 0 && this.b.native(rivalText) && (meanConfidence(rivals) ?? 0) >= DUAL_LOCALE.FLOOR) {
        return sentencesOf(rivalText, this.secondaryLang, { startMs: hole.startMs, endMs: span.endMs })
      }
      return hole.confidence >= DUAL_LOCALE.STRONG
        ? [{ text: aText, lang: this.primaryLang, startMs: hole.startMs, endMs: hole.endMs }] : []
    }
    // Aの本文は、Aの言語で書かれているときだけ残す(CJKのAがローマ字だけの区間は当て字)
    return aText && this.a.native(aText) && !hole.provisional
      ? [{ text: aText, lang: this.primaryLang, startMs: hole.startMs, endMs: hole.endMs }] : []
  }

  /** その言語で話されたと決めた(またはAの速報がそう判定した)時間。 */
  private spokenIn(lang: string): Span[] {
    return this.taken.filter(entry => entry.lang === lang)
  }

  /** 決着済みの時間へ発声の半分以上が重なるもの(Aの音声を別言語で拾ったBの単語など)。 */
  private mostlyClaimed(item: AppleHelperToken | Span): boolean {
    const span = 'text' in item ? { startMs: voicedStart(item), endMs: item.endMs } : item
    const covered = this.taken.filter(entry => entry.final).reduce((sum, claim) => sum + overlapMs(span, claim), 0)
    return covered * 2 >= Math.max(1, span.endMs - span.startMs)
  }
}

/** 1行1文にする。時刻は文字数の比で割り振る。 */
function sentencesOf(text: string, lang: string, span: Span): Final[] {
  const parts = text.split(/(?<=[.!?。！？])\s*/).map(part => part.trim()).filter(Boolean)
  const total = parts.reduce((sum, part) => sum + part.length, 0) || 1
  let at = span.startMs
  return parts.map(part => {
    const endMs = at + (span.endMs - span.startMs) * (part.length / total)
    const final = { text: part, lang, startMs: Math.round(at), endMs: Math.round(endMs) }
    at = endMs
    return final
  })
}

/** 1言語の速報の行。確定文は時間の重なる速報の行を同じIDで置き換える。空の確定で取り消す。 */
export class DraftRow {
  private id: string | null = null
  private text = ''
  private span: Span = { startMs: 0, endMs: 0 }
  private sequence = 0

  constructor(private readonly lang: string, private readonly prefix: string) {}

  /** 確定文がこの行を置き換えるなら、その行IDを返して行を空にする。 */
  claim(final: Final): string | null {
    if (this.id === null || final.lang !== this.lang ||
        final.startMs >= this.span.endMs || final.endMs <= this.span.startMs) return null
    const id = this.id
    this.id = null
    this.text = ''
    return id
  }

  /** 行の表示を`draft`へ合わせる(変化がなければ何も出さない)。 */
  show(draft: Draft | null): Array<{ utteranceId: string; text: string; isFinal: boolean; lang: string; startMs: number; endMs: number }> {
    if (!draft) {
      if (this.id === null) return []
      const retract = { utteranceId: this.id, text: '', isFinal: true, lang: this.lang, ...this.span }
      this.id = null
      this.text = ''
      return [retract]
    }
    if (draft.text === this.text && this.id !== null) return []
    this.id ??= `${this.prefix}-${this.sequence++}`
    this.text = draft.text
    this.span = { startMs: Math.max(0, draft.startMs), endMs: Math.max(0, draft.endMs) }
    return [{ utteranceId: this.id, text: draft.text, isFinal: false, lang: this.lang, ...this.span }]
  }
}

/**
 * helperのeventを、Listenへ渡す発話eventへ変える並走レーン。確定文は重なる速報の行を
 * 置き換え、なければ`apple-alt-*`の行になる。自分レーンは並走言語の速報を出さない
 * (音響エコー判定は確定文だけに効くので、相手の声の回り込みを自分の速報として見せない)。
 */
export class DualLocaleLane {
  private readonly arbiter: DualLocaleArbiter
  private readonly primaryRow: DraftRow
  private readonly secondaryRow: DraftRow
  private alternate = 0

  constructor(primaryLang: string, secondaryLang: string, private readonly showSecondary: boolean) {
    this.arbiter = new DualLocaleArbiter(primaryLang, secondaryLang)
    this.primaryRow = new DraftRow(primaryLang, 'apple')
    this.secondaryRow = new DraftRow(secondaryLang, 'apple-2nd')
  }

  push(event: AppleHelperEvent, nowMs: number): SttEvent[] { return this.render(this.arbiter.push(event, nowMs)) }
  tick(nowMs: number): SttEvent[] { return this.render(this.arbiter.tick(nowMs)) }
  finish(nowMs: number): SttEvent[] { return this.render(this.arbiter.finish(nowMs)) }
  nextDeadline(): number | null { return this.arbiter.nextDeadline() }
  wants(): number | null { return this.arbiter.wants() }

  private render(output: ArbiterOutput): SttEvent[] {
    const finals = output.finals.map((final): SttEvent => ({
      utteranceId: this.primaryRow.claim(final) ?? this.secondaryRow.claim(final) ?? `apple-alt-${this.alternate++}`,
      text: final.text, isFinal: true, lang: final.lang,
      startMs: Math.max(0, final.startMs), endMs: Math.max(0, final.endMs)
    }))
    return [
      ...finals,
      ...this.primaryRow.show(output.drafts.primary),
      ...this.secondaryRow.show(this.showSecondary ? output.drafts.secondary : null)
    ]
  }
}
