---
id: engine/runlog-experience-transcript-2026-09-14
type: review
status: active
tags: [ui, e2e]
updated: 2026-09-14
---

# 本体と字幕の復元を共通化する4回の実装

> **役割**: OWNER指定の「テストを先に固定し、後から書き換えず、低コストのコエージェントに新旧テストを実行させる」4回の実装記録。
> **更新条件**: 各回のred/green、固定hash、実装・検証結果が確定したとき。

基準commit: `51bdb7ee155d3492841c2dd22d91dce7512cb633`。
作業branch: `codex/experience-transcript`、repo内worktreeを使用。
テスト実行者はgpt-5.6-lunaのco-agent。テスト・ソース・configの編集権限を与えず、実行とログ保存のみ依頼。
各回で新テストを先に書きSHA-256で固定する。固定後の新テストと既存テストは変更しない。
テストが誤っていた場合も変更して成功にせず、その回を止めて報告する。

## 実装単位

| 回 | 壊れやすい挙動 | 実装単位 | 固定テスト |
|---|---|---|---|
| 1 | 読込中の原文訂正・削除・翻訳、reset後の古いsnapshot | TranscriptStateの初期復元 | experienceHydration.test.ts |
| 2 | 購読と読込の隙間、窓破棄、開始遷移、読込失敗 | 共通の接続と解除 | experienceConnection.test.ts |
| 3 | 本体再作成後の過去字幕欠落、後着結果 | 本体の旧購読を置換 | experienceApp.test.tsx |
| 4 | 字幕レールの独立bootstrap、読込後の原文復活 | 字幕の旧購読を置換 | experienceCaption.test.tsx |

既存のローカルIPCとmainの発言所有を使う範囲に限定する。
新しいwire revision protocol、原文owner全体の移管、設定の保存意図移管、購入基盤はこの4回で変更しない。
共通化はrendererの読取projectionに限り、第二の業務writerを作らない。

## 検証結果

| 回 | 実装前 | 実装後の全既存・新規テスト | 型検査 | 判定 |
|---|---|---|---|---|
| 1 | 6件失敗（beginHydration未実装） | 309ファイル、2,981成功、既存7スキップ | 成功 | 完了 |
| 2 | 接続module未実装でsuite失敗 | 310ファイル、2,987成功、既存7スキップ | 成功 | 完了 |
| 3 | 正しいfixtureでも3件失敗（getTranscript未呼出） | 311ファイル、2,990成功、既存7スキップ | 成功 | 完了 |
| 4 | 1成功・2失敗（訂正巻戻り、削除復活・訳欠落） | 312ファイル、2,993成功、既存7スキップ | 成功 | 完了 |

第3回のfixtureはAppStatus.processingStateを省略したまま型assertionしていた。
HeaderBarがprocessingPresentation経由でstate.kindを読むため、字幕復元の欠落とは別に描画が失敗する。
これは実装者が作成したテストの不備であり、製品側の問題として扱わない。
OWNER指定により一旦停止・報告した後、OWNERから「はい、続行してください」とfixture補正の明示許可を得た。
processingStateと必須entryを補い、期待値を変えずに再固定した。
補正中にentry欠落も検出して修正し、描画例外がなく復元未実装だけで3件失敗することを確認してから実装した。
補正前SHAは `e8b77a6e0f312524e94c0cc5f59229f3ed691f065afac0105f09db739fd59162`。
この許可済みfixture補正以外に、固定後のテスト変更や既存テスト変更はない。

実行環境はNode 20.19.3、Vitest maxWorkers=4。既存timeout・test configは未変更。
全体実行の初回は権限・Node版・並列負荷で失敗した。許可された環境で再実行した際、
vendor共有先のtranslate-appleバイナリとmanifestのSHA不一致が判明した。
worktreeのvendorを私有コピーにし、既存build-native-translate-apple.mjsで再生成した後、
第1・2回の全体テストが成功した。検査除外や期待値変更で成功にしたものではない。

実行コマンド（各回のco-agentが実行、前後で固定SHAを照合）:

```sh
PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH
CLANG_MODULE_CACHE_PATH=/tmp/experience-module-cache
SWIFT_MODULECACHE_PATH=/tmp/experience-module-cache
# 上記環境変数をexportしたプロセスで実行
node node_modules/vitest/vitest.mjs run --maxWorkers=4
npm run typecheck
```

第1回は先に固定済みの第2回テストのみ除外。第2回以降は全件実行。
ログはローカル `/tmp/experience-test-logs/` の
`full-green-round1-private.log`、`typecheck-round1.log`、
`green-round2.log`、`full-green-round2.log`、`typecheck-round2.log`、`red-round3.log`。

固定済みテストSHA-256:

```text
d12d0453f91121997a8a123cd5a471e7c656bf897c12cbfd1ae09a6e4849ef31  tests/experienceHydration.test.ts
a941ea624c504c689bb08e4919805a585ad2659f718d8311101870a533ba838c  tests/experienceConnection.test.ts
cfb1ae05e313a7f58e85b4e7c0ed060b1d7fc9f6323f34ec68cf06ca58f279e9  tests/experienceApp.test.tsx
8f86ebd48a0c5b9c3fce33d5cf72a180988a761657c8ec79541c281215acd576  tests/experienceCaption.test.tsx
```

