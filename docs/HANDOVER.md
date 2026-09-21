# 引き継ぎ書(2026-09-11現在地)

前任(Claude=PM)から後任への引き継ぎ。**最初に読む1枚**。
規則そのものは [AGENTS.md](../CLAUDE.md) → [PRINCIPLES.md](PRINCIPLES.md) にあるので、
ここには**「いま何が終わっていて、何が終わっていないか」だけ**を書く。
数値(テスト件数・IPC本数・AP番号範囲)はここに書かない。古くなった数値が5箇所同時に残った実績があるため、
件数は各runlogと `npm run check:docs` の出力を正とする。

日付付きの完了報告はこの文書に積まない。完了したものは §4 の1行要約と `docs/runlogs/` に置く。

- 2026-09-21 (15): **T148(専用カレンダーの作り直し・専用色)統合、パワーアップ内容の整合(root pricing owner-14 暫定 = 議事録スタジオを含む)、A3(出席者取り込み)と復活を配布ビルドで実走**。残 = Commercial 配布パッケージ(owner の authority 入力)、主催者の参加者混入(Minor)、確定シートの実画面検査。PR: engine `claude/calendar-sync` → master、root `claude/minutes-studio-pricing` → master。
- 2026-09-21 (14): **監査 2 系統(Astra / Claude 系)→ T147 引き算と是正 → 配布ビルド実機**。状態を confirmedAt + linkedEvent の 2 事実に縮約(NoteRecord 5 状態と revision/inputHash を削除)、予定は `{eventId, calendarId}` で所有(題名一致の採用を廃止)、ノート単位の直列キュー、許可ダイアログは request-access だけ、確定要求から entitled/calendarId を削除。**AP-106**(Hardened Runtime の helper に calendars entitlement 不在)を配布ビルドで検出・修正。Personal 配布ビルドで停止→暫定→確定→再停止→書き込み先変更→削除を実走 OK、Commercial は compile 起動で OK。runlog §3b。branch `claude/calendar-sync`。
- 2026-09-21 (13): **議事録スタジオ P1 を Codex 5 並列で実装し統合**(T146 / S74-0〜5)。開始時のカレンダー読み込み→関係先照合→会議 1 回分の brief 合成(非同期・ノート guard)、minutes.json(状態機械+構造化議事録、1 回の生成から)、書き込み先カレンダー選択(helper `calendars`/`calendarId`)、deep link(`jido://`+loopback 47831、URL 欄は `jido://`)、entitlement(月額パワーアップ、暫定)。全 unit 338 files 緑・build 緑。Packet 3(確定シート: 既存予定に紐付け / 新規 / 紐付けない、失敗は editing へ終端)も統合済み。**残 = owner 実機受け入れ A1〜A9**([runlog](runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md) §3)。次の主題 = P2(エディタと注釈)。
- 2026-09-21 (12): **議事録スタジオの設計を owner 裁定で確定**([MINUTES-STUDIO](design/MINUTES-STUDIO-2026-09-21.md))。確認は議事録生成時、専用エディタで注釈、確定→紐付け or 新規予定、Notes 型ビューアー、両カレンダーからの deep link、月額パワーアップに包含(暫定)。停止時の自動書き込みは**暫定版として残す**(S73-1 v2 / S73-3 v2: 題名の自動借用を外し「(未確定)」印。確定で同じ予定を更新)。次 = P1(状態機械・minutes.json・確定シート・カレンダー選択・deep link・entitlement gate)。
- 2026-09-21 (11): **会議ノートを macOS カレンダーへ残す(S73 / R28 / T145)を実装**(owner 企画「議事録をカレンダーの予定に紐付けて検索できるように」)。EventKit helper `calendar-apple`(短命・系譜管理)、アプリ所有「自動通訳くん」カレンダーへの冪等 upsert(既存予定は題名を借りるだけで変更しない=漏洩を構造で塞ぐ)、設定「会議をカレンダーに残す」(既定 OFF、ON の操作に OS 許可要求)、履歴削除で予定も片付け。設計=[design/CALENDAR-SYNC](design/CALENDAR-SYNC-2026-09-21.md)。**残 = owner 実機受け入れ(design §7)**: 許可ダイアログ、Calendar.app の検索がメモ本文に一致すること、再開→停止で予定が増えないこと。branch `claude/calendar-sync`(worktree `.worktrees/calendar-sync`)。
- 2026-09-20 (10): **同時通訳スイッチ「押せるのに切り替わらない」= [AP-103](ANTIPATTERNS.md) / [S66-10](SPECS.md)**(ゲート結果を常時公開しスイッチ無効化+理由文+「相手の言語を選ぶ」)。**Astra 実装レビューの Route P1 4 件 = [AP-104](ANTIPATTERNS.md) / S6-8(v9)**(成立後の観測期限・保持者の残留・release 済み再利用・復元失敗後の dispose)。監査 3 件の要点と未解消一覧は [runlog §9](runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md)。同日夕: Swift `hold` 実物テスト(`audioSetupHold.test.ts`)、SIGKILL 後 set の猶予(T54)、押下後失敗の注釈(retryable)、実画面 E2E `test:e2e:simul-guard`、drivers 0.1.8/build 9(runlog §10–§11)まで完了。0.1.8 は実機導入・導入後確認済(資格 0/0/0、実 hold 4/4、harness ok、逐次 E2E 3/3)。**残**: Astra P2-9/P2-10、`toPublicStatusNotice` の意味喪失。
- 2026-09-17 (9): **実地報告 3 件を是正**。① 同時通訳の起動失敗が Boost 全体を落としていた(Personal は relay が無いので必ず落ちる。[AP-99](ANTIPATTERNS.md) / [S66-9](SPECS.md))② 発言ログの前後関係を確定順・未確定末尾へ、音声クロックの遅れを有界に補正([S1-13(v2)](SPECS.md))③ 顧客向けの文から内部話者 ID(`S?` 等)を排除([S5-3](SPECS.md))。
- 2026-09-17 (8): **議事録 lane の再試行枯渇を終端**([S66-8](SPECS.md))。2/5/15 秒の再試行を使い切っても「再確認しています」のままだった(AP-94 の follow-up として OPEN だった項目)。枯渇を事実にし、表示と回復操作を「再接続」へ落とす。
- 2026-09-17 (7): **音声経路の棚卸し**: speak/live と会議ライフサイクルの状態・事実・効果を file:line で洗い出し、「終端を誰も持たない箱」8 クラスを特定([境界分析](design/AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md))。`npm run explore:audio` + `tests/audioEffectCatalog.test.ts` で継ぎ目の件数を固定(X1=34+6、X2=14、X3=3/通知なし 0、X6=7)。調停器形への移行は 5 段・約 10〜12.5 人日の見積り。
- 2026-09-17 (6): **検出器をコア機能(背骨)へ**: 文字が出るか(`exploreRuntime`)と音が出るか(`exploreSpeakCore`)を直接検査し、実装を読んだ枝刈り(P1〜P5)で 6 構成 170 状態・違反 0。変異(hold 解除を潰す)で背骨が落ちることも確認。音声側は端末内/クラウド双方で逐次通訳の音が仮想マイクへ出ること、5 往復の移行、barge-in 直後の発話まで緑(未決 3 件は全て試験台側の前提違いだった。runlog §6.4)。[runlog §6](runlogs/RUNLOG-BOOST-EXPLORER-2026-09-17.md)
- 2026-09-17 (5): **検出器を port の内側へ**: 本物の listen を使う実行時網羅探索 `tests/boost/exploreRuntime.test.ts`(command×環境×時間の全分岐)で **AP-98**(lane の変化が調停へ届かず表示が腐る)を検出・修正。`design-check` に表示 action↔renderer command の配線規則を追加。`npm run check:state-machines` と保存済み workflow `state-machine-check` に登録。
- 2026-09-17 (4): **ハイブリッド検出器**(owner 指示): 実 reconciler を保留 port で駆動し全分岐を列挙する探索器 `scripts/boost-explore.ts`(depth 4 回帰 `tests/boost/explore.test.ts`)+ 書き手カタログ `scripts/boost-port-catalog.ts` + AI 読解([runlog](runlogs/RUNLOG-BOOST-EXPLORER-2026-09-17.md))。初回で Commercial starting の期限欠落を検出・修正。
- 2026-09-17 (3): **AP-97 実地不具合**(会議中の Boost ON が「利用できません・サポートへ」に固定)。Personal の session 確立を lane 事実の settle 待ちへ、recovery/表示/理由ボタン/再要求/調停器の in-flight 記録順を是正([S66-6](SPECS.md))。**監査で残った理由**: fake port が実 port の非同期な結果集合を覆っていなかった → owner 指示の「分岐列挙×AI 読解」検出器へ。
- 2026-09-17 (2): **発言ログ単独の書き出し(S5-2)** を発言ログペイン「…」に追加。**Commercial staging は構造的に実行不能**と判明(Commercial クライアントは本番 authority にしか束縛できない。AP-96)。smoke は本番 authority を拒否するよう変更し、sandbox pair の設計を [COMMERCIAL-SANDBOX-BINDING](design/COMMERCIAL-SANDBOX-BINDING-2026-09-17.md) として owner 裁定へ。Personal 配布 build は Developer ID 署名で `/Applications` へ導入済み(公証は O-6 待ち)。
- 2026-09-17: **Boost/クラウド軸を調停型状態機械へ置き換え**(設計=[BOOST-RECONCILER](design/BOOST-RECONCILER-2026-09-17.md)、root 状態モデル §10 の実装形態)。`src/main/boost/`(型・導出・調停)+ `runtime/BoostRuntime.ts`(port 接続)。BillingRuntime 1,200→355 行。要件 R1〜R15 に検査 ID、`tests/boost/`(表駆動・property 乱数 500 列・fence)、`tests/scenario/`(B3〜B8、旧実装との差分検査 60 列)、`scripts/test-mutation-triage.mjs`(変異選別)、`scripts/design-check.mjs`(図の到達性・実体・要件↔検査)。**残**: Commercial は fake port の property のみ(staging 実測待ち)、議事録だけの縮退の有界回数超過(recovery after_user_action)は未表現 [OPEN]。
- 2026-09-16 (5): **Commercial 8 件を是正**(C-1 relay 再入場、C-2/C-3 縮退の終端と再試行方針、C-4 理由写像、C-6 recovery_pending、C-7 有界 fetch、C-8 再開意図、C-9 logout 再試行)+ owner の recovery 不変条件。**残**: C-5(root 監査文書 open)、owner 実機の M 項目(B5/B9/S5/S7)、staging での Commercial 実測。
- 2026-09-16 (4): **S6-14 経路ヘルスの盲点を修正=AP-95**(`audio-setup input-readers`、入力側の読み手だけを数える。実機 3 状況で確定)。scenario テスト土台 `tests/scenario/`(組み上げ状態機械+fake port、6 変異で RED 確認)。
- 2026-09-16 (3): **全状態機械の配線監査=AP-94**(記録=[root STATE-MACHINE-AUDIT](../../docs/audits/STATE-MACHINE-AUDIT-2026-09-16.md))。6領域30件、Personal に効く13件を是正(設定保存で Boost 会議が縮退、Keychain 再試行後の誤判定、live 言語切替 drain の永久待ち、hold の持ち越し、retry_required の脱出不能 等)。**残**: Commercial 9件(root 監査文書の提案付き)、S6-14 経路ヘルスが live 中に自分の書き込みで常に OK になる件(owner の「同時通訳の音が届かない」の説明候補、実測待ち)。**検証は typecheck のみ**: `npm test`・配布 build・導入は owner の合図待ち。
- 2026-09-16 (2): **Boost解除→停止後にクラウドボタンが押せない=AP-93**。停止復帰が`checking`を公開したまま再判定していなかった。`restoreDefaultProcessingMode`末尾で`refreshBoostEntry()`。OWNER指示: この後、クラウド/Boost・会議・通訳・言語・資格情報の**全状態機械を網羅的に精査**する(繋がるべき経路の欠落・終端しないbusy)。
- 2026-09-16: **APIキー保存失敗+パスワード要求連発を根治=AP-92**。Personal localの署名をad-hocから安定Developer ID(keychainにあれば自動、`JIDO_PERSONAL_CODESIGN_IDENTITY`で上書き)へ。Keychain ACLの「常に許可」がbuild間で生きる。credential workerの期限5秒→120秒(許可ダイアログ中に殺さない)。2026-09-15の「残」1件目はこれで閉じた。初回起動のダイアログは**「常に許可」**を選ぶこと(「許可」だと次のprocessでまた出る)。
- 2026-09-15: **OWNER実機3件を修正して配布buildへ導入**(記録=[RUNLOG-NOTE-LIFECYCLE](runlogs/RUNLOG-NOTE-LIFECYCLE-2026-09-15.md))。(1) Finder起動でAPIキー保存が必ず失敗=AP-87(lsofのlocale逃がし、両edition共通`credentialWorkerParent.ts`)。(2) 開始で本体がDock/Cmd+Tabごと消える=AP-88(`setVisibleOnAllWorkspaces`の`skipTransformProcessType`)。(3) **S72 ノート**: 停止→開始は同じノートを再開(派生物は停止ごとに更新)、「新しいノート」で明示的に閉じる、再起動後は新規。S43-3/S43-5はv2。UIは停止中「● 再開」+「新しいノート」。**残**: ad-hoc署名では毎buildの初回保存でKeychain ACLダイアログ(5秒期限)が出る(Developer ID署名で解消)/ NinjaMic `--multi 3/4`の1回不連続(driver PR #3 merge判断待ち)/ 実音声でのstop→resume検証。
- 2026-09-14 (2): **おねだり(S70)を独立エンジン onedari へ切り出し**(owner: 任意製品に入れる・図鑑で状態管理・文字起こしくんでも同じおねだり)。新 repo `/Users/taku/onedari`(単一 npm package、`onedari` / `onedari/react` / `onedari/catalog`、AGENTS.md 階層+ESLint+dependency-cruiser+knip+生成 `CATALOG.md`=図鑑、`npm run check` 緑 26 テスト)。設計は Astra 2 周の壁打ち(onedari `docs/reports/2026-09-14-astra-consult.md`)。engine は `tipNudge.ts / tipNudgeCopy.ts / tipNudgeStore.ts / TipNudge.tsx` を削除し `src/renderer/src/onedari/{host,Visuals}` + `App.tsx` の `useOnedari` に置換、E2E 3 本(pricingWalkthrough/designLint/tipGameDemo)実機緑。owner 同日追加(実装済み): 払った/断った分岐(`accept`/`decline`)、既払い間隔 3〜7 日の乱数(`Schedule` データ)、収集台帳 `collected`+`collection()`。**残**: (a) engine CI の `npm ci` は private git 依存のため owner の `ONEDARI_READ_TOKEN`(root OWNER-TODO O-39)まで赤、(b) 分岐込み 1000 本の企画・執筆=別スレッド(onedari `docs/AUTHORING.md`)、(c) 利用者向け図鑑画面、(d) 投げ銭完了→`nudge.paid()` の接続(launch-gated)、(e) 他 11 言語の真面目 3 本。
- 2026-09-14: DEC-43 owner裁定(料金モデル2通り併存: doors=現行 / tiers=フリー月4.5h・ベーシック¥500・プロ¥3,980仮置き、おねだりはtiersでフリー限定、投げ銭は両方)。root pricing-policy を **owner-13** へ改版(engine preview だけで進んでいた owner-10〜12 を吸収=二重正本 AP-80、root `check:pricing-policy:full` PASS)。engine T143 を Codex gpt-6-astra が worktree で実装、master 66e5765 に ff 取込: `pricingModel.active` で分岐、単一selector `pricingModelView`、S71-1..6、`plan-sheet`/`profile-meters` を lint:design に追加(3テスト緑)。残: T144(端末内利用の月次計測・毎月1日リセット・上限到達の停止導線)、server のプラン商品(月次込み残高・現在tier)の契約差分、プロ価格・パワーアップのブランド表記・listen の rate card 掲載は owner 未決。目の検査1周目(review-2026-09-14-t143.md)で一致≥2の新規項目=メーターの残高重複を Codex が修正(a4984af)、2周目=review-2026-09-14-t143-round2.md。一致1の plan-sheet 指摘(フリー「¥0/月」、無効ボタンの理由、現在プランの印、3行同格)は owner 判断待ち。
- 2026-09-13 (5): 目の検査を関数化(scripts/design-review: CLIProxyAPI 5モデル並列+claude -p、純関数で併合、--fix で Codex へ)。1周目: 一致3以上の3件を Codex が修正(Boostシート見出し1つ、アカウントの hero/換算タイル/料金説明を引く)→ master ffe4611 に取込、PM が扉C のパワーアップ行を復元。2周目: Boost の見出し指摘は消滅、残る一致は「設定に販売行が混在」(扉C の意図=例外として記録)、Boost の枠の重なり、おねだりの位置、投げ銭の金額入力2系統。
- 2026-09-13 (4): デザイン原則の蒸留 = docs/DESIGN-PRINCIPLES.md(DP-1..8)+ src/shared/designLint.ts + `npm run lint:design`(実画面5 surface)。目の検査は scripts/design-review.sh(Astra)+ Fable の一覧を test-results/design-lint/review-*.md に置く。
- 2026-09-13 (3): T140(Boost STT の言語別選択)を Codex gpt-6-astra が worktree で実装、master c4026b2 に ff 取り込み。S69-2 新設、R25-2(v4)、CORE-1 表更新。Codex が報告した13ファイルのテスト失敗は worktree 環境(vendor不在)で、master では全通過。E2E: 仮想エージェントE2Eは V8 が変更前(3555b05)と同一に失敗(この環境にOpenAIキーが無く live が開始できない=環境要因)、他は緑。language-v2 は LE2E-06/07b/08 blocked_external・LE2E-09 fail(既知、owner裁定待ち)。header UX e2e は `activateBoost` のガード(AP-79)を直して緑。CORE-8 実音声gate は owner 環境で未了。
- 2026-09-13 (2): 月額パワーアップ=¥500で普通に実装(近日公開札は撤回)。Boostは1/3/5枚セット(¥1,000/¥2,850/¥4,500)を縦の行で。preview JSON owner-12。
- 2026-09-13: β簡素化(owner): 無料+投げ銭(300円から)+Boostチケットの3扉。A=ヘッダーのチケットチップ、B=サイドバー下端「パワーアップ」(近日公開シート)、C=設定アカウントの3行、E=おねだり→投げ銭シート。月額プラン販売と3枚カードは撤回。preview JSON owner-11。
- 2026-09-12 深夜: S70 rev6 = 払った人は週1回(半年沈黙を廃止)、月額は「表示しない」既定ON・外せる。
- 2026-09-12 深夜: S70 rev5 = 距離感(3回→7日沈黙→名言猫→10回目から遊び)、料金シートを3軸(プラン フリー/月額300円/法人 + いまここ、Boost、投げ銭別節)に分割(owner-10 preview JSON)。DEC-41 は月額300円プランとして決定。
- 2026-09-12 夜: S70 rev3 = 投げ銭下限300円(DEC-40)、5万円特典を投げ銭カードに明記、未払い者の設定は灰色スイッチ+「投げ銭はこちら」、偉人肖像35件(Vision で目検出・顔切り抜き)、ゲーム実プレイ録画。動画 `test-results/explainer/2026-09-12/tip-nudge-rev3.mp4`。owner発案の月額300円デベロッパーモード=DEC-41、決済体験の軽さ=DEC-42(root、未裁定)。

## 0. 現在地(30秒)

| | |
|---|---|
| 主軸ブランチ | **`master`**(2026-08-24移行)。作業はmasterから短命branchを切り、PRで戻す。root=`master`、server=`main` |
| 直近の完了 | S61 端末内標準+会議単位Boost(09-03)/ S62 Apple SpeechAnalyzer端末内STT(09-04)/ Personal β候補と共有用source export境界(09-04)/ S64 WebRTC AEC3によるスピーカー回り込み抑止(09-05)。証跡は [runlogs/](README.md#現役の文書) の各RUNLOG |
| テストの正 | 音声・字幕・議事録最適化の直近全体回帰と実録音の結果は [S62性能改善記録](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)。他の配布gateは [Personal β共有runlog](runlogs/RUNLOG-PERSONAL-BETA-SHARE-2026-09-04.md)、Phase 8は `test-results/language-v2/phase8-evidence.json` |
| 経路横断の改善 | 取消・旧応答・Core 12表示の改善はmasterへ統合済み。続く`codex/flow-simplification`では開始/停止・設定/言語・TTS/STT・保存/削除の重複所有を修正し、ローカル検証済み。最新build・統合・Personalの方式確認は[改善記録](../../docs/audits/CONVERGENCE-DIAGNOSIS-2026-09-05.md)を正とする。実コーパス翻訳遅延と議事録の撤回追従は未解消 |
| **次の主題** | OWNERへApple標準・large縮退の試作品を渡して試用結果を待つ。追加比較・長時間試験はOWNER指示で区切った。議事録の停止後未完了、通常Mac/最終build全体の性能は未決。詳細はS62性能改善記録 |
| Codex並行作業 | mainツリー(`engine/`)はCodexが編集中のことがある。`git status`で他人のdirtyを確認し、文書変更は `.worktrees/<topic>` で行う(root AGENTS.md の規則) |
| 製品裁定の正 | 端末内=標準/Boost=会議単位(root PRODUCT-SPEC P-12)、料金=Free/Personal/Pro(root DEC-31。活線化は保留)、録音=既定OFF(S47)、言語=Core 12(DEC-20)、NinjaMic ID=`com.takutsuzuki.ninjamic`(DEC-01) |

## 1. 未完のgate(engine側で本当に閉じていないもの)

| gate | 現在地 | 誰が閉じるか |
|---|---|---|
| Personal β配布の署名・公証・staple・clean Mac導入 | **2026-09-20 署名・公証・staple 実走済み**(app+DMG とも Accepted、mount した app は Notarized Developer ID で accepted。同梱 NinjaMic 0.1.9 pkg も署名・公証済み。実コーパス gate GREEN の正規手順で build)。証跡=[RUNLOG-RELEASE-PERSONAL](runlogs/RUNLOG-RELEASE-PERSONAL-2026-09-20.md)。残=別 clean Mac での導入 | engine 完了 / clean Mac は外部環境 |
| Commercial staging 検証(B2 の C1〜C9 実測、LE2E-07b/08) | **構造的に実行不能**: byte-fixed authority pair が live(本番)1 組しか無く、sandbox class は検証器が null に閉じる。smoke は本番 authority を拒否する(AP-96)。設計提案=[COMMERCIAL-SANDBOX-BINDING](design/COMMERCIAL-SANDBOX-BINDING-2026-09-17.md) | **owner 裁定+公開値 3 点**(staging Supabase origin/publishable key、issuer ref)→ engine/server/root |
| NinjaMic署名済みpkg | **2026-09-20 完了**: 0.1.9/build 10 を署名・公証・staple、系譜 v2 で同梱、app の起動時プロンプトで実機 upgrade(0.1.8→0.1.9)、導入後 soak **合格**(COMPAT-DVR-003/004、drivers `docs/evidence/real-hal-soak-0.1.9-build10.json`)、逐次 E2E 3/3、実 hold 4/4 | 完了 |
| Live議事録の有用性 | **2026-09-20 minutes-incomplete を根治**(AP-105: 端末内 MT の言語誤判定と言い直し。replay before 4/4 incomplete → after 4/4 complete、[runlog](runlogs/RUNLOG-MINUTES-FINALIZATION-2026-09-20.md))。残=実 app での長時間試験 | engine(長時間) |
| S63 OWNER端末での実コーパスgate | **2026-09-20 Apple 経路で GREEN**(`apple-corpus-replay.ts`。認識器の非決定性により transcript digest は record-only、入力 SHA・件数帯・leak・drops・latency を gating。[runlog](runlogs/RUNLOG-LOCAL-CORPUS-APPLE-2026-09-20.md)。配布 build は gate 込みの正規手順で作成) | 完了(owner の目視確認事項は runlog §3) |
| S64 実スピーカー+本人同時発話 | 9/8再発を修正し同一音声replayで改善。更新package・長時間/同時発話は未検証 = [runlog](runlogs/RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05.md) | engine(実機) |
| S62 実会議corpus blind比較・60分×2 lane soak・signed artifact初回TCC | 日英5 fixtureまで。未評価localeへ外挿しない = [runlog](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md) | engine(実機) |
| Phase 8 LE2E-06 | NinjaMic未導入の別物理Macが必要(現MacではNinjaMic実在のため再現不能) | 外部環境 |
| Phase 8 LE2E-07b / 08 | staging側の前提は解消済み。正規Googleログインでのtest account作成とzero-balance accountの正規admin作成が人の操作 | **owner** |
| Phase 8 LE2E-09 | phrase-boundary / PCM gap 0 / old callback 0 を一意観測するtelemetry契約が未裁定 | **owner裁定** |
| TCC revoke/regrant、real-cloud network chaos、Kimi外部レビュー | 未取得 | owner(TCC操作)+engine |
| Phase 9 E2E再走 | 分割はmasterへ統合済み。ローカルE2Eの会議・通訳・同時発話・表示監査を再走しPASS。配布・cloud側の未取得条件は別gateとして残す。[最新結果](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md) | ローカル範囲は完了 |
| P10-5 追い掛け文字起こし / P10-7 NinjaMic 3層診断 | 契約(時間幅・dedupe・順序 / state union・copy)が未裁定。裁定前に実装しない | **owner裁定** |
| S33-4b `out=8/played=0` 1回観察 | 未切り分け。ログはgitignore配下(`data/e2e-logs/2026-08-15-v11-flake-watch/`) | engine(要再現) |
| T58 FlowMonitor `playback-stalled` 誤発火 | 未着手。[TASKS.md](TASKS.md) が正 | engine(実地データ待ち) |
| S35-7 SQLite派生索引 | FTS5検索を作るときに。真実はJSONLのまま | 着手しない |

閉じたgate(2026-09-06): Boost不可理由のUI常時表示と失敗訳の可視化+再試行導線は[S66](SPECS.md)として実装済み(branch `feat/boost-reason-and-retry`)。実画面の証跡は[RUNLOG-S66](runlogs/RUNLOG-S66-BOOST-REASON-RETRY-2026-09-06.md)。

閉じたgate(2026-09-06): server 0093追従3件=保留中`held_sen`の分離表示[S38-10](SPECS.md)/ AsyncAPI `degraded`の入場後blocker化[S66-3](SPECS.md)/ stop時のdelivery challenge drain[S39-11](SPECS.md)(branch `feat/held-sen-and-stop-flush`)。証跡と未実施の実機手順は[RUNLOG-S38-HELD-SEN](runlogs/RUNLOG-S38-HELD-SEN-2026-09-06.md)。

閉じたgate(2026-09-12): engine⇄kakigori-server境界監査の是正4件=`degraded:backpressure`受理[S67-1](SPECS.md)/ session作成の`consent_required`・`not_entitled`を利用者操作待ちへ[S67-2](SPECS.md)/ LLM入口をusage token認可へ(capabilities probe廃止)[S67-3](SPECS.md)/ 契約yamlを直接読む照合テスト[S67-4](SPECS.md)/ relay originのallowlist化[S67-5](SPECS.md)(branch `fix/boundary-llm-seam`)。監査本文と未対応(B-5/B-7)は[root audit](../../docs/audits/ENGINE-SERVER-BOUNDARY-AUDIT-2026-09-12.md)。**server側のusage token発行口は未実装**(下記§2-6)。

## 2. ユーザー(owner)待ち — 催促しない

1. notarytool 資格情報のKeychain profile登録(root OWNER-TODO O-6。証明書自体は取得済み)。profile 名は root `RELEASE-ENVIRONMENT-0.3.json#/apple/notaryKeychainProfileRef`=`jidotsuyaku-commercial-notary`。登録後は `xcrun notarytool submit <zip> --keychain-profile jidotsuyaku-commercial-notary --wait` → `xcrun stapler staple` → `spctl -a -vv` を engine が実走する
1b. Commercial sandbox(staging)束縛の裁定と公開値 3 点(上表。[提案書](design/COMMERCIAL-SANDBOX-BINDING-2026-09-17.md) §3)
2. LE2E-07b/08 の正規 staging account 作成(上表)
3. LE2E-09 telemetry契約、P10-5、P10-7 の裁定(上表)
4. 対応OSの製品方針: 実装は既に`mac.minimumSystemVersion=26.0`(S52-10)でmacOS 15以前を切っている。これをLP・利用規約・配布説明で「macOS 26以上のみ」と明文化してよいか(旧OS対応を将来約束しない判断)
5. β文面の専門家確認、招待者2〜5名の計画(root OWNER-TODO B-7 / B-9)
6. ~~価格方針の転換裁定~~ → 2026-09-12に裁定(単位=円残高、1,000円チケット×N枚、端末内無料)。root pricing-policy.json owner-9は柔軟な課金体系スレッドが起草中。owner-9は起草完了(root未コミット)。engineは課金画面の実装(3カード・購入composer・特典・法定文面・12言語)と言語selectのBoost明記まで完了しmasterへ統合(2026-09-12夜)。解説動画と撮影E2E(`pricingWalkthrough.e2e.ts`)あり。残り=正式提供後のcheckout配線(server契約改版待ち)、T140(BoostのSTT/翻訳規則の実装)、T141のOpenAI側ベンチ(owner実行)
6b. **R25改訂の分岐4点**([T140 §0](briefs/T140-boost-stt-local-fixed.md)): BoostのSTTを端末内Apple固定とする裁定(2026-09-12)の実装前確認。listenモードの字幕翻訳を端末内にするか、relay契約は不変か、縮退の読み替え、Personal版へも適用か
7. **LLM usage token発行口のV2実装**(S67-3。契約はserver main `7e2ebf00` で改版済み・engine parity通過)。実装先は**V2 apiのみ**(root DEC-38: V1例外は作らない。V1はV2完成・動作確認後に消す)。実装まではCommercial議事録LLMは「不可(local縮退)」=悪化なし
8. ~~DEC-35の実装先~~ → V2 #16で吸収(DEC-38)。engine側の作業はない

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

T140: Boost STTを言語別に端末内/cloudへ切替(S62-1/S69-2/S39-10)。実音声S63 gateとstaging課金確認はPMが別途実施。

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

ローカルapp更新とPersonal/Commercial統合を進行中。取消・旧helper終了・起動・言語準備を修正し、Core 12 UIは両版の実Electronで全設定節・狭幅・RTLまで検証済み。実コーパス遅延と議事録の撤回追従は未解決。生成物・起動・統合・追加監査の現在地はroot [収束診断 §9](../../docs/audits/CONVERGENCE-DIAGNOSIS-2026-09-05.md#9-2026-09-10-ローカル利用と追加監査)を参照する。
