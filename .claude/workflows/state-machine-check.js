export const meta = {
  name: 'state-machine-check',
  description: 'Boost 状態機械のハイブリッド検査: 網羅探索(機械)→ 分岐の AI 読解 → 反証 → 所見',
  whenToUse: '状態機械(Boost/クラウド処理)に触れた後、リリース前、または「網羅的に検査して」と言われたとき。機械部分を回し、questions.md の分岐を AI が読み、所見を反証してから返す。',
  phases: [
    { title: 'Machine', detail: 'explore:boost(depth 6)+ 書き手カタログ + 探索回帰テスト + UI 探索(あれば)' },
    { title: 'Read', detail: 'questions.md の各分岐を実装で読み解く' },
    { title: 'Refute', detail: '所見(finding)を 2 名が反証する' },
    { title: 'Synthesize', detail: '残った所見と次の一手を 1 枚にまとめる' }
  ]
}

const RUN_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    violations: { type: 'array', items: { type: 'string' } },
    stats: { type: 'string' },
    questions: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, question: { type: 'string' }, path: { type: 'string' } }, required: ['id', 'question'] } },
    terminalWriters: { type: 'array', items: { type: 'string' } },
    uiReport: { type: 'string' }
  },
  required: ['ok', 'violations', 'stats', 'questions', 'terminalWriters']
}
const ANSWER_SCHEMA = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    verdict: { type: 'string', enum: ['ok', 'finding', 'followup', 'unknown'] },
    answer: { type: 'string' },
    evidence: { type: 'array', items: { type: 'string' } }
  },
  required: ['id', 'verdict', 'answer', 'evidence']
}
const VERDICT_SCHEMA = { type: 'object', properties: { refuted: { type: 'boolean' }, reason: { type: 'string' } }, required: ['refuted', 'reason'] }

phase('Machine')
const run = await agent([
  'engine リポジトリ(cwd)で次を順に実行し、結果を構造化して返す。src/ は変更しない。',
  '1. `npm run explore:boost`(scripts/boost-explore.ts depth 6 + scripts/boost-port-catalog.ts)。exit code と report.md の「違反」節、catalog.md の「探索の穴」「終端(retry none)を報告する書き手」表を読む。',
  '2. `npx vitest run tests/boost/explore.test.ts tests/boost/exploreRuntime.test.ts`(depth 4 の調停器探索と、本物 listen を使う実行時探索 depth 3)。失敗があれば summary を violations に入れる。',
  '3. `package.json` に `explore:ui` があれば `npm run explore:ui` を実行し、test-results/ui-explorer/report.md の要約を uiReport に入れる(無ければ空文字)。',
  '4. test-results/boost-explorer/questions.md の各 `## ` 見出しを questions[] に(id=見出し、question=本文、path=到達経路)。',
  '5. catalog.md の終端書き手表の各行を terminalWriters[] に(場所 | 書き手 | 関数 | 非同期文脈 | 呼び出し)。',
  'ok は「全コマンドが exit 0 かつ violations が空」のとき true。'
].join('\n'), { label: 'machine', schema: RUN_SCHEMA })
if (!run) throw new Error('machine stage returned nothing')
log(`machine: ok=${run.ok} violations=${run.violations.length} questions=${run.questions.length} terminalWriters=${run.terminalWriters.length}`)