## 実装済み範囲と限界

TranscriptStateは読込中の変更を再適用し、reset済みのsnapshotを拒否する。
共通connectTranscriptは購読・初期復元・解除を所有し、窓破棄後の結果を捨てる。
リプレイは1,024変更まで、無効化後の再読込は1回まで。読み込み失敗時もライブ購読を保持する。
AppとCaptionRailの独自購読・復元を削除して、この共通経路へ適用した。
訂正時に両surfaceを別々に直す必要をなくした。復元機能を補うため総行数の削減は主張しない。
IPCの欠落検出・完全な順序保証や音声経路の実機保証まで主張しない。

rollbackはこの変更commitをrevertする。データ形式・永続化・IPC契約の変更はない。

文書更新後に製品rootで `node scripts/check-docs.mjs` を実行した。
既存server側のmetadata違反4件とanchor不整合2件で失敗（本変更対象外）。
root検査は隔離worktree内文書の合格証明ではない。

## 構造確認

実装から導いた発言の所有・依存関係:

```mermaid
flowchart LR
  Main[main: sessionSegments正本] -->|既存IPC: snapshotとpush| CA[本体のconnectTranscript]
  Main -->|同じIPC| CB[字幕のconnectTranscript]
  CA --> SA[本体のTranscriptState] --> App[App表示]
  CB --> SB[字幕のTranscriptState] --> Rail[CaptionRail表示]
```

業務writerはmainのまま。窓ごとの2つの状態は読取投影であり、窓同士を同期する経路はない。
共通関数はmainへの開始・停止commandを持たず、購読解除で音声処理を止めない。
新しいサービス・依存ライブラリ・永続ストアは追加していない。

```mermaid
sequenceDiagram
  participant W as window connection
  participant M as main
  participant S as TranscriptState
  W->>S: beginHydration
  W->>M: push購読、status pull、transcript pull
  M-->>W: 読込中の訂正・削除・翻訳
  W->>S: 表示更新と変更記録
  M-->>W: transcript snapshot
  W->>S: snapshotへ記録した変更を再適用
  Note over W,S: resetは読込を無効化。dispose後は結果・callbackを破棄
```

遅いsnapshotを現在値へ無条件に上書きする順序競合を、両surface共通の境界で解消する。
キューと再読込回数に上限があり、永久pendingでも無制限に蓄積しない。
ただしstatus pullが永久に返らない場合は初期snapshot復元も待つ。ライブ購読は先に成立している。
IPC自体の欠落・任意の世代順序逆転を回復するwire protocolは別範囲であり、本結果から保証しない。

## 最終確認

固定4ファイル18件は成功。Commercialで固定テストと既存rendererResync/captionRailの計6ファイル23件も成功。
Personal/Commercialのcompile buildは両方成功した。UI外観変更・音声経路変更はなく、実音声E2Eや署名配布の成功とは区別する。
全4回のgreenと各回の型検査をgpt-5.6-luna co-agentが実行し、各実行の前後にSHAが一致した。
既存テストには差分がない。全体設計のうち、この4回は字幕復元の共通化を完了した範囲である。

最終ログ: `full-green-round4.log`、`typecheck-round4.log`、`commercial-focused-final.log`、
`build-personal-final.log`、`build-commercial-final.log`（前述ローカルログディレクトリ）。
worktreeでの`npm run check:docs`は合成ルートの参照漏れと既存server違反、pricing checkerの親パス解決で失敗した。
そのため統合後の実ルートでも正本checkerを実行する。これらを本変更のテスト成功に読み替えない。

実装commit `b38b26e` をmain作業ツリーのmasterへfast-forward統合した。
統合後も固定4テストのSHA一致を確認した。正本の文書checkerは既存server側6件のみで失敗し、追加違反はなかった。

## UI比較デモ（2026-09-14）

[修正前後の比較動画](../../test-results/ui-ux/experience-demo/jido-ui-before-after.mp4)を作成した（48.52秒、1440×900、H.264、字幕付き・音声なし）。
実際のApp/CaptionRailをブラウザで描画し、比較対象3モジュールは修正前commit `51bdb7e` のソースを読み込む。修正後は統合済みソース（変更commit `b38b26e`）、それ以外の依存は共通。
本体の再表示時の復元、古いsnapshotによる訂正巻戻り、削除復活・先着翻訳欠落を左右比較した。
IPCと発言は合成データで到着順を制御し、DOMの正例・負例とページ例外0件を確認した。実音声認識、main IPC輸送や翻訳速度の実演ではない。
本体の履歴・議事録パネルは保存設定で畳み、アプリ本体のDOMは書き換えていない。製品ソース・固定テスト・既存テストに変更なし。
再現スクリプトは `test-results/ui-ux/experience-demo/capture.mjs`、表示fixtureは同ディレクトリの `site/`、描画検証記録は `capture-evidence.json`。

併せてサーバー側から文書6エラーの修正連絡を受け、製品rootの正本checkerを再実行した。exit 0（483 Markdown、224 metadata ID、2 manifest）。既存の到達性警告198件は残る。
