/**
 * Boost 事実の書き手カタログ(機械部分 B)。
 *
 * 探索器(scripts/lib/boostExplorer.ts)は「起こりうる分岐」を catalog で列挙するが、その catalog が
 * **実装の書き手を全部覆っているか**は別に照合しないと、AP-97 の型(fake が実 port の結果集合を覆わない)が残る。
 * ここでは src/main を走査し、調停器へ事実・command を届ける呼び出し全部を
 *   file:line / 呼び出し / 文字列リテラル(kind・reason・retry) / 非同期文脈(timer・then/catch・イベント購読・callback)
 * で列挙し、探索器の catalog と突き合わせて
 *   - 実装が作るのに探索していない結果(= 探索の穴。exit 1)
 *   - 探索しているが実装に書き手が無い結果(= 過大近似。情報)
 * を出す。AST は使わず(TypeScript 7 は JS API を持たない)行と括弧の走査で近似する。
 *
 * 使い方: npx tsx scripts/boost-port-catalog.ts [--out=test-results/boost-explorer]
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { ENTRY_CATALOG, REASONS } from './lib/boostExplorer'

const ROOT = resolve(__dirname, '..')
const WRITERS = [
  // 調停器へ直接
  'reportSession', 'reportEntry', 'reportSimultaneous', 'kick', 'applyFact', 'setAllowance',
  'boostPressed', 'boostConfirmed', 'localPressed', 'refreshEntry', 'meetingStarted', 'meetingEnded', 'authorityLost', 'accountCleanupCompleted',
  // BoostRuntime の公開関数(runtime / edition から)
  'reportSessionFailure', 'reportEntryFact', 'reportPersonalCloudHealth', 'publishSimultaneousRuntime', 'setBoostAllowance',
  'onRelayAttemptReady', 'onRelayAttemptFailed', 'onRelayLaneStopped', 'onAccountInvalidated', 'onAuthorityLossStarted',
  'onAccountCleanupFailed', 'handleManagedLlmFailure', 'checkBoostEntry', 'refreshBoostEntry', 'setMeetingProcessingMode',
  'meetingStartedForBoost', 'restoreDefaultProcessingMode', 'applyPendingProcessingMode',
  // listen 内部の縮退事実
  'setBoostDegraded', 'processingDegradedSink'
] as const
const ASYNC_MARKERS: Array<[RegExp, string]> = [
  [/setTimeout\s*\(/u, 'timer'], [/setInterval\s*\(/u, 'timer'], [/\.then\s*\(/u, 'then'], [/\.catch\s*\(/u, 'catch'],
  [/\.finally\s*\(/u, 'finally'], [/\.onChange\s*\(/u, 'subscription'], [/\bon[A-Z]\w*\s*[:(]/u, 'event-hook'],
  [/\bipcMain\.handle\s*\(/u, 'ipc'], [/=>\s*\{?\s*$/u, 'callback']
]

interface Site {
  file: string
  line: number
  writer: string
  call: string
  literals: string[]
  enclosing: string
  asyncContext: string[]
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(ts|tsx)$/u.test(name) && !/\.test\./u.test(name) && !/\.d\.ts$/u.test(name)) out.push(path)
  }
  return out
}

/** 呼び出し行から始めて括弧が閉じるまでを 1 つの call として拾う(最大 6 行) */
function callText(lines: string[], index: number): string {
  let text = ''
  let depth = 0
  for (let i = index; i < Math.min(lines.length, index + 6); i += 1) {
    text += `${lines[i].trim()} `
    for (const ch of lines[i]) { if (ch === '(') depth += 1; else if (ch === ')') depth -= 1 }
    if (depth <= 0 && i > index) break
    if (depth <= 0 && /\)\s*;?\s*$/u.test(lines[i])) break
  }
  return text.replace(/\s+/gu, ' ').trim()
}

