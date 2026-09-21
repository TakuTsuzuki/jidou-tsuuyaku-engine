---
id: engine/changelog
type: index
status: active
tags: [release]
updated: 2026-08-25
---

# Changelog

この文書は[Keep a Changelog](https://keepachangelog.com/)形式を用い、将来の公開版は
[Semantic Versioning](https://semver.org/)に従います。

## [Unreleased]

自動通訳くんengineの実装は存在しますが、製品配布物としては未リリースであり、公開versionは
存在しません。現在のengine状態は[engine document index](docs/README.md)、製品全体の状態は
[product release contract](../docs/contracts/product-release.json)と
[traceability](../docs/testing/TRACEABILITY.md)が所有します。本書には状態を複製しません。

今後のreleaseは、検証済みのrelease evidenceとともにこのsectionから記録します。

### Added
- 会議ノートを macOS カレンダーの予定として残す(S73 / R28。設定で有効化、既定OFF)。停止のたびに暫定予定、履歴の「確定」で
  既存予定への紐付け / 新規予定 / 紐付けない を選び同じ予定を更新する(S74 議事録スタジオ P1)。既存の予定は読むだけで書かない。
  書き込み先カレンダーを選べ、既定はアプリ専用カレンダー(自動作成・青緑)。予定の URL(`jido://`)と loopback リンクからノートを開く。
  議事録スタジオは月額パワーアップに含める(暫定)。

Copyright (c) 2026 Taku Tsuzuki. All rights reserved.
