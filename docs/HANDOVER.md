# 引き継ぎ書(2026-09-05現在地)

前任(Claude=PM)から後任への引き継ぎ。**最初に読む1枚**。
規則そのものは [AGENTS.md](../CLAUDE.md) → [PRINCIPLES.md](PRINCIPLES.md) にあるので、
ここには**「いま何が終わっていて、何が終わっていないか」だけ**を書く。
数値(テスト件数・IPC本数・AP番号範囲)はここに書かない。古くなった数値が5箇所同時に残った実績があるため、
件数は各runlogと `npm run check:docs` の出力を正とする。

日付付きの完了報告はこの文書に積まない。完了したものは §4 の1行要約と `docs/runlogs/` に置く。

## 0. 現在地(30秒)

| | |
|---|---|
| 主軸ブランチ | **`master`**(2026-08-24移行)。作業はmasterから短命branchを切り、PRで戻す。root=`master`、server=`main` |
| 直近の完了 | S61 端末内標準+会議単位Boost(09-03)/ S62 Apple SpeechAnalyzer端末内STT(09-04)/ Personal β候補と共有用source export境界(09-04)/ S64 WebRTC AEC3によるスピーカー回り込み抑止(09-05)。証跡は [runlogs/](README.md#現役の文書) の各RUNLOG |
| テストの正 | 直近のfull greenと環境別失敗の内訳は [Personal β共有runlog](runlogs/RUNLOG-PERSONAL-BETA-SHARE-2026-09-04.md)。Phase 8 exact-20台帳は `test-results/language-v2/phase8-evidence.json`(16 PASS / 06・07b・08=`blocked_external` / 09=fail) |
| 改善branch | `codex/meeting-runtime-rebuild`（root/engine）。取消と旧処理の遅着、翻訳失敗の原文自動送話停止を実装・単体検証済み。実コーパスの翻訳遅延はRED、議事録の撤回追従は実Apple FMで反例あり。[改善記録](../../docs/audits/CONVERGENCE-DIAGNOSIS-2026-09-05.md#8-2026-09-10-実装着手) |
| **次の主題** | ①Personal β配布のship blocker(署名・公証・clean Mac導入。Developer ID証明書は2026-09-05確認で取得済み、notarytool資格情報だけowner)②S64の本人同時発話・S62の実会議corpus/60分soakの実機gate ③Phase 9受け入れの残り1件=production相当smoke(LE2E-13/14相当、`npm run test:e2e`)の実走(2026-09-06はdev appが8299を保持し未実走) |
| Codex並行作業 | mainツリー(`engine/`)はCodexが編集中のことがある。`git status`で他人のdirtyを確認し、文書変更は `.worktrees/<topic>` で行う(root AGENTS.md の規則) |
| 製品裁定の正 | 端末内=標準/Boost=会議単位(root PRODUCT-SPEC P-12)、料金=Free/Personal/Pro(root DEC-31。活線化は保留)、録音=既定OFF(S47)、言語=Core 12(DEC-20)、NinjaMic ID=`com.takutsuzuki.ninjamic`(DEC-01) |

## 1. 未完のgate(engine側で本当に閉じていないもの)

| gate | 現在地 | 誰が閉じるか |
|---|---|---|
| Personal β配布の署名・公証・staple・clean Mac導入 | 09-04時点はDeveloper ID identity 0件で配布HOLD([runlog](runlogs/RUNLOG-PERSONAL-BETA-SHARE-2026-09-04.md#配布hold))。09-05確認でApplication/Installer証明書はKeychainに存在。notarytool profileは未登録 | owner(notarytool資格情報)→**engine(署名・公証・stapleの実走、clean Mac導入)** |
| NinjaMic署名済みpkg | unsigned-preflight固定。S52-9が受け入れ口。証明書は取得済み | drivers+engine(release pipeline実走) |
| Live議事録の有用性 | 相づちの論点化・原文羅列を廃止する旧コード整理、議題再訪、未要約状態、出典展開、未決の決定化・架空期限等を修正。実Apple FMの模擬会議とPersonal実UI、両版compileを確認。長時間/全言語の意味品質を保証するものではない。正本=[品質記録](runlogs/RUNLOG-MINUTES-QUALITY-2026-09-03.md) | source検証済み・packageはS63待ち |
| S63 OWNER端末での実コーパスgate | 9/3に実コーパス2 scenario PASS済み。9/10に失われたworktree参照を通常rootへ復旧。設定は`../.local-audio-corpus/owner-release.env`、`source`してgate実行。最新2回は全digest一致・欠落0、double-talkの翻訳遅延18.0/18.6秒が上限15秒を超えてRED。インストール更新は未実施。正本=[コーパス復旧記録](../../docs/audits/LOCAL-AUDIO-CORPUS-2026-09-03.md) | engine(設定復旧済み・翻訳遅延RED) |
| S64 実スピーカー+本人同時発話 | 9/8再発を修正し同一音声replayで改善。更新package・長時間/同時発話は未検証 = [runlog](runlogs/RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05.md) | engine(実機) |
| S62 実会議corpus blind比較・60分×2 lane soak・signed artifact初回TCC | 日英5 fixtureまで。未評価localeへ外挿しない = [runlog](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md) | engine(実機) |
| Phase 8 LE2E-06 | NinjaMic未導入の別物理Macが必要(現MacではNinjaMic実在のため再現不能) | 外部環境 |
| Phase 8 LE2E-07b / 08 | staging側の前提は解消済み。正規Googleログインでのtest account作成とzero-balance accountの正規admin作成が人の操作 | **owner** |
| Phase 8 LE2E-09 | phrase-boundary / PCM gap 0 / old callback 0 を一意観測するtelemetry契約が未裁定 | **owner裁定** |
| TCC revoke/regrant、real-cloud network chaos、Kimi外部レビュー | 未取得 | owner(TCC操作)+engine |
| Phase 9 E2E再走 | 分割自体は完了(S65、`feat/phase9-composition-root` 3 commit)。`npm run test:e2e`(V1/V2/V5/V8/V11)は8299を握るdev appがあると`debug API is already running`で起動できず未実走。`test:listen`・`npm run build`はPASS | engine(dev appを止めた端末で1回) |
| P10-5 追い掛け文字起こし / P10-7 NinjaMic 3層診断 | 契約(時間幅・dedupe・順序 / state union・copy)が未裁定。裁定前に実装しない | **owner裁定** |
| S33-4b `out=8/played=0` 1回観察 | 未切り分け。ログはgitignore配下(`data/e2e-logs/2026-08-15-v11-flake-watch/`) | engine(要再現) |
| T58 FlowMonitor `playback-stalled` 誤発火 | 未着手。[TASKS.md](TASKS.md) が正 | engine(実地データ待ち) |
| S35-7 SQLite派生索引 | FTS5検索を作るときに。真実はJSONLのまま | 着手しない |

閉じたgate(2026-09-06): Boost不可理由のUI常時表示と失敗訳の可視化+再試行導線は[S66](SPECS.md)として実装済み(branch `feat/boost-reason-and-retry`)。実画面の証跡は[RUNLOG-S66](runlogs/RUNLOG-S66-BOOST-REASON-RETRY-2026-09-06.md)。

閉じたgate(2026-09-06): server 0093追従3件=保留中`held_sen`の分離表示[S38-10](SPECS.md)/ AsyncAPI `degraded`の入場後blocker化[S66-3](SPECS.md)/ stop時のdelivery challenge drain[S39-11](SPECS.md)(branch `feat/held-sen-and-stop-flush`)。証跡と未実施の実機手順は[RUNLOG-S38-HELD-SEN](runlogs/RUNLOG-S38-HELD-SEN-2026-09-06.md)。

## 2. ユーザー(owner)待ち — 催促しない

1. notarytool 資格情報のKeychain profile登録(root OWNER-TODO O-6。証明書自体は取得済み)
2. LE2E-07b/08 の正規 staging account 作成(上表)
3. LE2E-09 telemetry契約、P10-5、P10-7 の裁定(上表)
4. 対応OSの製品方針: 実装は既に`mac.minimumSystemVersion=26.0`(S52-10)でmacOS 15以前を切っている。これをLP・利用規約・配布説明で「macOS 26以上のみ」と明文化してよいか(旧OS対応を将来約束しない判断)
5. β文面の専門家確認、招待者2〜5名の計画(root OWNER-TODO B-7 / B-9)

## 3. 分業と作法

- **Claude = PM**(仕様・タスク分解・レビュー・E2E受け入れ・統合)/ **Codex CLI = 実装者**。
  指示書には **対象ファイル / 仕様ID / 関連CORE / 関連AP / 受け入れ条件** を必ず書く。
- **採番は2系統を両方確認する**: 仕様ID(S番号)は [SPECS.md](SPECS.md) と未マージbranch、
  タスクID(T番号)は `docs/briefs/` と [TASKS.md](TASKS.md) の**両方**。並行セッションで同番号が
  別内容に付いた事故が繰り返し起きている(S33/S34、T132/T133)。採番したら早めにコミットする。
- **共有ワークツリー**: `git add -A` を使わない(他セッションの作業中ファイルを巻き込む)。
  ファイルを明示して add する。dirtyなmainツリーへ stash/reset/checkout をしない。
- **E2Eがmainツリーで走っている間はmainツリーを編集しない**(viteのHMRが実行中のrendererを
  reloadし他セッションのE2Eを落とす)。E2Eはworktreeから回すとこのclassを回避できる。
- 文書変更後は `npm run check:docs`。見出しを1つ改名するとAGENTS→PRINCIPLES→ANTIPATTERNS→SPECSの
  リンク連鎖が黙って切れる。
- **「N箇所ある」と数えたら数え方を疑う**。`promisify(execFile)` は `spawn(` のgrepから漏れる。
  import元から数える / 呼び出し側まで見る / 一覧は実物への入口であって代わりではない。
- 安全機構のテストは、一度手で壊して落ちることを確認してから「守っている」と書く(変異注入)。
- 仕様をretireしたら、それを根拠にしていたテストも見る。「残したテストが何を守っているか
  言い直せなければ消す」。

## 4. 環境の罠

- Homebrewが**x86_64(Rosetta)**。ML系は `vendor/` の arm64+Metal ビルドを使う。
- Swiftヘルパーは mtime で自動リビルド。`vendor/bin/` が古いと起動時に swiftc が走る(配布版は
  T133で実行時compileを封鎖済み)。
- APIキーは**mainプロセスのみ**。rendererへ渡さない。会話に貼られたkey/tokenをコピー・再掲・文書化しない。
- **BlackHole は「同梱しない」が「使わせない」ではない**(S30-14改)。GPL-3.0頒布リスクを避けて
  当方は配らないが、利用者が自分で入れた端末では非常口として動く。削除にはsudoが要るので
  エージェントは実行せずユーザーに渡す。
- Parallels DesktopはVM 0台・Standard licenseではCLI作成不可。LE2E-06はNinjaMic未導入の別物理Macで。
- 注入E2Eは `JIDO_E2E_MIC=off`+debug listen-start必須(実マイク/タップ混入=クロック二重計上。S9-7 v3)。

## 5. 履歴(1行ずつ。詳細はSPECS・runlogs・git履歴)

| 時期 | 何が終わったか | 正本 |
|---|---|---|
| 2026-08-14 | S32 クラウドSTT主経路(OpenAI Realtime transcription)+whisper縮退。旧Apple STT(stt-apple)撤去 | SPECS S32 / R25 |
| 2026-08-15 | S33 主題A「main=プロセスとデバイスの単一所有者、renderer=表示と入力だけ」完了(4cのCSP `blob:` 撤去まで) | SPECS S33 / PRINCIPLES CORE-1 |
| 2026-08-16 | S35 会議データ永続化v2(segments.jsonl+3ch録音+保持ポリシー)全Phase完了 | SPECS S35 |
| 2026-08-17〜18 | CORE-6(性能最優先)確立、server設計へ反映。T97〜T99でedition分離・認証/同意/残量/pack UI・relay/fail-open実装 | PRINCIPLES CORE-6 / [BILLING.md](BILLING.md) |
| 2026-08-23 | S42〜S46 品質修正(訳文消失・結合上限・速報訳・ch別分離・同一言語=議事録モード)。Language V2 Phase 8 ledger 16/20 | SPECS S42〜S46 / root RUNLOG-LANGUAGE-V2 |
| 2026-08-24 | S47 録音の明示オプトイン。master主軸化(PR #2)。`docs/codex/`廃止→`briefs/`+`runlogs/`。staging最新化 | SPECS S47 / root DOCUMENT-MIGRATION |
| 2026-08-29〜30 | ブラインド監査→T129修正wave(T130〜T135)。SSoT wave T113〜T128統合 | [briefs/](README.md#現役の文書) / runlogs/RUNLOG-AUDIT-2026-08-30-RELEASE |
| 2026-08-31〜09-02 | Commercial Keychain起動隔離(S55)、process lifecycle記録、言語選択の独立性、speaker helper lifecycle | 各runlog |
| 2026-09-03 | S61 端末内標準+会議単位Boost、caption rail、設定UX監査 | SPECS S61 / root PRODUCT-SPEC P-12 |
| 2026-09-04 | S62 Apple SpeechAnalyzer端末内STT(Whisperへfail-open)。Personal β候補・source export境界 | SPECS S62 / [PERSONAL-SOURCE-SYNC](PERSONAL-SOURCE-SYNC.md) |
| 2026-09-05 | S64 WebRTC AEC3(system tap=far-end)。S55を全editionへ拡張 | SPECS S64 / runlogs/RUNLOG-SPEAKER-ECHO-RECOVERY |
| 2026-09-05 | S49-4 cloud議事録モデル選定gate(`minutesQualityGate`+`eval:minutes-models`)。WIP `codex/personal-polish-integration`の残りはmaster別経路で解決済みのため不採用 | SPECS S49-4 / runlogs/RUNLOG-MINUTES-QUALITY-2026-09-03 |
| 2026-09-06 | S65 Phase 9 composition root分割(index.ts 2,599→200行。UiIpcRegistry/BillingRuntime/AudioRuntime/compositionState、move-only 3 commit、IPC oracle test) | SPECS S65 / [RUNLOG-PHASE9](runlogs/RUNLOG-PHASE9-COMPOSITION-ROOT-2026-09-06.md) |
| 2026-09-06 | S17-1 `StreamingResampler` carry保持を本番クラス抽出+swiftc harnessで検証(欠陥なし。変異注入で検出力確認) | SPECS S17-1 / `tests/streamingResampler.test.ts` |
| 2026-09-05 | S63 OWNER同意済みローカル音声回帰gate(R27/CORE-8/AP-67。公開CI=synthetic、OWNER端末=`gate:local-corpus`) | SPECS S63 / root SECURITY-PRIVACY §4.4 / root LOCAL-AUDIO-CORPUS監査 |

決済トラックのengine側責務と server 契約版(openapi 0.5.0 / asyncapi 0.4.0 / openapi-llm 1.3.0)は
[BILLING.md](BILLING.md) と root [互換性表](../../docs/contracts/COMPATIBILITY.md) を正とし、ここに複製しない。

## 6. コマンド

[AGENTS.md「コマンド」](../CLAUDE.md#コマンド) が正(ここに複製しない)。


### 2026-09-10 OWNERローカル利用と統合

OWNERの追加依頼により、corpus RED・議事録の既知限界を維持したまま、このMac用Personal appを生成した。配布gateは変更せず、通常のcompile→preflight→package→ad-hoc署名→entitlements検査を個別実行した。追加のBoost初期判定はS66を参照。起動時のLocal provider二重初期化を削除し、利用可否を先に表示する。全体240 files / 2,208 PASS / 4 skip、型検査、両edition compile/preflight、CommercialのHeader/入場16 testsがPASS。生成物・起動・統合・追加監査の最終状態はroot [収束診断](../../docs/audits/CONVERGENCE-DIAGNOSIS-2026-09-05.md)に記録する。
