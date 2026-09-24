/**
 * 音声経路(speak / live / audioRoute / capture / 会議ライフサイクル)の「終端を誰も持たない箱」カタログ。
 *
 * 設計分析 docs/design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md §3/§6(X1〜X3, X6)の機械化。
 * Boost 側は調停器形なので網羅探索(scripts/lib/boostExplorer.ts)で状態を全列挙できるが、音声経路は
 * まだ 5 つの独立した小さな状態機械で、効果の完了が事実として戻らない継ぎ目が残っている。
 * ここでは**継ぎ目を数え、増えたら落とす**。減らすのは移行(§5 の段 1)の仕事。
 *
 *   X1 終端を持たない `void` 効果 / 握り潰す catch
 *   X2 期限の無い helper 待ち(audioStatus / audioDeviceStatus / virtualMicInUse / ninjaMicWriterDiagnostics)
 *   X3 枯渇の分岐に、利用者への通知や事実の公開が伴っているか
 *   X6 同じ port 関数が `await` と `void` の両方で呼ばれている箇所
 *
 * 使い方: npx tsx scripts/audio-effect-catalog.ts [--out=test-results/audio-explorer] [--json]
 * 出力: catalog.md / catalog.json。件数は tests/audioEffectCatalog.test.ts が固定する。
 */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(__dirname, '..')
/** 対象: 音声経路と会議ライフサイクルを持つファイル群(Boost 調停器は対象外=別の検査が持つ) */
const TARGET_DIRS = ['src/main/speak', 'src/main/audio']
const TARGET_FILES = [
  'src/main/speak.ts', 'src/main/audioSetup.ts', 'src/main/audioPlan.ts',
  'src/main/runtime/AudioRuntime.ts', 'src/main/runtime/MeetingRuntimeCoordinator.ts', 'src/main/systemTap.ts'
]
/** 期限が要る helper(外部プロセス・CoreAudio を叩く) */
const HELPER_WAITS = ['audioDeviceStatus', 'audioStatus', 'virtualMicInUse', 'ninjaMicWriterDiagnostics', 'probeAppleSpeechReadiness']
/** audioSetup 実装の helper 群。呼び出し側に期限が無くても、実装側の既定期限で必ず終わる */
const BOUNDED_BY_IMPLEMENTATION = ['audioDeviceStatus', 'audioStatus', 'virtualMicInUse', 'ninjaMicWriterDiagnostics']

/** 実装側(audioSetup.ts)が全ヘルパー実行へ既定の期限を与えているか */
function helperRunIsBounded(): boolean {
  const source = readFileSync(join(ROOT, 'src/main/audioSetup.ts'), 'utf8')
  return /const run = \([\s\S]{0,400}?timeout: HELPER_TIMEOUT_MS/u.test(source) && /killSignal: 'SIGKILL'/u.test(source)
}
/** 枯渇(再試行の打ち切り)を表す分岐の目印 */
const EXHAUSTION = /(restartCount|reapplies|repairCount|attempts|failures|retries)\s*(>=|>|<)/u

interface Site { file: string; line: number; kind: 'X1-void' | 'X1-catch' | 'X2-unbounded' | 'X3-exhaustion' ; code: string; note: string }

function walk(dir: string, out: string[] = []): string[] {
  let entries: string[]
  try { entries = readdirSync(dir) } catch { return out }
  for (const name of entries) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.ts$/u.test(name) && !/\.test\./u.test(name)) out.push(path)
  }
  return out
}

function targets(): string[] {
  const files = new Set<string>()
  for (const dir of TARGET_DIRS) for (const file of walk(join(ROOT, dir))) files.add(file)
  for (const file of TARGET_FILES) files.add(join(ROOT, file))
  return [...files].filter((file) => { try { return statSync(file).isFile() } catch { return false } }).sort()
}

