/**
 * Design lint (owner 2026-09-13: 「design principle を言語+機械検査に蒸留する」).
 * Pure: a surface snapshot in, violations out. The principles live in docs/DESIGN-PRINCIPLES.md (DP-1..DP-8);
 * every DP has a rule here and `tests/designLint.test.ts` pins the mapping. What a machine cannot judge
 * (balance, abruptness, taste) goes through the visual review flow in the same document, not through this file.
 */
export interface LintNode {
  /** Visible text content (trimmed). */
  readonly text: string
  readonly fontSizePx: number
  readonly tag: string
  /** Role/class hints collected by the snapshot: 'primary' | 'link' | 'secondary' | 'close' | null for buttons. */
  readonly buttonKind: 'primary' | 'link' | 'secondary' | 'close' | null
  /** Inside a collapsed <details> (legal/detail copy that the buyer opens on purpose). */
  readonly inDetails: boolean
  /** The <summary> label of such a <details>: the door to the legal text, judged by DP-4/7/8 but not DP-6. */
  readonly isSummary?: boolean
}

/** Violations the owner chose to keep. Each row must also appear in docs/DESIGN-PRINCIPLES.md §3 (pinned by the unit test). */
export const DESIGN_LINT_EXCEPTIONS: readonly { readonly principle: `DP-${number}`; readonly surface: string; readonly textIncludes: string; readonly reason: string }[] = [
  { principle: 'DP-5', surface: 'power-up-sheet', textIncludes: '近日追加予定', reason: 'owner文言(2026-09-13)「追加機能、近日追加予定が利用可能になります」' },
  { principle: 'DP-2', surface: 'tip-sheet', textIncludes: '累計5万円以上で', reason: 'owner文言(2026-09-12)特典は省略せず全文を書く' }
]

export interface SurfaceSnapshot {
  /** e.g. 'boost-sheet' | 'tip-sheet' | 'power-up-sheet' | 'tip-nudge' | 'settings-account' */
  readonly surface: string
  readonly nodes: readonly LintNode[]
}

export interface LintViolation {
  readonly principle: `DP-${number}`
  readonly surface: string
  readonly message: string
  readonly text?: string
}

export const DESIGN_PRINCIPLE_IDS = ['DP-1', 'DP-2', 'DP-3', 'DP-4', 'DP-5', 'DP-6', 'DP-7', 'DP-8'] as const

/** Sheets are the purchase moment; settings and the nudge get the copy rules but not the one-button rule. */
export const PURCHASE_SHEETS = new Set(['boost-sheet', 'tip-sheet', 'power-up-sheet', 'plan-sheet'])

const YEN = /[¥￥]\s?\d[\d,]*|\d[\d,]*円/u
const SENTENCE_END = /[。！？!?]/gu
const FORBIDDEN_PLAN_WORDS = /予定|準備中|近日|から開きます|から開く|coming soon/iu
const LEGAL_WORDS = /返金|解約|日割り|失効/u
const PROVIDER_NAMES = /OpenAI|Apple|Stripe|Whisper|GPT|Realtime/u
const FORBIDDEN_WORDS = /寄付|景品|プレゼント|贈与/u
export const MIN_FONT_PX = 13
export const MAX_SENTENCES_PER_BLOCK = 2
export const MAX_CHARS_PER_BLOCK = 72

function sentences(text: string): number {
  const ends = text.match(SENTENCE_END)?.length ?? 0
  return Math.max(ends, text.trim() ? 1 : 0)
}

export function lintSurface(snapshot: SurfaceSnapshot): LintViolation[] {
  const out: LintViolation[] = []
  const { surface } = snapshot
  const visible = snapshot.nodes.filter((n) => n.text.length > 0)
  const body = visible.filter((n) => !n.inDetails)
  const v = (principle: LintViolation['principle'], message: string, text?: string) => out.push({ principle, surface, message, ...(text ? { text } : {}) })

  // DP-1 one screen, one purpose: at most one primary button on a purchase sheet.
  if (PURCHASE_SHEETS.has(surface)) {
    const primaries = body.filter((n) => n.buttonKind === 'primary')
    if (primaries.length > 1) v('DP-1', `主ボタンが${primaries.length}つ`, primaries.map((n) => n.text).join(' / '))
  }
  // DP-2 don't make the buyer read: each text block ≤ 2 sentences and ≤ 72 chars (buttons and single amounts excluded).
  for (const n of body) {
    if (n.buttonKind || (n.tag === 'b' || n.tag === 'strong') && YEN.test(n.text)) continue
    if (sentences(n.text) > MAX_SENTENCES_PER_BLOCK || n.text.length > MAX_CHARS_PER_BLOCK) {
      v('DP-2', `本文が長い(${sentences(n.text)}文・${n.text.length}字)`, n.text)
    }
  }
  // DP-3 one number: at most one large amount per sheet.
  if (PURCHASE_SHEETS.has(surface)) {
    const large = body.filter((n) => n.fontSizePx >= 24 && YEN.test(n.text))
    if (large.length > 1) v('DP-3', `大きな金額表示が${large.length}つ`, large.map((n) => n.text).join(' / '))
  }
  // DP-4 text is at least 13px, badges included.
  for (const n of visible) if (n.fontSizePx > 0 && n.fontSizePx < MIN_FONT_PX) v('DP-4', `${n.fontSizePx}px`, n.text)
  // DP-5 no routes or plans on the screen.
  for (const n of body) if (FORBIDDEN_PLAN_WORDS.test(n.text)) v('DP-5', '導線や予定の語', n.text)
  // DP-6 legal wording only inside <details>.
  for (const n of body) if (!n.isSummary && LEGAL_WORDS.test(n.text)) v('DP-6', '法定文面が本文に露出', n.text)
  // DP-7 no provider names in user-facing copy.
  for (const n of visible) if (PROVIDER_NAMES.test(n.text)) v('DP-7', 'provider名', n.text)
  // DP-8 forbidden words (consideration must not read as a gift).
  for (const n of visible) if (FORBIDDEN_WORDS.test(n.text)) v('DP-8', '禁止語', n.text)
  return out.filter((x) => !DESIGN_LINT_EXCEPTIONS.some((e) => e.principle === x.principle && e.surface === x.surface && (x.text ?? '').includes(e.textIncludes)))
}

export function formatViolations(violations: readonly LintViolation[]): string {
  return violations.map((x) => `${x.principle} [${x.surface}] ${x.message}${x.text ? ` — 「${x.text.slice(0, 60)}」` : ''}`).join('\n')
}
