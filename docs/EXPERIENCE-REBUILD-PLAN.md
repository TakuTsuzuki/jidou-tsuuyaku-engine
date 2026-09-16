---
id: engine/experience-rebuild-plan
type: design
status: draft
tags: [ui, ipc, e2e]
updated: 2026-09-14
---

# 体験設計を全体から組み直す実行計画

> **役割**: [目標設計](DESIGN-EXPERIENCE-ARCHITECTURE.md)への移行順、削除対象、検証、切替とrollbackを定める。
> **更新条件**: 移行単位・依存・受入結果・未解決条件が変わるとき。
> **状態**: 字幕復元の共通化を4回に分けて実装・検証済み（[実装記録](runlogs/RUNLOG-EXPERIENCE-TRANSCRIPT-2026-09-14.md)）。全体移行完了・release readyを意味しない。

## 1. 進め方

先に全体の所有と境界を固定し、その構造を通る一つの利用経路を動かす。
段階的に進めるが、各段階で新旧の二重writerや二重購読を残さない。
必要ならApp、CaptionRail、ListenPipelineの責務を大きく書き換える。
旧実装にadapterを積み重ねて新しい名前を付けるだけの移行はしない。

runtime全体の作り直しやUIの全機能削減を目的にしない。
残す土台・変える所有・性能の未確認点は目標設計を参照する。
新しい同期サービス、状態管理ライブラリ、永続ジョブ基盤、共同編集、アプリ内Undoは導入前提にしない。

## 2. 文書と既存計画の整合

| 文書 | 今回の扱い |
|---|---|
| DESIGN-EXPERIENCE-ARCHITECTURE | 目標の所有・配信・操作契約の正本 |
| 本計画 | 移行と検証の正本 |
| DESIGN-UI-COCKPIT-V2 | 既存の画面構成・判断の経緯を保持。§14は初回所見の履歴 |
| DESIGN-PRINCIPLES | 表示の検査を維持。非同期契約を文字数規則へ押し込まない |
| SPECS / REQUIREMENTS | 各段階の着手時に対象行だけ改訂。採番は未統合branchも調べる |
| root USER-JOURNEYS / TRACEABILITY / COMPATIBILITY | 利用者の約束・境界を変える段階で対応箇所を同時更新 |
| root CODEBASE-STRUCTURE-PLAN-2026-09-12 | 全体の整理計画は保持。この体験再設計は単なる移動・hook抽出ではない別の実装単位 |

旧計画の「β後に物理移動」は、この設計の検討を止める理由にしない。
移行のために必要な責務変更は各段階に含め、無関係なフォルダ整理は別に行う。
旧計画を全面失効させず、実装開始時にこの範囲の順序変更を既存計画へ記録する。

## 3. 移行順

### 段階0：基準と一つの契約を確定する

入力は現在branch、未コミット差分、目標設計、既存の会議・言語・保存・課金契約。
本体、字幕、発話アシスト、インジケーターの購読とcommandを一覧化し、mainの実ownerへ対応付ける。
新しい仕様を全量書き直す工程にはせず、次段階で変えるsnapshotと会議identityの契約を具体化する。

同じMac・build条件で、会議開始→字幕→履歴→設定→戻る→停止→保存記録を開く経路を採取する。
合成の短い会議と、既存の許可された長時間fixtureを使用し、入力応答・履歴表示・snapshot量・メモリ・音声経路の既存指標を測る。
実音声は既存の診断データ契約に従う。新しい外部送信や保存既定ONは行わない。
新たな性能合格値を測定前に固定しない。既存性能契約は維持し、測定から今回の比較条件を固定する。

完了条件：各事実のwriterが特定でき、目標設計の会議identityとsnapshotの原子的な確定点を実コードへ対応付けられる。
対応できない箇所は実装前に設計を直す。関係のない全監査の完了待ちにはしない。

### 段階1：一つの会議を本体と字幕の両方で復元する

