// Hand the merged findings to the implementer (Codex) as a brief, in its own worktree, and let it fix them.
// docs/DESIGN-PRINCIPLES.md §2: review → fix → lint → review, until agreement rows are gone or the owner keeps them.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

export function fixBrief(merged, { minAgree = 2, principlesPath = 'docs/DESIGN-PRINCIPLES.md' } = {}) {
  const rows = merged.filter((m) => m.agree >= minAgree)
  const list = rows.map((m, i) => `${i + 1}. [${m.surface} / ${m.aspectLabel} / 一致${m.agree}] ${m.finding} → ${m.fix}`).join('\n')
  return `あなたは engine の実装者(Codex)。PM=Claude。目の検査(${principlesPath} §2)で複数のレビュアーが一致した違和感を直す。

## 直すもの(一致数 ${minAgree} 以上)
${list || '(なし)'}

## 守ること
- ${principlesPath} §1 の DP-1..8 と §3 の例外表を先に読む。§3 にある owner 文言(投げ銭の5万円特典の全文、パワーアップの「近日追加予定」)は変えない。文言を変えたいときは提案として最終メッセージに書く。
- 引き算で直す。要素・枠・見出し・文を減らす方向を優先し、足すのは最後の手段。
- 対象は renderer の該当 surface(src/renderer/src/billing/SmallSheets.tsx、AccountBillingSurface.tsx、components/TipNudge.tsx、commercial/account.tsx、style.css)。main プロセスと契約には触れない。
- 変更後: npm run typecheck / npx vitest run tests/billingSurface.test.tsx tests/designLint.test.ts tests/uiCopyCoverage.test.ts / npm run lint:design を通す。新しい t() 文言は10言語カタログ(src/shared/locales/*.json)へ。
- git add は自分の変更ファイルだけ(git add -A 禁止)。commit する。push しない。
- 最終メッセージ: 直した項目番号ごとに「何を引いたか」、直さなかった項目とその理由、テスト結果、を30行以内。`
}

export function runFixInWorktree(brief, { worktree = '.worktrees/design-fix', branch = `codex/design-fix-${Date.now().toString(36)}`, model = 'gpt-6-astra', log = 'test-results/design-lint/fix-run.log' } = {}) {
  if (!existsSync(worktree)) {
    const add = spawnSync('git', ['worktree', 'add', worktree, '-b', branch, 'master'], { stdio: 'inherit' })
    if (add.status !== 0) throw new Error('git worktree add failed')
  }
  mkdirSync(resolve('test-results/design-lint'), { recursive: true })
  const briefPath = resolve('test-results/design-lint/fix-brief.md'); writeFileSync(briefPath, brief)
  const last = resolve('test-results/design-lint/fix-last-message.md')
  const r = spawnSync('codex', ['exec', '--approve-for-me', '-m', model, '-C', resolve(worktree), '-o', last, brief], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  writeFileSync(resolve(log), `${r.stdout ?? ''}\n${r.stderr ?? ''}\nEXIT=${r.status}\n`)
  return { status: r.status, lastMessage: existsSync(last) ? readFileSync(last, 'utf8') : '', branch, worktree }
}
