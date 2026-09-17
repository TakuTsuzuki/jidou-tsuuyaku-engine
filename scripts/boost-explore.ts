/**
 * Boost 状態機械の網羅探索器(CLI)。本体は scripts/lib/boostExplorer.ts。
 * 使い方: npx tsx scripts/boost-explore.ts [--depth=6] [--max-states=20000] [--out=test-results/boost-explorer]
 * 出力: states.json(グラフ) / report.md(違反・統計・分岐在庫) / questions.md(AI 読解へ渡す分岐と問い)
 * exit 1 = 不変条件違反あり。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { explore } from './lib/boostExplorer'

async function main(): Promise<void> {
  const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/u, '').split('='); return [k, v ?? 'true'] as const }))
  const maxDepth = Number(args.get('depth') ?? 6)
  const maxStates = Number(args.get('max-states') ?? 20_000)
  const outDir = resolve(String(args.get('out') ?? 'test-results/boost-explorer'))
  mkdirSync(outDir, { recursive: true })
  const result = await explore({ maxDepth, maxStates, log: (line) => console.error(line) })
  writeFileSync(join(outDir, 'states.json'), JSON.stringify({ generatedAt: new Date().toISOString(), maxDepth, states: [...result.states.values()] }, null, 1))
  writeFileSync(join(outDir, 'report.md'), `${result.reportMarkdown}\n`)
  writeFileSync(join(outDir, 'questions.md'), `${result.questionsMarkdown}\n`)
  console.log(result.reportMarkdown)
  console.log(`\nquestions: ${result.questions.size} → ${join(outDir, 'questions.md')}`)
  process.exitCode = result.findings.length > 0 ? 1 : 0
}

main().catch((error) => { console.error(error); process.exit(2) })
