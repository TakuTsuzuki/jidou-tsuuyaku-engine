# DESIGN-PRINCIPLES — 画面の原則(言語)と検査(機械+目)

`DOC_GOVERNANCE_VERSION: 2`

> **役割**: owner が「毎回ごちゃごちゃした画面を見るのが嫌」と言った 2026-09-13 に始めた、デザイン原則の蒸留。
> 原則は1行で書き、**検査のない原則は書けない**(`designLint.test.ts` が本表の DP 番号と `src/shared/designLint.ts` の規則を突き合わせる)。
> 機械で言い切れないもの(空間の使い方、唐突さ、統一感)は §2 の「目の検査」に回し、判断は owner が下す。

## 0. 判断の原則(引き算。目の検査と実装者に同じ文を渡す)

1. 引き算が先。「足りない」より「多い」を探す。取り除いても目的が損なわれないものは違和感。
2. 一画面一目的。目的を1語で言えない画面は分ける。目的に寄与しない要素は邪魔。
3. 主役は1つ。同格に見える物が2つあれば階層が壊れている。
4. 言葉は1行。読ませる段落は画面の外(折りたたみ・詳細)へ。「説明しないと分からない」は設計の失敗。
5. 明快さ・控えめさ・奥行き(Apple HIG)。枠の中の枠、札の上の札は奥行きではなく雑音。
6. 部品は一つの言語。角丸・余白・ボタン・閉じる操作は surface をまたいで同じ。
7. 唐突さ。前後の画面を想像し、飛躍と話題の切り替わりを探す。
8. 参考との距離。「大きな数字1つ+短い行+ボタン1つ」の型と比べ、余計なものを言う。

正本は `scripts/design-review/rubric.ja.md`(目の検査の入力)。本節はその要約で、番号は一致させる。

## 1. 原則と機械検査(`src/shared/designLint.ts`、`tests/e2e/designLint.e2e.ts`)

| ID | 原則(1行) | なぜ | 検査 |
|---|---|---|---|
| DP-1 | 一画面一目的。購入シートの主ボタンは1つ、副はリンク体裁 | 買う瞬間に選ばせない | 購入シート内の primary ボタン ≤ 1 |
| DP-2 | 買う瞬間に読ませない。本文ブロックは2文・72字まで | 参考アプリのカードは1行ずつ | 折りたたみ外の各テキストブロックの文数・字数 |
| DP-3 | 数字は1つ。大きな金額表示はシートに1つ | 価格が主役、他は脇 | 24px以上で金額を含む要素 ≤ 1 |
| DP-4 | 文字は13px以上。バッジも例外なし | 読めない情報は無いのと同じ | 可視テキストの computed font-size |
| DP-5 | 導線や予定を画面に書かない(「〜から開く」「予定」「準備中」「近日」) | 画面は今できることだけを言う | 本文の禁止語 |
| DP-6 | 法定文面(返金・解約・日割り・失効)は折りたたみの中だけ | 特商法表記に書く内容をカードに出さない | 折りたたみ外の法定語(折りたたみの見出し `summary` は扉なので除く) |
| DP-7 | provider 名(OpenAI/Apple/Stripe/Whisper/GPT)を利用者向け文言に出さない | 仕組みではなく体験を語る | 可視テキストの provider 名 |
| DP-8 | 禁止語: 寄付・景品・プレゼント・贈与 | 対価性を崩さない(法務) | 可視テキストの禁止語 |

対象 surface: `boost-sheet` / `tip-sheet` / `power-up-sheet` / `plan-sheet`(購入シート。DP-1/DP-3 はここだけ)、`tip-nudge`、`settings-account`、`profile-meters`。
E2E がプレビューモードで各 surface を開き、可視テキストと computed style を snapshot にして lint を通す。違反があれば落ちる。
違反を「意図」として残すときは、本書 §3 に例外として1行書き、lint の例外表に同じ ID を足す(例外表がなければ落ちたまま)。

## 2. 目の検査(複数モデルを並列に、関数として)

機械が判定できない項目は、キャプチャを目のよいモデル**複数**に見せ、違和感の一覧を返させる。入出力は関数に切ってある。

- 関数: `scripts/design-review/review.mjs` `reviewCaptures({ captures, reviewers, rubric, extra })` → `{ reviews, merged }`。
  レビュアーは登録表 `REVIEWERS`(gpt-6-astra、gpt-5.5、gpt-5.6-sol/terra/luna は CLIProxyAPI 経由、claude-fable-5-1 は `claude -p`)。並列に走り、失敗は失敗として一覧に残す。
  `extra` で人やセッション(Fable 自身)の一覧を JSON で足せる。
- 併合: `merge.mjs`(純関数、`designReviewMerge.test.ts`)。同じ surface の似た指摘を束ね、**一致したレビュアー数**で並べる。判断は owner。
- CLI: `npm run review:design -- [--dir test-results/design-lint] [--reviewers a,b] [--extra fable.json] [--fix] [--minAgree 2]`。
  出力は `review-<日付>.md/.json`。`--fix` を付けると、一致数 ≥ minAgree の行を実装者(Codex gpt-6-astra)へ指示書にして `.worktrees/design-fix` で直させる(`fix.mjs`)。
- ループ: `npm run lint:design`(キャプチャ+機械検査)→ `review:design --fix` → 実装者の branch を PM が受け入れ → もう一度 lint と review。一致行が消えるか、owner が「残す」と言うまで回す。
- 入力の正本は `rubric.ja.md`(§0 の原則)。原則を変えるときは rubric と §0 を同じコミットで直す。

## 3. 例外(意図して残す違反)

| 原則 | surface | 文言(含む) | 理由 |
|---|---|---|---|
| DP-5 | power-up-sheet | 近日追加予定 | owner文言(2026-09-13)「追加機能、近日追加予定が利用可能になります」。owner判断で外せる |
| DP-2 | tip-sheet | 累計5万円以上で | owner文言(2026-09-12)。特典は省略せず全文を書く(S70-6) |
| (目の検査) | settings-account | パワーアップ・投げ銭・チケットの行 | 扉C=冗長経路(owner 2026-09-13「設定はいくら重くしてもよい、必ず2経路以上」)。目の検査は毎回「販促が混在」と挙げるが、行は残す。販促文は付けない |

## 4. 運用

- 画面を変えたら `npm run lint:design`(E2E)を通してから見せる。目の検査は「見せる前」に1回、指摘一覧を添える。
- 原則を足す=検査を足す。文書だけ足すと `designLint.test.ts` が落ちる。
- owner の指摘で原則が変わったら、本表の1行を直し、規則と例外表を同じコミットで直す。