phase('Read')
const items = [
  ...run.questions.map((q) => ({ kind: 'question', id: q.id, text: `${q.question}\n到達経路: ${q.path ?? ''}` })),
  ...run.terminalWriters.map((w, i) => ({ kind: 'terminal', id: `terminal-${i + 1}`, text: w }))
]
const answered = await pipeline(
  items,
  (item) => agent([
    '自動通訳くん engine の Boost 状態機械(設計: docs/design/BOOST-RECONCILER-2026-09-17.md、実装: src/main/boost/*, src/main/runtime/BoostRuntime.ts, AudioRuntime.ts, BillingRuntime.ts, src/main/listen.ts, src/renderer/src/App.tsx, components/HeaderBar.tsx)について、次の分岐を実装を読んで答える。推測で答えず、根拠は file:line で示す。',
    item.kind === 'question'
      ? `分岐: ${item.id}\n問い: ${item.text}\n答えるべきこと: (a) この状態を終端させる/次へ進める事実の書き手は誰か(file:line)。(b) その書き手が呼ばれない経路は無いか(例外・途中の会議停止・epoch ずれ・タイマー未設定)。(c) 上限(deadline/settle)はあるか。(d) UI の操作が本当に main の command を呼ぶか。`
      : `終端(retry none)を報告する書き手: ${item.text}\n答えるべきこと: この判定は「ある時点の snapshot」で決めていないか(AP-97 の型: 非同期に自己回復する値を一回きりの判定で終端にしている)。判定に使う値の書き手を列挙し、非同期に変わり得るなら finding。`,
    'verdict は ok(問題なし)/ finding(実装の欠陥)/ followup(設計判断が要る未解決)/ unknown(読み切れなかった)。'
  ].join('\n'), { phase: 'Read', label: `read:${item.id}`, schema: ANSWER_SCHEMA }),
  (answer, item) => answer ? { ...answer, id: answer.id || item.id, kind: item.kind } : null
)
const answers = answered.filter(Boolean)
const findings = answers.filter((a) => a.verdict === 'finding')
log(`read: ${answers.length} answered, findings=${findings.length}, followup=${answers.filter((a) => a.verdict === 'followup').length}`)

phase('Refute')
const verified = await pipeline(
  findings,
  (f) => parallel([0, 1].map((n) => () => agent([
    `次の「所見」を実装(engine の src/)を読んで**反証**せよ。反証できたら refuted=true。確信が無ければ refuted=true(疑わしきは所見を残さない)。視点 ${n === 0 ? 'correctness(その経路は本当に到達するか)' : 'reproduce(テストで再現できるか。既存テストが既に守っていないか)'}。`,
    `所見 ${f.id}: ${f.answer}`, `根拠: ${f.evidence.join(' / ')}`
  ].join('\n'), { phase: 'Refute', label: `refute:${f.id}:${n}`, schema: VERDICT_SCHEMA }))),
  (votes, f) => ({ ...f, survives: votes.filter(Boolean).filter((v) => !v.refuted).length >= 1, votes: votes.filter(Boolean) })
)
const confirmed = verified.filter(Boolean).filter((f) => f.survives)
log(`refute: ${confirmed.length}/${findings.length} findings survive`)

phase('Synthesize')
const synthesis = await agent([
  'Boost 状態機械のハイブリッド検査の結果を、owner が 2 分で読める日本語の所見 1 枚にまとめる(Markdown)。',
  '構成: 1) 機械部分の結果(統計・違反) 2) 生き残った所見(finding。経路・根拠・直し方) 3) followup 4) 保証の範囲(この検査が証明したこと/していないこと) 5) 次の一手。',
  `機械: ${run.stats}\n違反: ${JSON.stringify(run.violations)}\nUI: ${run.uiReport ?? ''}`,
  `所見(反証を生き残ったもの): ${JSON.stringify(confirmed.map((f) => ({ id: f.id, answer: f.answer, evidence: f.evidence, votes: f.votes })))}`,
  `followup: ${JSON.stringify(answers.filter((a) => a.verdict === 'followup').map((a) => ({ id: a.id, answer: a.answer })))}`,
  `unknown: ${JSON.stringify(answers.filter((a) => a.verdict === 'unknown').map((a) => a.id))}`
].join('\n'), { label: 'synthesize' })

return { ok: run.ok && confirmed.length === 0, stats: run.stats, violations: run.violations, confirmed, followups: answers.filter((a) => a.verdict === 'followup'), synthesis }
