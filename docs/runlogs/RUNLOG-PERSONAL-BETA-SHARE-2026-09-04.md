---
id: engine/runlog-personal-beta-share-2026-09-04
type: runbook
status: active
tags: [release, security, e2e, driver]
updated: 2026-09-04
---

# Personal限定β 共有記録（2026-09-04）

> **役割**: 知人2〜5名へ渡すPersonal/BYOK版について、GitHub統合候補、検証、配布物、既知の制約を同じrevisionへ結び付ける。
> **更新条件**: 候補commit、ビルド入力、検証結果、配布artifact、停止条件、既知問題が変わるとき。

## 対象と境界

- 対象repoは`jidou-tsuuyaku-engine`のみ。Personal版は利用者自身のOpenAI APIキーでproviderへ直接接続する。
- `kakigori-server`、Commercial認証、残高、quota、購入、relayは対象外であり、Personal bundleへ含めない。
- root製品ブックは今回の実装・配布artifactの入力ではなく、変更対象外とする。
- NinjaMicはcleanな`jidou-tsuuyaku-drivers`を固定入力としてengineがpkgを生成・同梱する。driver sourceに変更がない限りdrivers repoは変更しない。
- 実データ、実APIキー、production mutation、外部providerへの音声送信は検証対象外。合成fixtureとローカル検証を使う。

## 不変条件

1. Personalのmain/preload/rendererへCommercial moduleを含めない。
2. OpenAI APIキーはmain processの安全な保存境界からrendererへ出さない。
3. APIキーまたは接続確認がない場合、Localは利用可能なまま、Boostと同時通訳だけを成立させない。
4. Personal版からログイン、残高確認、購入、Commercial relayを起動しない。
5. 共有するartifactは、統合済みcommit、ビルド入力、SHA-256、署名・公証状態を明記する。

## 候補と検証

候補commit、PR、コマンド、結果、artifact hashは統合時に追記する。Developer ID署名・notarization・staple・clean installが未完の場合、ソース統合と未署名ローカルbuildの成功を配布可能と誤記しない。
