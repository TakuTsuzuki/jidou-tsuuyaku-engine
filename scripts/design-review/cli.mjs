#!/usr/bin/env node
// npm run review:design -- [--dir test-results/design-lint] [--reviewers a,b,c] [--extra fable.json] [--out file.md]
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { renderMarkdown } from './merge.mjs'
import { REVIEWERS, capturesFromDir, reviewCaptures } from './review.mjs'
import { fixBrief, runFixInWorktree } from './fix.mjs'

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => a.startsWith('--') ? [a.slice(2), all[i + 1] && !all[i + 1].startsWith('--') ? all[i + 1] : 'true'] : []).filter(Boolean))
const dir = resolve(args.dir ?? 'test-results/design-lint')
const date = new Date().toISOString().slice(0, 10)
const out = resolve(args.out ?? `${dir}/review-${date}.md`)
const reviewers = args.reviewers ? args.reviewers.split(',') : Object.keys(REVIEWERS)
const extra = args.extra ? [JSON.parse(readFileSync(resolve(args.extra), 'utf8'))] : []
const captures = capturesFromDir(dir)
const result = await reviewCaptures({ captures, reviewers, extra })
writeFileSync(out.replace(/\.md$/u, '.json'), `${JSON.stringify(result, null, 2)}\n`)
writeFileSync(out, renderMarkdown(result.merged, result.reviews, { date }))
for (const r of result.reviews) console.log(`${r.ok ? 'ok  ' : 'FAIL'} ${r.reviewer} ${r.ok ? `${r.rows.length} rows` : r.error} ${r.ms ? `(${Math.round(r.ms / 1000)}s)` : ''}`)
console.log(`${result.merged.length} merged findings → ${out}`)
if (args.fix) {
  const brief = fixBrief(result.merged, { minAgree: Number(args.minAgree ?? 2) })
  console.log('handing agreed findings to the implementer (Codex) in .worktrees/design-fix …')
  const fixed = runFixInWorktree(brief)
  console.log(`implementer exit ${fixed.status}; branch ${fixed.branch}\n${fixed.lastMessage.slice(0, 2000)}`)
}
