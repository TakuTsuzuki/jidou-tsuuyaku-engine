---
id: engine/docs-index
type: index
status: active
updated: 2026-09-24
---

# engine文書地図

> **役割**: engine内部の情報をどの文書が所有するかを決める表。製品横断ownerは
> [root責任分界](../../docs/architecture/RESPONSIBILITY-MAP.md)を正とする。
> **更新条件**: 文書を追加・廃止・役割変更したとき。
> **上位**: プロジェクト全体(engine/server/drivers横断)のハブは [../../DOCS.md](../../DOCS.md)、
> 管理規約は [../../DOC-STANDARDS.md](../../DOC-STANDARDS.md)。

## engine内の単一情報源オーナー

**1つの事実には1つのオーナー文書がある。** 他所は要約1行+リンクまで。全文コピーは禁止。
[AGENTS.md](../AGENTS.md)(CLAUDE.mdは同ファイルへのsymlink)も入口に徹し、
仕様値・状態を別管理しない。

| 情報 | オーナー | 他所での扱い |
|---|---|---|
| 要求(何を作るか) | [REQUIREMENTS.md](REQUIREMENTS.md) | R番号で参照 |
| 絶対に守る規則 | [PRINCIPLES.md](PRINCIPLES.md) | CORE番号で参照。AGENTS.md のみ1行要約可 |
| **モード×レーン表** | [PRINCIPLES.md#core-1](PRINCIPLES.md#core-1) | **コピー禁止。必ずリンク** |
| 事故・撤廃した試行 | [ANTIPATTERNS.md](ANTIPATTERNS.md) | AP番号で参照 |
| 現行の振る舞い | [SPECS.md](SPECS.md) | S番号で参照。コード・テストからも参照 |
| レイテンシ予算・モデル選定 | [ARCHITECTURE.md](ARCHITECTURE.md) | — |
| UIの構成と操作設計 | [DESIGN-UI-COCKPIT-V2.md](DESIGN-UI-COCKPIT-V2.md) | 実装済み分は SPECS が正 |
| UIとmainをまたぐ体験の目標構造 | [DESIGN-EXPERIENCE-ARCHITECTURE.md](DESIGN-EXPERIENCE-ARCHITECTURE.md) | draft。状態の所有・寿命・配信・回復の設計。現行仕様ではない |
| 議事録スタジオ(エディタ・ビューアー・カレンダー確定)の実装設計 | [design/MINUTES-STUDIO-2026-09-21.md](design/MINUTES-STUDIO-2026-09-21.md) | **active(owner 裁定 2026-09-21 済み。P1 着手)**。状態機械 generated→editing→confirmed→linked、注釈ログ+minutes.json、話者伝播の二段規則、書き込み先カレンダー選択+`jido://`/loopback リンク、entitlement 境界、段階 P1〜P4 |
| 議事録スタジオ P1 の統合結果と owner 実機受け入れ手順 | [runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md](runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md) | T146 の 6 packet(Codex 並列)の統合で PM が直した点、検査結果、実機で確かめる 9 項目(A1〜A9)、後続候補 |
| 詳細議事録 v2 の作り直しと品質の測り方 | [design/MINUTES-REBUILD-2026-09-23.md](design/MINUTES-REBUILD-2026-09-23.md) | **active(owner 依頼 2026-09-23)**。S76。生成先の選択(端末内/クラウド)、校正ポップアップ、話者名簿(予定の出席者・題名)、クラウド全文1回/端末内の小分け、描画前の不変条件、正解議事録と指標 Q1〜Q8 による評価 |
| 会議記録をカレンダーで辿るジャーニー(J-11 案) | [design/CALENDAR-JOURNEY-2026-09-21.md](design/CALENDAR-JOURNEY-2026-09-21.md) | **下書き(owner 裁定待ち)**。開始時の一回確認→ブリーフ自動入力→話者名割当→カウンターパート台帳→タグ・全文検索・エージェント検索。EventKit の制約(添付不可・自分だけ見える添付は無い)と段階 P0〜P3、裁定 Q1〜Q7 |
| 会議ノートを macOS カレンダーへ残す(S73) | [design/CALENDAR-SYNC-2026-09-21.md](design/CALENDAR-SYNC-2026-09-21.md) | **実装済み(owner 実機受け入れ待ち)**。EventKit helper、アプリ所有カレンダーへの併記(既存予定は題名借用のみ)、決定 D1〜D8、helper 契約、受け入れ手順 |
| Boost/クラウド処理の調停型状態機械 | [design/BOOST-RECONCILER-2026-09-17.md](design/BOOST-RECONCILER-2026-09-17.md) | root 状態モデル §10 の実装形態(事実→導出→調停)。要件 R1〜R15・図・検査計画。`scripts/design-check.mjs` で機械検査 |
| 音声経路・会議ライフサイクルを調停器形へ切る境界分析 | [design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md](design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md) | **下書き**。speak/live と会議ライフサイクルの状態・事実・効果の棚卸し(file:line 根拠)。「終端を誰も持たない箱」8 クラス、不変条件候補、5 段の移行案、今日足せる静的検査 X1〜X6 |
| 既定入力経路の調停器と仮想マイクの有界ミキサ | [design/AUDIO-ROUTE-RECONCILER-2026-09-18.md](design/AUDIO-ROUTE-RECONCILER-2026-09-18.md) | **下書き**。実地報告②の設計。権限 DFD・ER・状態・シーケンス 6 本・期限・lock 順・配備・リング保存則の 8 図。状態 5 項目と不変条件 RA-10〜16、driver 所有権機構の撤去、段取り |
| 既定入力経路の事故シナリオ実測(実装前) | [runlogs/RUNLOG-AUDIO-ROUTE-GHOST-2026-09-18.md](runlogs/RUNLOG-AUDIO-ROUTE-GHOST-2026-09-18.md) | ghost OS 試験台で現行実装を計測。17 RED / 13 GREEN を **7 つの原因クラス C1〜C7** へ畳んだ表 |
| 仮想マイクの OS 既定資格をリース化する設計 | [design/AUDIO-DEFAULT-ELIGIBILITY-LEASE-2026-09-19.md](design/AUDIO-DEFAULT-ELIGIBILITY-LEASE-2026-09-19.md) | **下書き**。実地報告③の恒久対策。driver が出力・system 出力の既定資格を辞退し、入力資格は通訳区間だけのリース(`nmil`)+ 長寿命保持者(親の死で復元)。決定 D10〜D16、図 7 枚、RA-20〜29、沈黙 HAL-1〜3 |
| 仮想マイク是正の作業書(driver 0.1.6 を 1 回で導入) | [design/WORKPLAN-VMIC-2026-09-19.md](design/WORKPLAN-VMIC-2026-09-19.md) | **下書き**。B(driver)/ C(engine fake)/ D(導入 1 回)/ E(契約)の各コミットと RED→GREEN テスト、導入直後 1 分の確定手順 |
| 仮想マイク到達の再測(引き継ぎ検証) | [runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md](runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md) | 引き継ぎの「①完了」を覆した実測: 音量 -37.8 dB の罠(数値一致)、全二重読み手への到達 0%、入力専用読み手 ~90%、in-process 並行で `nmby` 拒否 |
| Commercial の sandbox(staging)束縛 | [design/COMMERCIAL-SANDBOX-BINDING-2026-09-17.md](design/COMMERCIAL-SANDBOX-BINDING-2026-09-17.md) | **superseded**。旧platform向けsandbox pairの提案(AP-96)。stagingはS37-U5のローカル専用staging authority、発売経路はDEC-45の専用課金で前提が消えた |
| 体験再設計の移行と完成判定 | [EXPERIENCE-REBUILD-PLAN.md](EXPERIENCE-REBUILD-PLAN.md) | draft。依存順、削除対象、検証、rollback |
| 話者分離の設計 | [DIARIZATION.md](DIARIZATION.md) | 実装済み分は SPECS S10 が正 |
| 製品横断の商用化方針 | [root Commercial Brief](../../docs/business/COMMERCIAL-BRIEF.md) | engine内の旧パスは転送のみ |
| 事業の主要数字(原価・売価・損益・法務閾値) | [root Business Numbers](../../docs/business/BUSINESS-NUMBERS.md) | 製品横断台帳。engineへ数字を複製しない |
| 製品横断のリリース判定 | [root Release Plan](../../docs/operations/RELEASE-PLAN.md) | engine固有の実装・検証だけを本repoで持つ |
| engine側の決済責務 | [BILLING.md](BILLING.md) | 発売経路の課金はroot [専用課金](../../billing/README.md)・[専用relay](../../billing/relay/README.md)(DEC-45)が正。engineの挙動はSPECS S38-U2・S37-U5・S37-A1・S39-U3b。kakigori-serverは移行元 |
| Personal共有ソースの抽出・差分同期 | [PERSONAL-SOURCE-SYNC.md](PERSONAL-SOURCE-SYNC.md) | 内部engineを正本とし、共有repoは履歴なしの派生物にする |
| 再開点とengine固有の検証gate | [HANDOVER.md](HANDOVER.md) | 現在地だけを読む。後半の履歴は必要時のみ |
| 着手候補と未完タスク | [TASKS.md](TASKS.md) | 仕様・検証gateを複製しない。過去記録は現行命令ではない |

## 現役の文書

| 文書 | 規模 | 役割 |
|---|---|---|
| [../AGENTS.md](../AGENTS.md) | 小 | **索引**。毎ターン自動で読まれる。規則1行+トリガー+リンクのみ |
| [PRINCIPLES.md](PRINCIPLES.md) | 中 | 不変条件 CORE-0〜CORE-8 の完全形。モード×レーン表 |
| [DESIGN-PRINCIPLES.md](DESIGN-PRINCIPLES.md) | 小 | 画面の原則 DP-1〜と検査(`designLint.test.ts`・`npm run lint:design`・目の検査) |
| [ANTIPATTERNS.md](ANTIPATTERNS.md) | 中 | 症状から引く事故ログ AP-01〜。撤廃した試行の理由 |
| [REQUIREMENTS.md](REQUIREMENTS.md) | 中 | engine要求(R番号)+受け入れ検証(V番号)。範囲は本文が正。engine内の**唯一の正** |
| [SPECS.md](SPECS.md) | 大 | 現行仕様⇔テスト対応表。仕様IDはコード・テストから参照される |
| [ARCHITECTURE.md](ARCHITECTURE.md) | 中 | レイテンシ予算・モデル選定・音声トポロジ |
| [DESIGN-UI-COCKPIT-V2.md](DESIGN-UI-COCKPIT-V2.md) | 大 | コクピットUIの構成・操作アクセス経路・未実装フェーズ |
| [DIARIZATION.md](DIARIZATION.md) | 中 | 話者分離の方式比較と設計(実装は S10、調整継続中) |
| [TASKS.md](TASKS.md) | 中 | 現役の着手候補と、状態未照合の過去記録を分離 |
| [HANDOVER.md](HANDOVER.md) | 中 | 引き継ぎ書。現在地・次の主題・既知問題 |
| [BILLING.md](BILLING.md) | 小 | engineの決済責務と専用課金(DEC-45)への入口。kakigori時代の記述は移行元節 |
| [TIP-NUDGE.md](TIP-NUDGE.md) | 小 | 投げ銭とおねだりのコンセプト(S70。文言は言語ごとの書き下ろし)。owner構想の言葉と約束 |
| [PERSONAL-SOURCE-SYNC.md](PERSONAL-SOURCE-SYNC.md) | 小 | Personal共有repoの抽出境界、同期、逆輸入、秘密分離 |
| `briefs/` 配下 | — | 実装指示書の保存先。着手対象は[TASKS](TASKS.md)から辿り、完了済み・旧方針の指示は再実行しない。[../plan.md](../plan.md)は旧計画。[T104](briefs/T104-first-launch-language-profile.md)は57言語方針の撤回により履歴参照のみ。その他は[T103](briefs/T103-shared-account-billing-surface.md)・[T102](briefs/T102-mid-meeting-topup-recovery.md)・[T81](briefs/T81-meeting-state-extraction.md)・[T80](briefs/T80-context-compression.md)・[T76監査指示](briefs/T76-spec-implementation-audit.md)・[T77](briefs/T77-stt-quality-handover.md)・[T107](briefs/T107-doc-truth-sync.md)(文書と実装の乖離解消)・[T112](briefs/T112-test-column-mechanization.md)(テスト列の機械化)から辿る。**完了済みwave(履歴参照)**: [T113 SSoT wave親](briefs/T113-ssot-refactor-wave.md)(T114〜T128: [T114](briefs/T114-audio-route-resync.md)・[T115](briefs/T115-mic-resolution-unify.md)・[T116](briefs/T116-swift-boundary-contract.md)・[T117](briefs/T117-sentence-end-ssot.md)・[T118](briefs/T118-provisional-multi-target.md)・[T119](briefs/T119-lang-set-from-catalog.md)・[T120](briefs/T120-force-resume-clock.md)・[T121](briefs/T121-credentials-ssot.md)・[T122](briefs/T122-purchase-resume-412.md)・[T123](briefs/T123-billing-reducer-rewire.md)・[T124](briefs/T124-renderer-resync.md)・[T125](briefs/T125-listen-live-lang.md)・[T126](briefs/T126-legacy-lang-fields.md)・[T127](briefs/T127-relay-wire-guard.md)・[T128](briefs/T128-minutes-lane-pin.md))、[T129 監査修正wave親](briefs/T129-audit-fix-wave.md)(T130〜T136: [T130](briefs/T130-whisper-rpath-fix.md)・[T131](briefs/T131-stt-retry-tap-resilience.md)・[T132](briefs/T132-speaker-embed-packaged-resolution.md)・[T133](briefs/T133-packaged-swiftc-closure.md)・[T134](briefs/T134-main-last-resort-hardening.md)・[T135](briefs/T135-relay-language-enum-core12.md)・[T136](briefs/T136-billing-client-audit-fixes.md))。2026-09-12以降の指示書: [T139](briefs/T139-flexible-pricing-expression.md)・[T140](briefs/T140-boost-stt-local-fixed.md)・[T141](briefs/T141-translate-quality-benchmark.md)・[T142](briefs/T142-pair-route-ui.md)・[T143 料金モデル切替](briefs/T143-pricing-model-switch.md)(T143はS70おねだりと番号衝突。[TASKS](TASKS.md)参照)・[T146](briefs/T146-minutes-studio-p1.md)・[T147](briefs/T147-minutes-studio-p1b-subtraction.md)・[T148](briefs/T148-app-calendar-recovery-and-color.md)・[T149](briefs/T149-meeting-switch-off.md)。現在の状態は[TASKS](TASKS.md)が正。T番号はbriefs/とTASKS.mdの両方で一意にする |
| `audits/` 配下 | — | engine内の独立監査。[コア機能の全体監査](audits/CORE-AUDIT-2026-09-24.md)(音声経路・逐次/同時通訳・議事録。所見と処置、残る実機E2Eと裁定事項)と[付録: 要件39件とテスト設計の対応表](audits/CORE-AUDIT-2026-09-24-REQUIREMENTS.md)/ [T146独立監査](audits/T146-ASTRA-AUDIT-2026-09-21.md)(議事録スタジオP1) |
| `runlogs/` 配下 | — | 実行・検証・監査の証跡。[Apple経路のOWNERコーパスrelease gate](runlogs/RUNLOG-LOCAL-CORPUS-APPLE-2026-09-20.md)・[12言語主張の実機確認(vi/id/zh-Hans→ja)](runlogs/RUNLOG-LANG12-VI-ID-ZH-2026-09-14.md)・[字幕翻訳ベンチ(Apple側実測)](runlogs/RUNLOG-TRANSLATE-BENCH-2026-09-12.md)・[Phase 9 composition root分割](runlogs/RUNLOG-PHASE9-COMPOSITION-ROOT-2026-09-06.md)・[Macスピーカー回り込みのAEC復旧](runlogs/RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05.md)・[Commercial / Personalリリース品質収束監査](runlogs/RUNLOG-RELEASE-QUALITY-AUDIT-2026-09-03.md)・[言語切替・再翻訳・発話表示のfocused監査](runlogs/RUNLOG-LANGUAGE-BACKFILL-VIEW-2026-09-03.md)・[長時間議事録の根拠性とモデル選定gate](runlogs/RUNLOG-MINUTES-QUALITY-2026-09-03.md)・[Kanary型ローカル字幕との性能差と再設計](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)・[Personal限定β共有](runlogs/RUNLOG-PERSONAL-BETA-SHARE-2026-09-04.md)・[Settings・表示言語・字幕表示の統合](runlogs/RUNLOG-SETTINGS-LANGUAGE-TRANSCRIPT-INTEGRATION-2026-09-04.md)・[字幕レールとsurface再構成](runlogs/RUNLOG-CAPTION-RAIL-UX-2026-09-03.md)・[speaker helper lifecycle](runlogs/RUNLOG-SPEAKER-EMBED-LIFECYCLE-2026-09-02.md)・[言語選択の独立性と会議中切替](runlogs/RUNLOG-LANGUAGE-INDEPENDENT-SELECTION-2026-09-02.md)・[process lifecycle / crash切分け](runlogs/RUNLOG-PROCESS-LIFECYCLE-2026-09-01.md)・[Commercial Keychain起動隔離](runlogs/RUNLOG-COMMERCIAL-KEYCHAIN-STARTUP-2026-08-31.md)・[Commercial未認証readiness監査](runlogs/RUNLOG-COMMERCIAL-UNAUTH-READINESS-2026-08-31.md)・[2026-08-30リリース監査+S52修正wave](runlogs/RUNLOG-AUDIT-2026-08-30-RELEASE.md)・[Commercial packaged config監査](runlogs/RUNLOG-COMMERCIAL-PACKAGED-CONFIG-2026-08-30.md)・[RUNLOG T99](runlogs/RUNLOG-T99.md)・[RUNLOG T98](runlogs/RUNLOG-T98.md)・[RUNLOG T97](runlogs/RUNLOG-T97.md)・[T76監査結果](runlogs/T76-audit-result.md)・[T79](runlogs/T79-test-column-audit.md)・[キー取得・競合解除](runlogs/RUNLOG-HOTKEY-CLAIM-2026-09-08.md)・[字幕復元の4回実装記録](runlogs/RUNLOG-EXPERIENCE-TRANSCRIPT-2026-09-14.md)・[Boost状態機械の網羅探索](runlogs/RUNLOG-BOOST-EXPLORER-2026-09-17.md)・[2026-09-15実機3件の修正](runlogs/RUNLOG-NOTE-LIFECYCLE-2026-09-15.md)・[停止後の議事録が未完了になる経路(AP-105)](runlogs/RUNLOG-MINUTES-FINALIZATION-2026-09-20.md)・[設定と違う言語の発話と並走言語の実測(AP-109)](runlogs/RUNLOG-DUAL-LOCALE-STT-2026-09-23.md)・[テスト・スクリプトの型検査拡大](runlogs/RUNLOG-TYPECHECK-TESTS-2026-09-24.md)から辿る |
| `codex/` 配下 | — | **廃止**(2026-08-24、内容ベース再編)。[対応表stub](codex/README.md)だけを残す |

## 読む順(実装者向け)

1. [PRINCIPLES.md](PRINCIPLES.md) — 該当する CORE だけ。**実装前に必ず**
2. 指示書に書かれた [SPECS.md](SPECS.md) の該当章だけ
3. 詰まったら [ANTIPATTERNS.md](ANTIPATTERNS.md) の症状インデックス

**全部読む必要はない。** 各文書は冒頭3行に「役割 / 更新条件 / 読み方」を持つので、
自分に関係するかを最初に判断できる。

## 仕様IDの規約

- **S番号は永久に変えない。** コード・テストの多数のファイルから参照される(件数は`specsTestColumn.test.ts`が機械照合する)
- 章の並べ替えは自由。**IDと章の対応は固定しない**(ID は歴史的な採番、章はレーン別)
- 廃止した仕様は SPECS から削除し、[archive/SPECS-retired.md](archive/SPECS-retired.md) へ
  ID と1行の理由だけ残す。全文は git 履歴にある
- 番号の再利用は禁止(過去に ID 衝突による改番が2回発生している)

## アーカイブ

`docs/archive/` と下表の旧パス文書(`../plan.md`・superseded stub)は**役割を終えた文書**。現行の振る舞いの根拠にしない。
実装が生きている内容は PRINCIPLES / SPECS / ANTIPATTERNS へ吸収済み。

| 文書 | 役割終了の理由 |
|---|---|
| [archive/DESIGN-AUDIO-ENGINE-V4.md](archive/DESIGN-AUDIO-ENGINE-V4.md) | W1〜W4 実装完了。原則は [CORE-2](PRINCIPLES.md#core-2) へ |
| [archive/DESIGN-THREE-AGENTS-V9.md](archive/DESIGN-THREE-AGENTS-V9.md) | S17 として実装完了 |
| [archive/DESIGN-SENDSIDE-V8.md](archive/DESIGN-SENDSIDE-V8.md) | 送信側 EpiAgent 準拠。S17 に吸収 |
| [archive/DESIGN-LOG-ARBITER-S19.md](archive/DESIGN-LOG-ARBITER-S19.md) | S19 として実装完了 |
| [archive/DESIGN-LOCAL-STACK.md](archive/DESIGN-LOCAL-STACK.md) | Qwen/Kokoro 前提。S30 で全面撤廃(理由は [ANTIPATTERNS](ANTIPATTERNS.md#撤廃した試行なぜやめたか)) |
| [archive/SPECS-retired.md](archive/SPECS-retired.md) | 廃止された仕様IDの一覧 |
| [../plan.md](../plan.md) | 旧Language Settings V2実装計画(deprecated)。REQUIREMENTS V15の行一覧の出典としてだけ参照。残件は[HANDOVER](HANDOVER.md)から辿る |
| [COMMERCIAL-BRIEF.md](COMMERCIAL-BRIEF.md) / [BUSINESS-NUMBERS.md](BUSINESS-NUMBERS.md) / [RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md) | 旧パスのsuperseded stub。root正本(商用化方針・事業数字・Release Plan)へ転送するだけ |
| [archive/notes-for-docs-thread-S32.md](archive/notes-for-docs-thread-S32.md) | S32/S33の要求・索引改訂入力。R25/ARCHITECTUREへ反映済み |
| [archive/product/COMMERCIAL-BRIEF-2026-08-09.md](archive/product/COMMERCIAL-BRIEF-2026-08-09.md) | root移管前の商用化相談メモ全文 |
| [archive/product/BUSINESS-NUMBERS-2026-08-18.md](archive/product/BUSINESS-NUMBERS-2026-08-18.md) | root移管時点の事業数字台帳全文 |
| [archive/product/RELEASE-CHECKLIST-2026-08-18.md](archive/product/RELEASE-CHECKLIST-2026-08-18.md) | root移管時点のリリースチェックリスト全文 |
| `archive/briefs/` | 完了済みの実装指示書(旧`archive/codex/`。2026-08-24再編) |
| `archive/runlogs/` | 完了タスクの実装・検証ノート(T61/T62-notes) |
| `archive/reviews/` | 過去のレビュー記録 |

## 秘匿・追跡外の資料

知財/FTO、弁理士相談、第三者UI参考画像の実体はengineからroot `confidential/`へ移動した。
所在と取扱規律の唯一の入口は
[root秘匿資料索引](../../confidential/README.md)。engineへ実体や第二索引を戻さない。

## 新しい文書を作る前に

**まず既存のオーナー文書に足せないかを検討する。** 文書が増えるほど、どこに書いたか・
どこを読むべきかが分からなくなる(これが 2026-08-11 のドキュメント再設計の動機)。

新規作成が正当なのは次の場合だけ:
- 単一の設計判断に長い論証が必要で、SPECS の1行に収まらない(→ 実装完了後に archive へ)
- 既存文書のオーナー範囲がどれにも当てはまらない新しい情報種別

