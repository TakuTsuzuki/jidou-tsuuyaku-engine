// Pure merge of reviewer outputs (docs/DESIGN-PRINCIPLES.md §2). No I/O here so it can be unit-tested.
// Numbers follow rubric.ja.md §判断の原則 (and docs/DESIGN-PRINCIPLES.md §0)
const ASPECTS = { 1: '引き算', 2: '一画面一目的', 3: '主役は1つ', 4: '言葉は1行', 5: '明快さ・奥行き', 6: '部品の言語', 7: '唐突さ', 8: '参考との距離' }

export function normalizeRows(reviewer, rows) {
  if (!Array.isArray(rows)) return []
  return rows.map((r) => ({
    reviewer,
    surface: String(r.surface ?? '').replace(/\.png$/u, '').trim(),
    aspect: Number(r.aspect) >= 1 && Number(r.aspect) <= 8 ? Number(r.aspect) : 0,
    finding: String(r.finding ?? '').trim(),
    fix: String(r.fix ?? '').trim(),
    confidence: Math.max(0, Math.min(1, Number(r.confidence ?? 0.5)))
  })).filter((r) => r.surface && r.finding)
}

function bigrams(text) {
  const t = text.replace(/[\s、。「」（）()・,.]/gu, '')
  const out = new Set()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}
export function similarity(a, b) {
  const x = bigrams(a), y = bigrams(b)
  if (x.size === 0 || y.size === 0) return 0
  let inter = 0
  for (const g of x) if (y.has(g)) inter++
  return inter / (x.size + y.size - inter)
}

/** Cluster findings on the same surface whose wording overlaps; agreement = distinct reviewers in the cluster. */
export function mergeReviews(reviews, { threshold = 0.22 } = {}) {
  const rows = reviews.flatMap((r) => normalizeRows(r.reviewer, r.rows))
  const clusters = []
  for (const row of rows) {
    const hit = clusters.find((c) => c.surface === row.surface && c.rows.some((o) => similarity(o.finding, row.finding) >= threshold))
    if (hit) hit.rows.push(row); else clusters.push({ surface: row.surface, rows: [row] })
  }
  return clusters.map((c) => {
    const reviewers = [...new Set(c.rows.map((r) => r.reviewer))]
    const lead = [...c.rows].sort((a, b) => b.confidence - a.confidence)[0]
    return { surface: c.surface, aspect: lead.aspect, aspectLabel: ASPECTS[lead.aspect] ?? '-', finding: lead.finding, fix: lead.fix, reviewers, agree: reviewers.length, confidence: Math.max(...c.rows.map((r) => r.confidence)) }
  }).sort((a, b) => b.agree - a.agree || b.confidence - a.confidence)
}

export function renderMarkdown(merged, reviews, meta = {}) {
  const head = `# 目の検査 ${meta.date ?? ''}\n\nレビュアー: ${reviews.map((r) => `${r.reviewer}${r.ok ? '' : '(失敗)'}`).join(' / ')}。同じ指摘を出したレビュアー数が多い順。判断は owner。\n\n| 一致 | surface | 観点 | 何がどう変か | 直すなら | 出所 |\n|---|---|---|---|---|---|\n`
  const body = merged.map((m) => `| ${m.agree}/${reviews.filter((r) => r.ok).length} | ${m.surface} | ${m.aspectLabel} | ${m.finding} | ${m.fix} | ${m.reviewers.join(', ')} |`).join('\n')
  const failed = reviews.filter((r) => !r.ok).map((r) => `- ${r.reviewer}: ${r.error}`).join('\n')
  return `${head}${body}\n${failed ? `\n## 実行できなかったレビュアー\n\n${failed}\n` : ''}`
}

export function parseJsonArray(text) {
  const t = String(text ?? '').trim().replace(/^```(?:json)?\s*/u, '').replace(/```\s*$/u, '')
  const start = t.indexOf('['), end = t.lastIndexOf(']')
  if (start < 0 || end < 0) throw new Error('no JSON array in output')
  return JSON.parse(t.slice(start, end + 1))
}