/** 上へ辿り、直近の関数/メソッド定義名と、その間にある非同期文脈マーカーを集める */
function context(lines: string[], index: number): { enclosing: string; asyncContext: string[] } {
  const markers: string[] = []
  for (let i = index - 1; i >= Math.max(0, index - 80); i -= 1) {
    const line = lines[i]
    const fn = /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)/u.exec(line) ??
      /^\s*(?:private|public|protected)?\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/u.exec(line) ??
      /^\s*(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(/u.exec(line) ??
      /^\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/u.exec(line)
    if (fn && !/^(if|for|while|switch|catch|return)$/u.test(fn[1])) return { enclosing: fn[1], asyncContext: [...new Set(markers)] }
    for (const [re, label] of ASYNC_MARKERS) if (re.test(line)) markers.push(label)
  }
  return { enclosing: '?', asyncContext: [...new Set(markers)] }
}

function collect(): Site[] {
  const sites: Site[] = []
  const declaration = new RegExp(`(?:function\\s+|\\.|\\b(?:private|public|protected)\\s+(?:async\\s+)?|^\\s*(?:async\\s+)?)(${WRITERS.join('|')})\\s*\\(`, 'u')
  for (const file of walk(join(ROOT, 'src/main'))) {
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, index) => {
      if (/^\s*(?:import|export\s*\{|\*|\/\/|\/\*)/u.test(line)) return
      const re = new RegExp(`\\b(${WRITERS.join('|')})\\??\\.?\\(`, 'gu')
      let match: RegExpExecArray | null
      while ((match = re.exec(line)) !== null) {
        const writer = match[1]
        // 定義行(function name( / name(args): T { / private name()を除く
        const before = line.slice(0, match.index)
        if (/(?:function|private|public|protected|readonly)\s+$/u.test(before) || /^\s*(?:async\s+)?$/u.test(before) && /\)\s*(?::\s*[^{]+)?\{\s*$/u.test(line)) continue
        if (/^\s*(?:export\s+)?(?:async\s+)?function\s+/u.test(line)) continue
        const call = callText(lines, index)
        const literals = [...call.matchAll(/'([a-z_]+)'/gu)].map((m) => m[1])
        sites.push({ file: relative(ROOT, file), line: index + 1, writer, call: call.slice(0, 160), literals, ...context(lines, index) })
      }
    })
  }
  return sites
}

function main(): void {
  const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/u, '').split('='); return [k, v ?? 'true'] as const }))
  const outDir = resolve(String(args.get('out') ?? 'test-results/boost-explorer'))
  mkdirSync(outDir, { recursive: true })
  const sites = collect().filter((s) => !s.file.startsWith('src/main/boost/reconciler.ts'))

  // 実装が作る session 失敗の (reason, retry) と entry の kind/action/reason
  const producedReasons = new Set<string>()
  const producedEntry = new Set<string>()
  for (const s of sites) {
    if (/reportSession|reportSessionFailure|setBoostDegraded|processingDegradedSink|handleManagedLlmFailure|onRelayLaneStopped/u.test(s.writer)) {
      for (const lit of s.literals) if ((REASONS as readonly string[]).includes(lit)) producedReasons.add(lit)
    }
    if (/reportEntry|reportEntryFact|reportPersonalCloudHealth/u.test(s.writer)) {
      for (const lit of s.literals) producedEntry.add(lit)
    }
  }
  const exploredReasons = new Set<string>(REASONS)
  const exploredEntry = new Set<string>()
  for (const entry of Object.values(ENTRY_CATALOG)) {
    exploredEntry.add(entry.kind)
    if ('action' in entry && entry.action) exploredEntry.add(entry.action)
    if ('reason' in entry && entry.reason) exploredEntry.add(entry.reason)
  }
  const reasonGaps = [...producedReasons].filter((r) => !exploredReasons.has(r))
  const entryGaps = [...producedEntry].filter((e) => !exploredEntry.has(e) && !['automatic', 'none', 'bounded', 'manual', 'user'].includes(e))
  const overApprox = [...exploredReasons].filter((r) => !producedReasons.has(r))

  // 「ある時点の snapshot を終端判定に使う」型の候補: 終端(retry 'none')を返す/報告する書き手で、同じ関数内に
  // 非同期文脈が無い(=一回きりの同期判定)もの。AP-97 の型。判定は AI 読解へ(questions に載せる)
  const terminalSnapshots = sites.filter((s) => s.literals.includes('none') && /reportSession|reportSessionFailure/u.test(s.writer))

  const rows = sites
    .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
    .map((s) => `| ${s.file}:${s.line} | \`${s.writer}\` | ${s.enclosing} | ${s.asyncContext.join('/') || 'sync'} | ${s.literals.join(', ')} | \`${s.call.replace(/\|/gu, '\\|')}\` |`)
  const md = [
    `# Boost 事実の書き手カタログ(${new Date().toISOString()})`, '',
    `- 走査: src/main の ${sites.length} 呼び出し(調停器本体を除く)`,
    `- 実装が作る session 失敗理由: ${[...producedReasons].sort().join(', ') || '(なし)'}`,
    `- 実装が作る entry の kind/action/reason: ${[...producedEntry].sort().join(', ') || '(なし)'}`,
    `- **探索の穴(実装が作るのに探索していない)**: reason ${reasonGaps.length ? reasonGaps.join(', ') : 'なし'} / entry ${entryGaps.length ? entryGaps.join(', ') : 'なし'}`,
    `- 過大近似(探索しているが実装に直接の書き手が無い reason。relay 契約経由で来る可能性は別途確認): ${overApprox.join(', ') || 'なし'}`, '',
    '## 終端(retry none)を報告する書き手 — 「ある時点の snapshot で終端を決めていないか」を AI 読解で確認する(AP-97 の型)', '',
    '| 場所 | 書き手 | 関数 | 非同期文脈 | リテラル | 呼び出し |', '|---|---|---|---|---|---|',
    ...terminalSnapshots.map((s) => `| ${s.file}:${s.line} | \`${s.writer}\` | ${s.enclosing} | ${s.asyncContext.join('/') || 'sync'} | ${s.literals.join(', ')} | \`${s.call.replace(/\|/gu, '\\|')}\` |`),
    '', '## 全書き手', '',
    '| 場所 | 書き手 | 関数 | 非同期文脈 | リテラル | 呼び出し |', '|---|---|---|---|---|---|',
    ...rows
  ].join('\n')
  writeFileSync(join(outDir, 'catalog.md'), `${md}\n`)
  writeFileSync(join(outDir, 'catalog.json'), JSON.stringify({ sites, producedReasons: [...producedReasons], producedEntry: [...producedEntry], reasonGaps, entryGaps, overApprox }, null, 1))
  console.log(md.split('\n').slice(0, 8).join('\n'))
  console.log(`\nsites=${sites.length} terminal(none)=${terminalSnapshots.length} → ${join(outDir, 'catalog.md')}`)
  process.exitCode = reasonGaps.length + entryGaps.length > 0 ? 1 : 0
}

main()