増分リスクは[目標設計§10](DESIGN-EXPERIENCE-ARCHITECTURE.md#10-この変更によって増えるリスク)を採用判断に含める。
最初の一周では、本体と字幕の復元を同じ配信契約へ揃えるところまで通し、旧bootstrapを削除する。
このために必要な記録の確定点だけを先に整理する。ContextStore全体の所有移管は、既存集合が別の意味を持たないことと、移管がこの保証に必要なことを確認して進める。
共通配信を第二writerにしない条件は維持しつつ、異なる責務を一度に移して回帰範囲を広げない。
ここで表示復元、会議中の負荷、削除できた同期コードを確認し、共通基盤の費用が増えるだけなら設計を縮めてから次へ進む。

変更対象：`listen.ts`の発言集合、`pipeline/context/ContextStore.ts`、`sessionLog.ts`、`shared`の会議契約、`UiIpcRegistry.ts`、preload、rendererの会議受信処理。
まず記録の確定点を一つにし、そこからsnapshotとdeltaを作る。
ContextStoreが同じ意味の原文の第二writerであると確認できた範囲を派生読取へ移し、既存の原文有効性判定を維持する。
次に本体・字幕を同じ受信実装へ切り替える。

削除するもの：同じsegmentへの独立した書込経路、窓ごとの字幕bootstrap、listening遷移からの表示reset推測。
既存log形式と保存期間は維持し、全履歴の一括migrationはしない。

受入：購読直前・snapshot作成中・snapshot応答後の訂正と削除、重複delta、欠番、buffer上限、renderer reload、会議切替を試す。
両窓が同じ原文・訳を示し、古い文が復活せず、窓を開いてもcapture開始回数が増えないこと。
既存の原文撤回、翻訳、minutes source validity、保存とStopの回帰も通す。

切替はmain/preload/本体/字幕を同じ変更単位で行う。
rollbackは旧buildに戻し、既存logを読み直す。新旧writerを同時稼働させて比較しない。

### 段階2：受理済みの仕事を画面から独立させる

変更対象：設定保存口、SettingsModal、議事録scheduler、Appのrefresh/export、履歴rename/move。
通常設定の希望値と保存状態をmainへ引き渡し、議事録要求と結果の対応を生成ownerへ移す。
設定を閉じた後の保存失敗表示と、通常終了時のpending確認も同じ切替に含める。引受後に閉じられる機能だけを先に出さない。
履歴変更も対象単位の希望値と確定値を区別する。

削除するもの：Appのrefreshing完了timer、モーダルだけが所有する受理済みdirty値、各ボタンの独立した完了推測。
汎用コマンド台帳を新設せず、各ownerの既存pending・receiptを整理する。
資格情報・言語切替・購入は専用の安全な境界を維持する。

受入：保存中に閉じる→再表示、同一fieldと異なるfieldの競合、ACK欠落、保存失敗、生成中の粒度変更、手動と自動更新の合流、Stop後の後着結果。
閉鎖後に失敗しても状態を回収でき、最後の入力が残り、古い結果が新しい要求を成功にしないこと。

rollback：確定settings/log形式を維持して旧buildへ戻せる。
mainのvolatile pendingを破棄する前にflushを試み、未保存が残るなら保存失敗を明示する。無通知でrollbackしない。

### 段階3：閲覧と操作対象を揃える

変更対象：Appの選択とsheet制御、HistorySidebar、MinutesPanel、TranscriptPane、window owner。
本体の閲覧対象を一つにし、取得結果は対象キャッシュだけへ反映する。
履歴のqueryを非同期化し、削除と生成writerを記録ownerで調停する。
スクロールと戻り先はsurfaceと会議に束縛する。

削除するもの：Promise完了が直接画面を選ぶ処理、パネルごとの対象判定、排他的sheetの独立boolean、同じ履歴の不要な全件再取得。
アプリ内Undoや新しいフォルダ同期を追加する段階にはしない。

受入：A→B→ライブの高速切替、表示中会議の削除、削除中の生成完了、履歴閲覧中の新字幕、履歴議事録の書き出し対象、設定→購入→設定の戻り先。
過去を読んでいる時に新着が位置を奪わず、操作した対象と実際に変更・書き出しされた対象が一致すること。

rollback：閲覧記憶はメモリだけなので破棄可能。保存済み会議と設定は維持する。

### 段階4：全surfaceとeditionを同じ投影へ揃える

変更対象：SpeakingAssist、MeetingActivityBar、UiLanguageProvider、LanguagePreferencesProvider、PricingModelProvider、billing gateway、Onedari hostへの事実供給。
会議の共通受信を権限範囲内で使い、既存のprocessing/speak/pricing selectorを再利用する。
account情報はadapterの同じ取得結果へ寄せ、料金policyや購入回復をrendererで複製しない。
おねだりの表示可否は会議状態などの確定事実から渡し、独自の会議中判定を増やさない。

削除するもの：surfaceごとのpush-seenとbootstrap補正、同じauth/quotaの重複取得、表示のために持つ第二の業務状態。
独立製品onedariの内部変更は前提とせず、host側の接続を整理する。

受入：全surfaceの開閉・再作成、Local/Boost遷移、ログイン・購入からの復帰、既存の両料金表示モデル、両edition、狭幅・拡大・keyboard・明暗・現行サポート言語。
previewの成功を実購入の証明にしない。課金・権限の実行境界を変更する必要が生じた場合だけ、その差分を別の検証者へ確認依頼する。

### 段階5：旧経路を消し、全体の一周で完成判定する

未使用の旧IPC、重複store、timer、移行adapter、旧挙動に固着したテストを確認し、後継が同じ保証を持つことを確かめて削除する。
旧テストを落とすために期待値を緩めない。どの利用者の保証を後継が検証するかを説明する。

段階0と同じ一周を両editionで実施し、性能と回復を比較する。
main/preload/rendererは同一bundleでbuild・配布確認する。server/driverの外部契約が変わらないことをparityで確認する。
実環境が必要な検証はfixtureの結果と分けて残す。
用済みworktreeは統合先の祖先であることを確認して削除する。

## 4. 作業単位と実装配置

worktreeは当該repoの `.worktrees/<topic>`、branchは `codex/<topic>` を使う。
一つの段階が大きければ利用者経路で分割するが、同じ事実の旧writerを残したまま完成扱いにしない。
共通受信と記録commitは段階1の前提なので、依存する画面を先に別方式で作り直さない。

| 置き場所の目安 | 責務 | 増やさないもの |
|---|---|---|
| `main/runtime`の既存owner | 会議・window・editionのcomposition | サービスロケーター、renderer依存 |
| mainの記録・設定・生成の既存モジュール | 書込と処理の完了 | 同形store、汎用workflow engine |
| `shared` | DTO、reducer、presentation | I/O、Electron import |
| `preload` | surface別の限定bridge | 任意channel呼出し、秘密入りsnapshot |
| rendererの受信・閲覧モジュール | read cache、選択、操作引受待ち | 課金・会議・保存の第二authority |
| renderer components | 見せ方、入力、focus | 各自のIPC再同期と生成timer |

具体ファイル数は固定しない。既存ファイルへ責務を寄せるほうが単純なら新設しない。

## 5. 完成条件と残る検証

次を全体の受入条件とする。

- 会議を続けながら履歴と設定を往復でき、後着結果が選択・入力を巻き戻さない。
- 本体と補助画面を再作成しても、同じ会議の表示が復元され、音声処理が二重起動しない。
- 未受理・保存中・保存済み・失敗を区別し、失敗のために元の入力を失わない。
- 原文の訂正・撤回が字幕・議事録・保存へ同じ意味で反映される。
- 同じ入力や通信切断に対してsurfaceごとの異なる復旧コードが不要になる。
- 音声経路、秘密の隔離、購入回復、保存・削除の保証を維持する。
- 新しい所有へ切り替えた範囲の旧writer・旧購読・完了推測を削除している。

単純さは目標設計§9の変更例で評価する。行数削減率だけを合否にしない。
性能値は基準計測前のため未確定。所要日数は段階1の一周を完了してから残りを見積もる。
設計上の疑問を理由に全工程を繰り返さず、失敗した保証の所有と試験だけを修正する。

## 6. 今回の設計レビュー記録

全体のwriter・寿命・データ多重度・snapshot時間順・command結果・直列化・surface権限・bundle境界を、目標設計の図と反例表で確認した。
購読の共通化だけでは原文の複数writerが残るため、段階1に記録commitの統合を含めた。
一つの巨大store案は、更新頻度と権限の異なるsurfaceを結合するため採用しなかった。
設定の即時閉鎖案は、main引受前の入力消失を防ぐ条件を加えた。
すべての操作に永続ジョブを置く案は、購入以外のプロセス跨ぎ再送を不要とし採用しなかった。

残る不確実性は、実装時の所有移管の漏れ、長時間会議の負荷、実native経路の挙動である。
構造レビュー済みの設計案であって、実装・実測・配布の完成を宣言するものではない。

追加で、Node 20.19.3により `vitest run tests/contextStore.test.ts tests/windowSurfaceState.test.ts tests/historyArtifactOwnership.test.ts tests/captionRail.test.tsx` を実行し、4ファイル18テストが通過した。
これは維持する既存機構の基準確認であり、新設計の実装検証ではない。
前回の設定保存・画面再同期等の11件とは別の対象である。

root文書検査は変更外のserver文書4件で失敗した。
`2026-09-13-journey-completion-design.md` と `2026-09-14-engine-customer-settlement-r49.md` の未定義 `type: report`、`BASIC-DESIGN.md` と `STATUS.md` から `BUILD-PLAN.md` への見出しリンク切れが報告された。
今回の設計書・計画書・索引に対するエラーは報告されていないが、全体の検査は合格扱いにしない。
