/**
 * 文書間リンクの健全性検証(2026-08-11 のドキュメント再設計で導入、2026-08-17 に3リポジトリ横断化)。
 *
 * 再設計で AGENTS.md → PRINCIPLES(#core-n)→ ANTIPATTERNS(#ap-nn)→ SPECS という
 * リンクの連鎖が体系の背骨になった。リンクが1本切れると「詳細はリンク先」という前提が崩れ、
 * 索引だけが残って中身へ辿れなくなる。**章の移動・見出しの改名で簡単に切れる**ので機械で守る。
 * 規約の全体像はプロジェクトルートの DOC-STANDARDS.md(索引階層・2ホップ規則・シリーズ索引の例外)。
 *
 * 検証するもの:
 *   1. 相対リンクの参照先ファイルが実在するか(fail)
 *   2. `#anchor` 付きなら、参照先にその見出しが実在するか(fail)
 *   3. 孤児検出: どの文書からもリンクされていない現役文書(warn。archive/・reviews/等は除外)
 *   4. 2ホップ超過: ルートハブ DOCS.md からのBFS深さ>2(warn。同上)
 *
 * 検証しないもの: 外部URL(http/https)。到達性はネットワーク依存なので対象外。
 *
 *   npm run check:docs
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve } from 'node:path'

const engineRoot = resolve(__dirname, '..')
const projectRoot = resolve(engineRoot, '..')

/** 参照はされているが未作成であることが既知のファイル(存在チェックから除外)。 */
const knownMissing = new Set([
  'engine/docs/COMMERCIAL-SPEC.md', // 構想のみ(COMMERCIAL-BRIEF冒頭が「未作成」と明記して参照)
])

/** 孤児・ホップ検査の除外ディレクトリ(シリーズ索引の例外。DOC-STANDARDS §1)。 */
const graphExemptDirs = [
  'engine/docs/archive/',
  'engine/docs/ref/',
  'server/docs/billing/research/reviews/',
  'drivers/mac/',
]

/**
 * frontmatter を持つべき文書(DOC-STANDARDS §3で付与済みのもの)。
 * **全面リライトで先頭のYAMLごと消える**のが実際の失敗様式なので、消えたことを機械で検知する。
 */
const frontmatterRequired = [
  'DOCS.md',
  'DOC-STANDARDS.md',
  'engine/docs/BUSINESS-NUMBERS.md',
  'engine/docs/BILLING.md',
  'server/docs/v1/billing/README.md',
  'server/docs/v1/billing/00-BASIC-DESIGN.md',
  'server/docs/v1/billing/01-DETAILED-DESIGN.md',
  'server/docs/billing/02-IMPLEMENTATION-PLAN.md',
  'server/docs/v1/billing/03-SCALE-ROADMAP.md',
  'server/docs/v1/billing/04-SECURITY-OPS.md',
  'server/docs/v1/billing/OPENAI-DATA-SETUP.md',
  'server/docs/billing/HANDOVER-2026-08-16.md',
  'server/docs/billing/HANDOVER-2026-08-16-v34.md',
  'server/docs/billing/HANDOVER-2026-08-16-P1.md',
  'server/docs/billing/HANDOVER-2026-08-18-v41.md',
]

/** DOC-STANDARDS §3 の enum。 */
const validTypes = new Set([
  'index', 'spec', 'design', 'decision', 'research',
  'legal', 'handover', 'runbook', 'standard', 'business',
])
const validStatuses = new Set(['draft', 'active', 'deprecated', 'superseded'])

/** グラフの根(それ自体は孤児扱いしない入口)。 */
const rootDocs = [
  'CLAUDE.md',
  'DOCS.md',
  'DOC-STANDARDS.md',
  'engine/AGENTS.md',
  'engine/README.md',
  'server/README.md',
  'drivers/README.md',
]

/** GitHub 互換の見出しアンカー(日本語をそのまま残す)。 */
function toAnchor(heading: string): string {
  return heading
    .replace(/[^\w぀-ヿ㐀-鿿\- ]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
}

function anchorsOf(file: string): Set<string> {
  const out = new Set<string>()
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^#{1,6}\s+(.*?)\s*$/.exec(line)
    if (m) out.add(toAnchor(m[1]))
  }
  return out
}

function markdownFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const found: string[] = []
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'vendor' || name.startsWith('.')) continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) found.push(...markdownFiles(full))
    else if (name.endsWith('.md')) found.push(full)
  }
  return found
}

const targets = [
  ...rootDocs.map((p) => join(projectRoot, p)).filter(existsSync),
  ...markdownFiles(join(engineRoot, 'docs')),
  ...markdownFiles(join(projectRoot, 'server', 'docs')),
  ...markdownFiles(join(projectRoot, 'drivers', 'docs')),
  join(engineRoot, 'scripts/e2e/README-vmic-bench.md'),
  join(engineRoot, 'scripts/experiments/ec-ab-measure.md'),
].filter(existsSync)

const anchorCache = new Map<string, Set<string>>()
const broken: string[] = []
/** 有向グラフ: 正規化済み絶対パス → リンク先絶対パスの集合 */
const graph = new Map<string, Set<string>>()

