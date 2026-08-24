---
id: engine/contributing
type: standard
status: active
updated: 2026-08-25
---

# Contributing

> **役割**: 自動通訳くんengineの変更を実施・受け入れるための開発、検証、共有worktree規律を定める。
> **更新条件**: 開発体制、指示書、検証command、または共有worktree規律が変わるとき。

## 開発体制

開発はownerであるTakuとAI agentで行います。ClaudeはPMとして仕様、task分解、review、
E2E受け入れ、統合を担当し、Codex CLIは実装を担当します。外部からのPull Requestは
受け付けていません。

## 変更前に読むもの

- [AGENTS.md](AGENTS.md)（[CLAUDE.md](CLAUDE.md)も同じ規律を指します）
- 製品rootの [DOCS.md](../DOCS.md)
- 製品rootの [DOC-STANDARDS.md](../DOC-STANDARDS.md)
- engineの文書入口である [docs/README.md](docs/README.md)
- engineの不変条件である [docs/PRINCIPLES.md](docs/PRINCIPLES.md)
- engineの事故記録である [docs/ANTIPATTERNS.md](docs/ANTIPATTERNS.md)

実装指示書は、対象ファイル、仕様ID、関連CORE、関連AP、受け入れ条件を必ず明記します。

## 完了条件

engineの実際の基本検証commandは次のとおりです。

```bash
npm test
npm run typecheck
```

音声経路を変更した場合は、指示書が指定する実機確認に加えて `npm run test:e2e` などの
該当する結合・E2E commandを実行します。挙動を変えた場合は
[docs/SPECS.md](docs/SPECS.md)を同時に更新します。事故を修正した場合は
[docs/ANTIPATTERNS.md](docs/ANTIPATTERNS.md)へ再発防止を1件追加します。

文書を変更した場合は次を実行します。

```bash
npm run check:docs
```

## 共有worktree

複数sessionが同じtreeで並行作業します。`git add -A`を使わず、他sessionの未commit差分を
stage、stash、reset、checkoutしないでください。自分の対象ファイルだけを明示的に扱います。

## 行動規範

互いに敬意をもって対応してください。秘密、個人情報、credential、または秘匿資料を公開領域へ
持ち出さないでください。

Copyright (c) 2026 Taku Tsuzuki. All rights reserved.
