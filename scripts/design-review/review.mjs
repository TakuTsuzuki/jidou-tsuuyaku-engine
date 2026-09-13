// Eye review as a function (docs/DESIGN-PRINCIPLES.md §2): captures in → per-reviewer rows + merged list out.
// Reviewers run in parallel; each is an adapter over one backend. Add a backend = add one adapter.
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { mergeReviews, parseJsonArray } from './merge.mjs'

const CLIPROXY = process.env.CLIPROXY_URL ?? 'http://localhost:8317/v1'
const CLIPROXY_KEY = process.env.CLIPROXY_KEY ?? 'LjIYwc71p1w2zi04qFrQqoBgjRkm3RQO8X-6JpeIdKA'

export const RUBRIC = readFileSync(new URL('./rubric.ja.md', import.meta.url), 'utf8')

/** Reviewer registry. `tier` 1 = Fable/Astra class, 2 = strong but a class below (kept for breadth). */
export const REVIEWERS = {
  'gpt-6-astra': { tier: 1, run: (c, r) => cliproxy('gpt-6-astra', c, r) },
  'gpt-5.5': { tier: 2, run: (c, r) => cliproxy('gpt-5.5', c, r) },
  'gpt-5.6-sol': { tier: 2, run: (c, r) => cliproxy('gpt-5.6-sol', c, r) },
  'gpt-5.6-terra': { tier: 2, run: (c, r) => cliproxy('gpt-5.6-terra', c, r) },
  'gpt-5.6-luna': { tier: 2, run: (c, r) => cliproxy('gpt-5.6-luna', c, r) },
  'claude-fable-5-1': { tier: 1, run: (c, r) => claudeCli('claude-fable-5-1', c, r) }
}

function dataUrl(path) { return `data:image/png;base64,${readFileSync(path).toString('base64')}` }

async function cliproxy(model, captures, rubric) {
  const content = [{ type: 'input_text', text: rubric }]
  for (const c of captures) {
    content.push({ type: 'input_text', text: `--- ${c.name} ---` })
    content.push({ type: 'input_image', image_url: dataUrl(c.path) })
  }
  const res = await fetch(`${CLIPROXY}/responses`, {
    method: 'POST', headers: { Authorization: `Bearer ${CLIPROXY_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: [{ role: 'user', content }], stream: true })
  })
  if (!res.ok) throw new Error(`${model}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`)
  let text = ''
  for await (const chunk of res.body) {
    for (const line of Buffer.from(chunk).toString('utf8').split('\n')) {
      if (!line.startsWith('data:')) continue
      try { const ev = JSON.parse(line.slice(5).trim()); if (ev.type === 'response.output_text.delta') text += ev.delta ?? '' } catch { /* keep-alive */ }
    }
  }
  return parseJsonArray(text)
}

/** Claude Code CLI in print mode reads the images itself. Needs a logged-in `claude` (else the reviewer is reported as failed). */
function claudeCli(model, captures, rubric) {
  return new Promise((resolvePromise, reject) => {
    const files = captures.map((c) => `${c.name}: ${resolve(c.path)}`).join('\n')
    const prompt = `${rubric}\n\n次の画像ファイルを Read で見てから答えてください:\n${files}\nJSON 以外は書かないでください。`
    const child = spawn('claude', ['-p', '--model', model, '--output-format', 'json', '--allowedTools', 'Read', '--max-turns', String(captures.length + 3), prompt], { stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.on('close', (code) => {
      if (code !== 0) return reject(new Error(`claude exit ${code}: ${(err || out).trim().slice(0, 200)}`))
      try { const j = JSON.parse(out); resolvePromise(parseJsonArray(typeof j.result === 'string' ? j.result : JSON.stringify(j.result))) } catch (e) { reject(new Error(`claude output: ${String(e).slice(0, 200)}`)) }
    })
  })
}

/**
 * reviewCaptures({ captures: [{name, path}], reviewers: ['gpt-6-astra', ...], rubric?, extra?: [{reviewer, rows}] })
 * → { reviews: [{reviewer, tier, ok, rows, error, ms}], merged: [...] }
 */
export async function reviewCaptures({ captures, reviewers = Object.keys(REVIEWERS), rubric = RUBRIC, extra = [] }) {
  const runs = reviewers.map(async (id) => {
    const def = REVIEWERS[id]
    if (!def) return { reviewer: id, tier: 0, ok: false, rows: [], error: 'unknown reviewer' }
    const t0 = Date.now()
    try { return { reviewer: id, tier: def.tier, ok: true, rows: await def.run(captures, rubric), ms: Date.now() - t0 } }
    catch (e) { return { reviewer: id, tier: def.tier, ok: false, rows: [], error: String(e.message ?? e).slice(0, 300), ms: Date.now() - t0 } }
  })
  const reviews = [...(await Promise.all(runs)), ...extra.map((x) => ({ reviewer: x.reviewer, tier: x.tier ?? 1, ok: true, rows: x.rows }))]
  return { reviews, merged: mergeReviews(reviews.filter((r) => r.ok)) }
}

export function capturesFromDir(dir) {
  return readdirSync(dir).filter((f) => f.endsWith('.png') && !f.startsWith('montage')).sort().map((f) => ({ name: basename(f, '.png'), path: resolve(dir, f) }))
}
import { readdirSync } from 'node:fs'