for (const file of targets) {
  const base = dirname(file)
  const body = readFileSync(file, 'utf8')
  const edges = new Set<string>()
  graph.set(normalize(file), edges)
  // 参照先が .md のリンクだけを見る(画像・外部URLは対象外)
  for (const m of body.matchAll(/\[[^\]]*\]\((?!https?:)([^)\s]+\.md(?:#[^)\s]*)?)\)/g)) {
    const link = m[1]
    const [path, frag] = link.split('#')
    const target = normalize(join(base, path))
    if (knownMissing.has(relative(projectRoot, target))) continue
    const exists = existsSync(target)
    const where = `${relative(projectRoot, file)}: ${link}`
    if (!exists) {
      broken.push(`${where}  (参照先のファイルが無い)`)
      continue
    }
    edges.add(target)
    if (!frag) continue
    if (!anchorCache.has(target)) anchorCache.set(target, anchorsOf(target))
    if (!anchorCache.get(target)!.has(frag.toLowerCase())) {
      broken.push(`${where}  (参照先にその見出しが無い)`)
    }
  }
}

// ---- 孤児検出+2ホップ検査(warnのみ。fail条件は従来どおりリンク切れだけ) ----

function isExempt(absPath: string): boolean {
  const rel = relative(projectRoot, absPath)
  return graphExemptDirs.some((d) => rel.startsWith(d))
}

const rootSet = new Set(rootDocs.map((p) => normalize(join(projectRoot, p))))
const linkedFrom = new Set<string>()
for (const edges of graph.values()) for (const t of edges) linkedFrom.add(t)

const orphans = targets
  .map((f) => normalize(f))
  .filter((f) => !rootSet.has(f) && !linkedFrom.has(f) && !isExempt(f))
  .map((f) => relative(projectRoot, f))

// BFS: ハブ(DOCS.md)からの深さ。文書間参照もエッジに含むため実ホップ以下の楽観値になる
const hub = normalize(join(projectRoot, 'DOCS.md'))
const depth = new Map<string, number>([[hub, 0]])
const queue = [hub]
while (queue.length > 0) {
  const cur = queue.shift()!
  const d = depth.get(cur)!
  for (const next of graph.get(cur) ?? []) {
    if (!depth.has(next)) {
      depth.set(next, d + 1)
      queue.push(next)
    }
  }
}
const tooDeep = targets
  .map((f) => normalize(f))
  .filter((f) => !rootSet.has(f) && !isExempt(f) && (depth.get(f) ?? Infinity) > 2)
  .map((f) => `${relative(projectRoot, f)} (深さ${depth.get(normalize(f)) ?? '∞=到達不能'})`)

// ---- frontmatter 検査(DOC-STANDARDS §3。付与済み文書が消失・破損していないか) ----

const fmProblems: string[] = []
for (const rel of frontmatterRequired) {
  const file = join(projectRoot, rel)
  if (!existsSync(file)) {
    fmProblems.push(`${rel}  (ファイルが無い)`)
    continue
  }
  const lines = readFileSync(file, 'utf8').split('\n')
  if (lines[0].trim() !== '---') {
    fmProblems.push(`${rel}  (frontmatterが無い=リライトで消えた可能性)`)
    continue
  }
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---')
  const body = end > 0 ? lines.slice(1, end) : []
  const kv = new Map<string, string>()
  for (const line of body) {
    const m = /^([a-z_]+):\s*(.*)$/.exec(line)
    if (m) kv.set(m[1], m[2].trim())
  }
  for (const key of ['id', 'type', 'status', 'updated']) {
    if (!kv.has(key)) fmProblems.push(`${rel}  (必須キー ${key} が無い)`)
  }
  const type = kv.get('type')
  if (type && !validTypes.has(type)) fmProblems.push(`${rel}  (type: ${type} は語彙外)`)
  const status = kv.get('status')
  if (status && !validStatuses.has(status)) fmProblems.push(`${rel}  (status: ${status} は語彙外)`)
  if (status === 'superseded' && !kv.has('superseded_by')) {
    fmProblems.push(`${rel}  (status=superseded なのに superseded_by が無い)`)
  }
}

if (fmProblems.length > 0) {
  console.warn(`⚠ frontmatter の問題: ${fmProblems.length} 件`)
  for (const p of fmProblems) console.warn(`    ${p}`)
}
if (orphans.length > 0) {
  console.warn(`⚠ 孤児文書(どこからもリンクされていない): ${orphans.length} 件`)
  for (const o of orphans) console.warn(`    ${o}`)
}
if (tooDeep.length > 0) {
  console.warn(`⚠ DOCS.md から2ホップで届かない現役文書: ${tooDeep.length} 件`)
  for (const t of tooDeep) console.warn(`    ${t}`)
}

if (broken.length > 0) {
  console.error(`文書間リンクが ${broken.length} 件切れています:\n`)
  for (const b of broken) console.error(`  ${b}`)
  console.error('\n見出しを変えたら、それを指すリンクも直してください。')
  process.exit(1)
}
console.log(`OK: ${targets.length} ファイルの文書間リンクはすべて解決します(孤児${orphans.length}件・2ホップ超過${tooDeep.length}件は警告のみ)`)
