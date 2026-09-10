---
id: engine/personal-source-sync
type: design
status: active
tags: [release, security]
updated: 2026-09-10
---

# Personalソース同期

> **役割**：内部engineと共有用Personalリポジトリの変更を安全に往復させる。
> **更新条件**：抽出境界、基準タグ、差分分類、共有権限を変更するとき。

## 所有関係

内部engineが共通実装とPersonal adapterの正本です。
共有用Personalリポジトリは、内部engineの一つのcommitから生成した履歴の異なる派生物です。

`.personal-upstream.json`は、生成元commit、抽出形式、管理対象ファイル、内容digestを保持します。
生成元のGit履歴や管理サービス固有の実装は保持しません。
共通UI、状態モデル、edition-neutralな契約は同期対象なので、管理サービスの概念名が一部に現れることはあります。
ただし、共有用リポジトリから管理サービス版をビルドできる実装と設定は除外します。

## 抽出境界

抽出処理はGitに追跡された指定commitだけを読みます。
作業ツリーの`.env`、APIキー、未追跡ファイル、ローカル証跡を読むことはありません。

allowlistは、Personalと共通の`src`、ビルド素材、必要なscript、選定済みtestだけを許可します。
ネイティブ入力はprefixで広く許可せず、Apple STTのsource/build scriptと、WebRTC AECのsource、lock、
license、固定prebuilt、receipt、オフライン再ビルド入力をexact pathで列挙します。`target/`や将来追加された
未知のnative payloadは自動では共有しません。
Commercial専用entry、認証、課金、relay、運用文書、実行証跡はdeny規則でも重ねて拒否します。
未知のトップレベルファイルは自動追加しません。
選定済みテストが読むruntime分割の補助ファイル`tests/helpers/compositionRoot.ts`と、
議事録活動バーの純ロジックテストもexact allowlistに含めます。常駐FM/TTSの寿命回帰、12言語の実コピー網羅と表示言語切替、後者に必要なrenderer test setupも明示対象です。

## 内部engineからの同期

管理者は内部engineで次を実行します。

```bash
npm run export:personal-source -- --revision=origin/master --output=/tmp/personal-export
```

初回は出力を新しい空のリポジトリへコミットし、`upstream-engine-<source commitの先頭12文字>`タグを付けます。
二回目以降は直前の基準タグから同期ブランチを作り、新しい出力をコミットしてPersonalの`master`へPull Requestを送ります。
友人側が同じ行を変更していれば通常のGit競合になるため、同期処理が相手の修正を黙って上書きすることはありません。

## Personal側からの逆輸入

管理者はPersonalリポジトリを取得し、内部engineで次を実行します。

```bash
npm run review:personal-source -- --repo=/path/to/jidou-tsuuyaku-personal
```

レポートは変更を次の四種類へ分類します。

- **shared-candidate**：共通実装へ戻す候補
- **personal-only**：Personal側だけに残す候補
- **boundary-risk**：抽出境界やCIを変えるため、人間の確認が必要
- **other**：個別判断

AIは基準タグからの実差分を読み、内部engineの最新状態へ適用できる最小patchを作ります。
Personalのcommitを内部engineへ直接cherry-pickしません。
リポジトリ構造と履歴が異なり、派生側の設定まで混入するためです。

## 禁止事項

- Personalリポジトリを内部engineのforkとして作らない。
- 内部engineの`.git`や過去commitをPersonalへpushしない。
- Personal側からCommercial専用ディレクトリを追加しない。
- APIキー、token、署名鍵、実会議データを同期対象へ入れない。
- AIの分類結果だけで自動マージしない。
