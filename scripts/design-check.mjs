#!/usr/bin/env node
// engine 用 design-check(kakigori-server の scripts/design-check.mjs から移植。SQL/registry 部分は engine に無いので、
// TypeScript の実体名と要件↔検査 ID の対応に置き換えた)。
//
//   node scripts/design-check.mjs <design.md>     error があれば exit 1
//
// 機械で検査するもの:
//   state     stateDiagram-v2: [*] から到達不能な状態 / 出口の無い状態(terminal らしくない名前)
//   sequence  sequenceDiagram: participant 宣言に無い名前が矢印に現れる
//   er        erDiagram: 実体名が src/ の `export (type|interface|class) <Name>` として実在する(「新」印で免除)
//   reqs      §要件表の各行の「検査」列に書かれたテストファイル名が tests/ に実在し、その中に R-ID が書かれている(draft では warn)
//   forbid    `reconciler` 実装ファイルが `relay` / `commercialEdition` を直接参照しない(R14: edition 差は port だけ)
//   external  アプリの外を開く操作は src/main/externalOpen.ts だけが実行する(E2E で副作用を出さない)
//   wiring    表示が出す BoostAction の全値を renderer(App.tsx)が command へ写し、HeaderBar が action を渡している(AP-97 ④)
// 人が判断するもの: 所有域、同 tx で確定する集合、保存則、期限、文言。
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const file = process.argv[2]
if (!file) { console.log('usage: node scripts/design-check.mjs <design.md>'); process.exit(2) }
const draft = readFileSync(file, 'utf8')
const errors = [], warns = []
const err = (m) => errors.push(m), warn = (m) => warns.push(m)
const isDraft = /^status:\s*draft/m.test(draft)

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === 'node_modules' || name.startsWith('.')) continue
    const st = statSync(p)
    if (st.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(p)
  }
  return out
}
const srcFiles = walk(join(root, 'src'))
const srcText = srcFiles.map((p) => readFileSync(p, 'utf8')).join('\n')
const exported = new Set([...srcText.matchAll(/export\s+(?:type|interface|class|const|function)\s+([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))

// ---- state diagrams
for (const block of draft.matchAll(/```mermaid\n\s*stateDiagram-v2([\s\S]*?)```/g)) {
  const edges = [...block[1].matchAll(/^\s*([^\s-]+)\s*-->\s*([^\s:]+)/gm)].map((m) => [m[1], m[2]])
  const states = new Set(edges.flat().filter((s) => s !== '[*]'))
  const reach = new Set(); const stack = edges.filter((e) => e[0] === '[*]').map((e) => e[1])
  while (stack.length) { const s = stack.pop(); if (reach.has(s)) continue; reach.add(s); for (const [a, b] of edges) if (a === s) stack.push(b) }
  for (const s of states) if (!reach.has(s)) err(`state: ${s} は [*] から到達不能`)
  for (const s of states) if (!edges.some((e) => e[0] === s && e[1] !== s) && !/\[\*\]|done|終了/.test(s)) err(`state: ${s} に出口がない`)
  // 全状態が local へ戻れる(Boost 軸の要件: どの状態からも端末内へ収束できる)
  if (states.has('local')) {
    const back = new Set(['local']); let grew = true
    while (grew) { grew = false; for (const [a, b] of edges) if (back.has(b) && !back.has(a) && a !== '[*]') { back.add(a); grew = true } }
    for (const s of states) if (!back.has(s)) err(`state: ${s} から local へ戻る経路がない(R8/R5)`)
  }
}

// ---- sequence diagrams
for (const block of draft.matchAll(/```mermaid\n\s*sequenceDiagram([\s\S]*?)```/g)) {
  const declared = new Set([...block[1].matchAll(/participant\s+(\S+)/g)].map((m) => m[1]))
  for (const m of block[1].matchAll(/^\s*(\S+?)\s*(?:-->>|->>|-->|->|-x|--x)\s*(\S+?)\s*:/gm)) {
    for (const who of [m[1], m[2]]) if (!declared.has(who)) err(`sequence: participant 未宣言 "${who}"`)
  }
}

// ---- ER entities exist as exported TS names (or marked 新)
for (const block of draft.matchAll(/```mermaid\n\s*erDiagram([\s\S]*?)```/g)) {
  for (const line of block[1].split('\n')) {
    const m = line.match(/^\s*"?([A-Za-z][A-Za-z0-9_]*)"?\s+[|}o][|o{.-]+[|o{]\s+"?([A-Za-z][A-Za-z0-9_]*)"?\s*:/)
    if (!m) continue
    for (const name of [m[1], m[2]]) {
      if (!exported.has(name)) (isDraft && /新/.test(line) ? warn : (isDraft ? warn : err))(`er: ${name} は src/ に export された型/クラスとして見つからない`)
    }
  }
}

// ---- requirements table: each R-row's 検査 column names a test file that mentions the ID
// 要件 ID は Boost 軸の R<n> と、音声経路/会議軸の RA-<n> / RM-<n>(番号衝突を避けるため別系統)。
const reqRows = [...draft.matchAll(/^\|\s*(R[AM]?-?\d+)\s*\|[^|]*\|[^|]*\|\s*([^|]+)\|\s*$/gm)]
const testFiles = existsSync(join(root, 'tests')) ? walk(join(root, 'tests')) : []
const testText = new Map(testFiles.map((p) => [p, readFileSync(p, 'utf8')]))
for (const [, id, checkCol] of reqRows) {
  const names = [...checkCol.matchAll(/`([^`]+\.test\.tsx?|[^`]*\*)`/g)].map((m) => m[1])
  const generic = /property|scenario|derive test|design-check|differential/i.test(checkCol)
  if (names.length === 0 && !generic) { warn(`reqs: ${id} の検査列にテストファイル名が無い`); continue }
  const idPattern = new RegExp(`(?<![A-Za-z0-9])${id}(?![0-9])`)
  const hit = [...testText.entries()].some(([, text]) => idPattern.test(text))
  if (!hit) (isDraft ? warn : err)(`reqs: ${id} を参照するテストが tests/ に無い`)
}

// ---- edition isolation of the reconciler (R14)
for (const p of srcFiles.filter((f) => /src\/main\/boost\//.test(f))) {
  const text = readFileSync(p, 'utf8')
  // コメント中の語ではなく、import と識別子の使用だけを見る
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  if (/from ['"][^'"]*(commercial|@edition\/main)|\bcommercialEdition\b|\brelay\s*[.?(]/.test(code)) err(`forbid: ${p.replace(root + '/', '')} が edition 固有の参照を持つ(R14)`)
}

// ---- renderer action wiring (AP-97 ④): 表示が出す BoostAction の全値を renderer が command へ写している
{
  const shared = readFileSync(join(root, 'src/shared/processingState.ts'), 'utf8')
  const union = /export type BoostAction =([\s\S]*?)\n\n/.exec(shared)
  const actions = union ? [...union[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) : []
  if (actions.length === 0) err('wiring: src/shared/processingState.ts に BoostAction union が見つからない')
  const app = readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8')
  const bodyOf = (name) => {
    const start = app.indexOf(`const ${name} = useCallback(`)
    if (start < 0) return null
    const end = app.indexOf('\n  }, [', start)
    return end < 0 ? null : app.slice(start, end)
  }
  const handlers = ['presentBlockedBoostEntry', 'handleBoostReasonAction']
  const handled = new Set()
  for (const name of handlers) {
    const body = bodyOf(name)
    if (!body) { err(`wiring: App.tsx に ${name} が無い(BoostAction の振り分け先)`); continue }
    for (const m of body.matchAll(/case '([a-z_]+)'/g)) handled.add(m[1])
  }
  // default で togglePerformance(選択中=端末内へ / 未選択=入場再確認)に落ちてよい値
  const byDefault = new Set(['enter', 'none', 'leave'])
  for (const action of actions) {
    if (!handled.has(action) && !byDefault.has(action)) err(`wiring: BoostAction '${action}' を renderer のどの case も扱っていない(AP-97 ④: ボタンが別の意味の操作へ落ちる)`)
  }
  const header = readFileSync(join(root, 'src/renderer/src/components/HeaderBar.tsx'), 'utf8')
  // HeaderBar は processing.boostReason をローカルの boostReason へ受けてから渡す形もとる
  if (!/onBoostReasonAction\s*\?\s*onBoostReasonAction\((?:processing\.)?boostReason!?\.action\)/.test(header)) {
    err('wiring: HeaderBar の理由ボタンが boostReason.action を onBoostReasonAction へ渡していない(AP-97 ④)')
  }
  if (!/onBoostReasonAction=\{/.test(app)) err('wiring: App.tsx が HeaderBar に onBoostReasonAction を渡していない')
}

// ---- external opens must go through the single guarded executor (E2E で利用者の環境を触らない)
{
  const offenders = srcFiles
    .filter((f) => !/src\/main\/externalOpen\.ts$/.test(f))
    .filter((f) => {
      const code = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
      return /\bshell\.(openExternal|openPath)\s*\(/.test(code)
    })
    .map((f) => f.replace(root + '/', ''))
  for (const file of offenders) err(`external-open: ${file} が shell.openExternal/openPath を直接呼んでいる(src/main/externalOpen.ts を通す)`)
}

for (const w of warns) console.log('WARN ', w)
for (const e of errors) console.log('ERROR', e)
console.log(`design-check: ${reqRows.length} requirements, ${errors.length} errors, ${warns.length} warnings`)
process.exit(errors.length ? 1 : 0)