/** その行から上へ辿って直近の関数/メソッド名(報告の読みやすさのため) */
function enclosing(lines: string[], index: number): string {
  for (let i = index - 1; i >= Math.max(0, index - 60); i -= 1) {
    const match = /^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)/u.exec(lines[i]) ??
      /^\s*(?:private|public|protected)?\s*(?:async\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*[^{]+)?\{\s*$/u.exec(lines[i]) ??
      /^\s*(?:export\s+)?const\s+(\w+)\s*=\s*(?:async\s*)?\(/u.exec(lines[i])
    if (match && !/^(if|for|while|switch|catch|return)$/u.test(match[1])) return match[1]
  }
  return '?'
}

function collect(): Site[] {
  const sites: Site[] = []
  // 実装側に既定期限があるなら、その helper の呼び出しは「固まらない」ので数えない(残るのは真に無境界なもの)
  const helpers = helperRunIsBounded() ? HELPER_WAITS.filter((h) => !BOUNDED_BY_IMPLEMENTATION.includes(h)) : HELPER_WAITS
  for (const file of targets()) {
    const text = readFileSync(file, 'utf8')
    const lines = text.split('\n')
    const rel = relative(ROOT, file)
    lines.forEach((line, index) => {
      if (/^\s*(?:\/\/|\*|\/\*)/u.test(line)) return
      const trimmed = line.trim()
      const where = enclosing(lines, index)
      // X1: 効果を撃ちっぱなしにする void、または結果を捨てる catch
      if (/\bvoid\s+[\w.?]+\s*\(/u.test(line) && !/void\s+(?:0|this\.deps\.on)/u.test(line)) {
        sites.push({ file: rel, line: index + 1, kind: 'X1-void', code: trimmed.slice(0, 160), note: where })
      }
      if (/\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\)/u.test(line)) {
        sites.push({ file: rel, line: index + 1, kind: 'X1-catch', code: trimmed.slice(0, 160), note: where })
      }
      // X2: 期限の無い helper 待ち(同じ文が withTimeout/race に包まれていない)
      for (const helper of helpers) {
        if (new RegExp(`await\\s+[\\w.]*${helper}\\s*\\(`, 'u').test(line) && !/withTimeout|Promise\.race|AbortSignal\.timeout/u.test(line)) {
          sites.push({ file: rel, line: index + 1, kind: 'X2-unbounded', code: trimmed.slice(0, 160), note: `${where} / ${helper}` })
        }
      }
      // X3: 枯渇の分岐。近傍に利用者通知や事実公開があるか
      if (EXHAUSTION.test(line) && /\bif\s*\(/u.test(line)) {
        const window = lines.slice(index, Math.min(lines.length, index + 8)).join(' ')
        const announced = /onMessage|onError|announceMessage|sendStatus|setState|onTerminalFact|setBoostDegraded|report/u.test(window)
        sites.push({
          file: rel, line: index + 1, kind: 'X3-exhaustion', code: trimmed.slice(0, 160),
          note: `${where} / ${announced ? '通知あり' : '**通知なし**'}`
        })
      }
    })
  }
  return sites
}

/** X6: 同じ関数呼び出しが await と void の両方で使われている(効果の戻り方が二通り) */
function dualCalls(sites: Site[]): Array<{ name: string; voided: string[] }> {
  const voidedByName = new Map<string, string[]>()
  for (const site of sites.filter((s) => s.kind === 'X1-void')) {
    const match = /\bvoid\s+([\w.?]+)\s*\(/u.exec(site.code)
    if (!match) continue
    const name = match[1].split('.').pop()!.replace(/\?$/u, '')
    voidedByName.set(name, [...(voidedByName.get(name) ?? []), `${site.file}:${site.line}`])
  }
  const result: Array<{ name: string; voided: string[] }> = []
  for (const [name, voided] of voidedByName) {
    const awaited = targets().some((file) => new RegExp(`await\\s+[\\w.?]*\\b${name}\\s*\\(`, 'u').test(readFileSync(file, 'utf8')))
    if (awaited) result.push({ name, voided })
  }
  return result.sort((a, b) => a.name.localeCompare(b.name))
}

function main(): void {
  const args = new Map(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/u, '').split('='); return [k, v ?? 'true'] as const }))
  const outDir = resolve(String(args.get('out') ?? 'test-results/audio-explorer'))
  mkdirSync(outDir, { recursive: true })
  const sites = collect()
  const counts = {
    'X1-void': sites.filter((s) => s.kind === 'X1-void').length,
    'X1-catch': sites.filter((s) => s.kind === 'X1-catch').length,
    'X2-unbounded': sites.filter((s) => s.kind === 'X2-unbounded').length,
    'X3-exhaustion-unannounced': sites.filter((s) => s.kind === 'X3-exhaustion' && s.note.includes('通知なし')).length,
    'X3-exhaustion-total': sites.filter((s) => s.kind === 'X3-exhaustion').length
  }
  const dual = dualCalls(sites)
  const rows = (kind: Site['kind']): string[] => sites.filter((s) => s.kind === kind)
    .map((s) => `| ${s.file}:${s.line} | ${s.note} | \`${s.code.replace(/\|/gu, '\\|')}\` |`)
  const md = [
    `# 音声経路の継ぎ目カタログ(${new Date().toISOString()})`, '',
    '設計: [AUDIO-MEETING-RECONCILER-BOUNDARY](../../docs/design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md) §3/§6。',
    '**継ぎ目を数え、増えたら落とす**ための表。減らすのは移行(同 §5 段 1)の仕事。', '',
    `- X1 撃ちっぱなしの効果: void ${counts['X1-void']} / 握り潰す catch ${counts['X1-catch']}`,
    `- X2 期限の無い helper 待ち: ${counts['X2-unbounded']}(audioSetup の helper 実行は実装側で ${helperRunIsBounded() ? '有界' : '**無境界**'})`,
    `- X3 枯渇の分岐: ${counts['X3-exhaustion-total']}(うち利用者通知なし **${counts['X3-exhaustion-unannounced']}**)`,
    `- X6 戻り方が二通りの port: ${dual.length}(${dual.map((d) => d.name).join(', ') || 'なし'})`, '',
    '## X1 撃ちっぱなしの効果(void)', '', '| 場所 | 関数 | 呼び出し |', '|---|---|---|', ...rows('X1-void'),
    '', '## X1 握り潰す catch', '', '| 場所 | 関数 | 呼び出し |', '|---|---|---|', ...rows('X1-catch'),
    '', '## X2 期限の無い helper 待ち', '', '| 場所 | 関数 / helper | 呼び出し |', '|---|---|---|', ...rows('X2-unbounded'),
    '', '## X3 枯渇の分岐', '', '| 場所 | 関数 / 通知 | 分岐 |', '|---|---|---|', ...rows('X3-exhaustion'),
    '', '## X6 戻り方が二通りの port(同じ関数が await と void の両方で呼ばれる)', '',
    ...(dual.length === 0 ? ['なし'] : dual.map((d) => `- \`${d.name}\` — void: ${d.voided.join(', ')}`))
  ].join('\n')
  // --json は件数検査(tests/audioEffectCatalog.test.ts)用。追跡中の成果物を時刻入りで書き換えない
  if (args.get('json') === 'true') {
    console.log(JSON.stringify({ counts, dual: dual.map((d) => d.name) }))
    return
  }
  writeFileSync(join(outDir, 'catalog.md'), `${md}\n`)
  writeFileSync(join(outDir, 'catalog.json'), JSON.stringify({ counts, dual, sites }, null, 1))
  console.log(md.split('\n').slice(0, 12).join('\n'))
}

main()
export {}
