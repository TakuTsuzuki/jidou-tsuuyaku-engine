---
id: engine/codex-folder-stub
type: index
status: superseded
superseded_by: ../README.md
updated: 2026-08-24
---

# docs/codex/ は廃止(2026-08-24)

実行主体(ツール名)でフォルダを切っていたため、内容ベースの配置へ再編した
(server `docs/codex/` の2026-08-24再編と同じ規律)。移行の記録は自動通訳くん
メタリポジトリの `docs/governance/DOCUMENT-MIGRATION.md`。

| 旧内容 | 新しい場所 |
|---|---|
| `RUNLOG-T97/T98/T99`、`T76-audit-result`、`T79-test-column-audit`(実行・検証・監査の証跡) | [docs/runlogs/](../runlogs/) |
| 作業指示書・引き継ぎ(`T76-spec-implementation-audit` / `T77` / `T80` / `T81` / `T102` / `T103` / `T104`) | [docs/briefs/](../briefs/) |
| `docs/archive/codex/` の完了済み指示書(T48〜T70) | [docs/archive/briefs/](../archive/briefs/) |
| `docs/archive/codex/` の実装・検証ノート(`T61-notes` / `T62-notes`) | [docs/archive/runlogs/](../archive/runlogs/) |

**新しい実行記録は `docs/runlogs/` へ、作業指示書は `docs/briefs/` へ置くこと。**
このフォルダへ新規ファイルを追加しない。入口は [docs/README.md](../README.md)。
なお root リポジトリの `docs/codex/`(RUNLOG-LANGUAGE-V2 等)は別フォルダで、本再編の対象外。
