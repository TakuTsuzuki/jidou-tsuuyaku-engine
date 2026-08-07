/**
 * S16-1: whisper partial列から単調なコミット済みソースを作るコミットポリシー(INV-1)。
 *
 * whisperのpartialは末尾が揺れ、稀に語頭を書き換える。この層は
 * 「一度コミットしたソースは絶対に縮まない・変わらない」(INV-1)を機械的に保証する:
 * - local agreement: 連続agreementN個のpartialの最長共通プレフィックスのみ候補にする
 * - guardTailChars: 候補の末尾N文字は常に保留(揺れの吸収)
 * - 語境界スナップ: Intl.Segmenter(語granularity)の境界へ切り下げる。
 *   R23: 言語をハードコードしない(localeはundefined=実行環境の既定に委ねる)
 * - maxHoldMs: 候補が進まないまま発話が続いたらguardTail無視で語境界まで強制コミット
 * - final: reconcileAppend(committed絶対視+差分append)で残り全量を確定
 *
 * 純ロジック(副作用なし)。時刻は呼び出し側がatMsで渡す。
 */

export interface CommitPolicyConfig {
  /** 連続N個のpartialの共通プレフィックスをコミット候補にする */
  agreementN: number
  /** 末尾N文字は常に保留(whisperは末尾が揺れる) */
  guardTailChars: number
  /** 候補が進まないまま発話が続いたら境界まで強制コミットする滞留上限ms */
  maxHoldMs: number
}

export interface CommitState {
  /** コミット済みソース(正規化済み)。絶対に縮まない(INV-1) */
  committed: string
  /** 直近のpartial(正規化済み)。長さはagreementNまでしか保持しない */
  history: string[]
  /** committedより先の未コミット材料が現れた時刻(強制コミット判定用)。null=滞留なし */
  pendingSinceMs: number | null
}

export function initialCommitState(): CommitState {
  return { committed: '', history: [], pendingSinceMs: null }
}

/** NFKC+空白正規化。partial間の表記揺れ(全角空白・連続空白)を吸収する */
export function normalizeSource(text: string): string {
  return text.normalize('NFKC').replace(/\s+/g, ' ').trimStart()
}

/** 先頭からの最長共通プレフィックス長 */
function commonPrefixLen(a: string, b: string): number {
  const n = Math.min(a.length, b.length)
  let i = 0
  while (i < n && a[i] === b[i]) i++
  return i
}

/** Intl.Segmenterはコンストラクションが重いのでモジュールで1つだけ持つ(純関数性は保たれる) */
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: 'word' })

/**
 * text内でlimit以下の最大の語境界(語の終端インデックス)を返す。
 * limit<=0や語が1つも収まらない場合は0。
 */
export function snapToWordBoundary(text: string, limit: number): number {
  if (limit <= 0) return 0
  if (limit >= text.length) return text.length
  let boundary = 0
  for (const seg of wordSegmenter.segment(text)) {
    const end = seg.index + seg.segment.length
    if (end <= limit) boundary = end
    else break
  }
  return boundary
}

/**
 * finalがcommittedのプレフィックスでない(whisperが語頭を書き換えた)場合でも、
 * committedを絶対視し、最長共通プレフィックス以降+末尾重複除去で増分だけを返す。
 * 引数は正規化済み前提。
 */
export function reconcileAppend(committed: string, full: string): string {
  if (committed === '') return full
  if (full.startsWith(committed)) return full.slice(committed.length)
  // 語頭書き換え: committedと乖離した位置以降を増分候補にする
  const p = commonPrefixLen(committed, full)
  const rest = full.slice(p)
  // 末尾重複除去: committedの末尾とrestの先頭の最長suffix-prefix重複を捨てる
  const maxK = Math.min(committed.length, rest.length)
  for (let k = maxK; k > 0; k--) {
    if (committed.endsWith(rest.slice(0, k))) return rest.slice(k)
  }
  return rest
}

/**
 * partial/finalを1つ入れ、新たにコミットすべき増分deltaを返す。
 * 返るstateのcommittedは常に「旧committed + commitDelta」(単調伸長。INV-1)。
 */
export function advanceCommit(
  state: CommitState,
  input: { text: string; isFinal: boolean; atMs: number },
  cfg: CommitPolicyConfig
): { state: CommitState; commitDelta: string } {
  const text = normalizeSource(input.text)

  if (input.isFinal) {
    const delta = reconcileAppend(state.committed, text)
    return {
      state: { committed: state.committed + delta, history: [], pendingSinceMs: null },
      commitDelta: delta
    }
  }

  const history = [...state.history, text].slice(-Math.max(1, cfg.agreementN))
  let committed = state.committed
  let delta = ''

  // agreement成立時のコミット候補: LCP - guardTail を最新partialの語境界へ切り下げ
  let agreedLen = 0
  if (history.length >= cfg.agreementN) {
    agreedLen = history.reduce((len, h) => Math.min(len, commonPrefixLen(history[0], h)), history[0].length)
    const candidate = text.slice(0, snapToWordBoundary(text, agreedLen - cfg.guardTailChars))
    if (candidate.length > committed.length && candidate.startsWith(committed)) {
      delta = candidate.slice(committed.length)
      committed = candidate
    }
    // candidateがcommittedで始まらない(語頭書き換え)場合は無視する(INV-1優先)
  }

  let pendingSinceMs: number | null = null
  if (delta === '') {
    // 進捗なし。committedより先の材料があるなら滞留時間を計り、maxHold超えで強制コミット
    const hasPending = text.length > committed.length && text.startsWith(committed)
    if (hasPending) {
      pendingSinceMs = state.pendingSinceMs ?? input.atMs
      if (input.atMs - pendingSinceMs >= cfg.maxHoldMs && history.length >= cfg.agreementN) {
        // guardTail無視でLCP全体を語境界まで強制コミット
        const forced = text.slice(0, snapToWordBoundary(text, agreedLen))
        if (forced.length > committed.length && forced.startsWith(committed)) {
          delta = forced.slice(committed.length)
          committed = forced
          pendingSinceMs = null
        }
      }
    }
  }

  return { state: { committed, history, pendingSinceMs }, commitDelta: delta }
}
