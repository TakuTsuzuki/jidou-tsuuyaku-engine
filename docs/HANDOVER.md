# 引き継ぎ書(2026-09-05現在地)

前任(Claude=PM/実装)から後任への引き継ぎ。**最初に読む1枚**。
規則そのものは [AGENTS.md](../CLAUDE.md) → [PRINCIPLES.md](PRINCIPLES.md) にあるので、
ここには**「いま何が終わっていて、次に何をするか」だけ**を書く。

## 0. 現在地(30秒)

| | |
|---|---|
| ブランチ | **`master`**(2026-08-24にPR #2で統合。以後の作業はmasterから短命branchを切る。`feature/language-v2`は役目終了) |
| テスト | Node `v20.19.3`。Phase 8 evidence確定時のfullはsandbox内でserverPoolのlocalhost 3件を除く1316/1316、同3件は通常macOS権限で3/3 green（合計1319）。その後のP10-9は対象3 files/32 tests、typecheck、docs green。Claudeの並行変更開始後はfullを再実行していない。exact-20 ledgerは16/20 PASS。証跡=[Language V2 runlog](../../docs/runlogs/RUNLOG-LANGUAGE-V2.md)（root docs=`7c99e00`、engine evidence=`7b9201b`、real cloud=`501d8fc`） |
| 直近の完了 | Core-12=`779ef24`、Phase 8 cleanup=`d8dbe4f`、NinjaMic journal=`f182f71`、LF-15/16=`44969fa`+`0824857`、LF-18=`e635875`、LE2E-05/16=`4edf64f`、LE2E-17=`e7a2a38`、evidence ledger=`7b9201b`、LE2E-07 real cloud=`501d8fc`、P10-9 disk warning=`d145ce8` |
| **次の主題** | Phase 8のLE2E-06/07b/08/09、TCC、real-cloud network chaos、Kimi external reviewを閉じる。**07b/08は2026-08-24のstaging更新で実施可能になった**(migration 0022適用・relay/worker最新・実音声E2E green)。06は別物理Mac、09はowner裁定が先 |
| 決済トラック | T97 edition分離、T98認証/同意/残量/pack UI、T99 relay/fail-openは実装済み。server v1 staging sliceも検証済み。v1は`G=0`で枯渇時即停止 |
| ユーザー待ち | β文面専門家確認、署名証明書、招待者計画。原価・遅延の有効な再測定 |

## 0.13 S64: Macスピーカー回り込みの再発防止(2026-09-05)

- 2026-09-05実Personalで相手発話が「自分」へ重複した。原因はApple STTではなく、前日に
  `bcd0410`+`43f1a2d`で検証したAECが`codex/release-quality-audit`だけに残り、主軸と起動artifactに
  未統合だったこと。旧artifactはraw micを6倍gainして直接me STTへ送っていた。
- S64でsystem tap raw 16kをfar-end、gain前mic raw 16kをnear-endとしてWebRTC AEC3へ投入する。
  AEC後だけをApple/Whisper共通のme STTへ渡し、録音・音響証拠はrawを保持する。remote、逐次、liveは
  変更しない。helper異常時も200ms以内に各raw frameをexact 1回返してcaptureを継続する。
- 昨日の同意済み実音声を現行helperで再測定: 本人無言+スピーカー179.05秒は3581/3581 frame、
  raw fallback 0、誤me発話窓0。同時発話38.35秒は767/767、本人発話3窓を保持。AEC処理係数は
  0.0134 / 0.0132(実時間の約1.3%)。
- 現行Personal単一appの実スピーカー306.65秒はremote 6136 / mic 6133 / processed 6133、fallback・
  不正0、raw mic平均RMS 226→AEC後27。remote final 29、durable me 0。raw録音はcapture時に同意判定し、
  AEC callback遅延による同意前frameの遡及録音も反証済み。
- native helperは固定Cargo source/lock、Abseil source+patch、BSD-3/第三者通知、arm64 prebuilt、
  offline build receiptへ束縛し、11 Swift helperと同じmaterializer/preflightで配布する。
- 最終package起動時にPersonalの同期Keychain復号がmainを止めたためS55を全editionへ拡張した。
  window表示後の5秒bounded read/write worker、late revision fence、一般設定保存のcredential effect 0、
  legacy no-clobber移行、設定patch直列化、quit後のworker再起動防止を実装。最終packageはKeychain
  待ち中もUI/debugが起動し、5秒deadline後のworker残留0。
- 残るgateは現行Personal単一appでの実スピーカー+本人同時発話。詳細は
  [runlog](runlogs/RUNLOG-SPEAKER-ECHO-RECOVERY-2026-09-05.md)。

## 0.12 S62: Kanary型macOS端末内STT(2026-09-05)

- 旧S32-3のApple STT撤去はS62で改訂。偽無音keepaliveを持たないmodern
  `SpeechAnalyzer` streaming helperを新規実装した。旧S27実装の復元ではない。
- LocalとBoost縮退は、exact localeかつasset/TCC導入済みならAppleを自動優先。
  `auto`、未導入、非対応、起動失敗はWhisperへフェイルオープンする。
- Apple volatileはUIにだけ表示し、翻訳・保存・議事録はfinalだけで駆動。低遅延finalは
  speaker embeddingを待たない。remote/myは別helper session。
- 日英5 fixtureはApple/Whisperとも5/5 exact。end-to-final中央値は960ms→203ms、
  30秒streamは480,000 frame全数投入/drop 0。詳細と限界は
  [runlog](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)。
- 残るgateは実会議corpus、60分×2 lane、signed artifact初回TCC。これらの結果を
  未評価localeへ外挿しない。

## 0.11 2026-08-24 夜: master主軸への移行と文書統制(Claude)

- **S47(録音の明示オプトイン)とS9-8(表示タイムライン監査)をコミット**。作業ツリーに
  浮いていた40ファイルを確定させ、`npm test` **1374/1374 green** / typecheck green。
  contract testはserver側の当日変更(OpenAPI 0.4.0・packages/core再編)へ追随済み
- **PR #2 で master へ統合し、開発の主軸をmasterへ移した**。root製品ブックも同日
  master統合(root PR #1)。3リポジトリの主軸= engine `master` / root `master` / server `main`
- **`docs/codex/`(実行主体名フォルダ)を3リポジトリすべてで廃止**し、証跡=`docs/runlogs/`、
  指示書=`docs/briefs/` の内容ベース配置へ。旧パスは対応表stub。将来のagentの書き込み先を
  指す運用指示も同時更新した(更新しないと旧フォルダが再生成される)。
  記録=root `docs/governance/DOCUMENT-MIGRATION.md`
- **commercial staging を最新化**: migration 0018〜0022適用、relay-api/billing-workerを
  main最新へデプロイ、`staging:reconcile` 全項目OK、実音声E2E(zh→ja consecutive 3往復)PASS、
  commercial editionの実起動スモーク=`scripts/e2e/commercial-staging-smoke.ts`

### Language Settings V2の境界

- Startはmic permission、tap ready、AudioJournal writeだけを必須gateとする。言語hydrate、翻訳、NinjaMic、
  billing、Apple言語データの状態で録音/STTを止めない。
- Core/SELECTABLEはowner裁定により12、翻訳可否はpair capability。3層を同じ「対応言語」と呼ばない。
- Apple端末状態は`installed/supported/unsupported/unknown`。Settings表示時とlocal逐次開始直前にforce probe。
  `supported`は明示prepareだけでdownloadし、unknown/unsupportedは翻訳featureだけを止める。
- 実Start smoke後のApple Intelligence議事録生成は当該端末で`llm-apple exited`。録音/STT/永続化とは
  別レーンで、Language V2成功証拠にも失敗判定にも混ぜない。再現時はminutesレーンとして調査する。
- Phase 8 exact-20は`01/02/03/04/05/07/10/11/12/13/14/15/16/17/18/19`がPASS。
  `06/07b/08`は`blocked_external`、`09`はexact telemetry不足でfail。正本は
  `test-results/language-v2/phase8-evidence.json`で、`blocked_external`をcompleteに数えない。

## 0.10 S47: 録音の明示オプトイン(2026-08-24、ユーザー決定・Claude実装)

プライバシー体験の再設計。製品の基本形を「文字起こし・議事録が自動でできるアプリ」とし、
音声の永続保存(録音)は**既定オフ→相手の許可を得てヘッダーのトグルでオン**にしたセッション
だけ残す(S35-8の常時録音を上書き)。会議中のオンはその時点から録音(許可前の音声は残さない)、
停止で毎回オフへ戻る。議事録はテキストのみ依存(S35-2)なので録音オフでも全機能が成立する。
実装=`listen.setRecordingEnabled`+`recording:set` IPC+HeaderBarトグル(`rec-switch`)。
E2E(start-real/LE2E-05・16)は本物のUIトグルで録音を有効化してからWAV証跡を検査する。
詳細= [SPECS S47](SPECS.md) / [REQUIREMENTS R18(v2)](REQUIREMENTS.md)。

## 0.9 品質修正トラック S42〜S44(2026-08-23、Claude実装。コミット済み)

ユーザー報告「訳が出ない・生成中のまま・セッション割り込み・クラウドに切り替わらない」への
根因調査と修正。**S42〜S44の全コミットはこの日のうちにfeature/language-v2へ入り、
unit 1353/typecheck/docs green、E2E本線(V1/V2/V5/V8/V11、zh含む)全緑**。

- **S42(Phase 0)**: ①訳文消失=`markTranslationState`のTRANSCRIPT全量再送がown-property
  `translations:undefined`で到着済み訳を消す(AP-33)→TRANSLATION state-only化 ②settings.json
  アトミック書込+破損時corrupt退避(キー恒久消去の遮断) ③設定保存の同値no-op解消+cloud保存で
  活性再probe(純関数`processingModeSave`) ④使い捨てuserData起動のタイトル明示(AP-34。放置
  検証インスタンス誤認の実地事故)
- **S43(Phase 1)**: ①結合上限15s/300字(gap=0連鎖の永久成長を遮断) ②pendingモードを録音開始
  境界でも適用 ③セッション境界の単一リセット表`resetConversationState`(start=resetThreadの
  部分集合だった) ④meレーンの壁時計アンカー(3クロック混在の解消) ⑤rendererは録音開始遷移で
  発言ログをクリア ⑥Apple MTキュー1-in-flight+タイムアウト処理開始起算
- **S44**: 速報(暫定)訳レーン=partialを初回即訳+文キャッシュ+latest-winsで訳し、確定前に
  暫定スタイル表示(S3-6 v2)。清書(既存レーン)が確定時に置換
- **検証環境**: `data/bench/crosstalk/`(gitignore、内部専用・非配布)にYouTube由来20動画→
  120クリップ→交互発話5系列のデータセットと自動ランナー(`run-crosstalk.ts`。実時間ペーシング
  注入+DOM/stateタイムライン+スクショ+レイテンシ・被覆・健全性メトリクス)。
  **実測(seq00/01)**: 訳初出=発話開始からp50 1.8〜2.2s / p95 2.8〜3.4s、原文字幕p50 0.5s、
  ターン被覆100%、未訳0、生成中滞留<1s、16s超セグメント0。
  注意: 注入E2Eは`JIDO_E2E_MIC=off`+debug listen-start必須(実マイク/タップ混入=クロック
  二重計上。S9-7 v3)
- **S45(ストレス実測からの修正)**: ①字幕翻訳レーンのch別分離(listen/listen-me、CORE-1)
  ②STT言語ラベルの本文スクリプト補正(かな→ja/ハングル→koのみ。実測: 日本語相槌のko誤ラベル破棄)。
  結合継続への速報訳(S45-3)は導入→**同日撤回**(清書レーン飢餓。理由はANTIPATTERNS「撤廃した試行」)
- **S46(ユーザー指示)**: **同一言語ペア=議事録モードとして正当化**。same_language拒否を
  parse/set_pair/changeSelfLanguage/UI選択肢から全撤去。翻訳なしで録音・書き起こし・議事録が動く
  (otherLanguage=nullと同扱い)。実機UI検証済み(ja/ja選択→ja書き起こし・翻訳行なし)
- **ストレス/クラウド/実音響の実測**: ストレス(話速0.75-1.5x・遮り・重なり・短長混在)で未訳0・
  被覆19-20/20。クラウド(OpenAI Realtime)は細粒度確定+訳0.5-1s。実音響(スピーカー実再生×
  実タップ×本番同等env)PASS。既知限界=密集同時発話での速報テール(p95 6-14s、run分散大)と
  実マイクへのスピーカー音漏れ(EC課題=既存のユーザー待ちA/B)
- **残タスク**: ⑦クラウド非活性理由のUI常時表示(AppStatus.cloudState化+dead layer接続)/
  failed訳の可視化+再試行導線 / 密集時の速報テール(再挑戦条件=清書優先度or速報専用レーン)

## 緊急引き継ぎ（2026-08-23、Claude並行改修開始時点）

ユーザー指示によりCodex側の実装をここで停止し、Claudeへ引き継ぐ。以下は**完了宣言ではなく、
安全に再開するための作業境界**である。dirty treeへstash/reset/checkoutを行わないこと。

### A. Claude所有として保全する未コミット差分

引き継ぎ作成時に次の非artifact差分が存在した。Codexは内容を変更・stage・commitしていない。
Claudeが並行作業中のため、この一覧以後の追加は必ず`git status --short`でも再確認する。

- `docs/SPECS.md`（引き継ぎ検証中に追加変更）
- `scripts/e2e/start-button-real.ts`
- `src/main/index.ts`
- `src/main/listen.ts`（`d145ce8`後の追加差分を含む）
- `src/main/settings.ts`
- `src/shared/ephemeralProfile.ts`（untracked）
- `src/shared/processingModeSave.ts`（引き継ぎ検証中に追加、untracked）
- `tests/settingsStore.test.ts`
- `tests/ephemeralProfile.test.ts`（untracked）
- `tests/processingModeSave.test.ts`（引き継ぎ検証中に追加、untracked）
- `tests/translationStateResend.test.ts`（untracked）

`test-results/`には大量の既存modified/untracked証跡がある。自動削除・一括stageは禁止。rootには
business/docs系の別owner差分、serverには`src/generated/languageCapabilities.ts`の差分があるため、
いずれもこのcampaignへ混ぜない。

### B. 今回までに閉じた境界

1. **LE2E-07 real Personal cloud**（`501d8fc`）: signed packaged Personal、fixture 0、保存済み
   credentialの値を読まず、cloud保存ACK→Start enabled→OpenAI Realtime finalの可視・永続化までPASS。
   remote WAV 257,644 bytes、mic WAV 251,244 bytes、purchase write 0。秘密を含むheader/query/log 0。
2. **P10-9 AudioJournal空き容量警告**（`d145ce8`）: 500MB未満は警告だけを表示し、Start gateに
   しない。対象3 files/32 tests、typecheck、docs checker green。
3. **Phase 8 ledger**: 16/20 PASS。未完了は06/07b/08/09のみ。fixtureを実provider合格として
   数えない。
4. staging serverはhealth green。既存βユーザーでme/consent/document hash/catalog/quotaを検証し、
   残高は194,089 sen。Stripe test Checkout objectは作成したが支払・production/実金writeは0。
5. 一時的なstaging user作成スクリプト`/private/tmp/provision-jido-staging-users.cjs`は引き継ぎ時に削除。
   service-role/JWTの取得や新規アカウント作成は安全審査で実行されていない。

### C. 未完了ゲートと、止めるべき理由

| 対象 | 現在地 | 次の安全な一手 |
|---|---|---|
| LE2E-06 | 現MacではNinjaMicが実在・healthyのため「unavailable」をfixture 0で再現不能 | NinjaMic未導入の別物理Macで、Start/STT成功・逐次だけerror・default device不変を取得。tampered helperをPASS扱いしない |
| LE2E-07b | **2026-08-24に前提解消**(staging=migration 0022・最新relay・実音声E2E green)。残るのは正規Googleログインでのtest account作成(人の操作) | test/staging accountを正規フローで用意し、再起動なしのcredential/contract再評価をP10-6と一緒に検証 |
| LE2E-08 | 同上。staging admin経路は稼働中なのでzero-balance accountを正規手順で作れる | staging上で専用zero-balance accountを正規admin経路から用意。fixtureや既存顧客残高変更で代用しない |
| LE2E-09 | phrase-boundary、PCM gap 0、old callback 0をproduction telemetryで一意観測できない | 先に最小telemetry契約をowner裁定し、race E2Eを追加。debug経路で実経路を変えない |
| TCC/chaos/Kimi | TCC revoke/regrant、実network断復帰、Kimi G gateが未取得 | macOSの不可避操作だけownerへ依頼。Kimi keyは`KIMI_API_KEY` envだけから読み、文書・ログへ保存しない |
| Phase 9 | **未着手**。Phase 8全greenが前提 | `UiIpcRegistry`→`BillingRuntime`→`AudioRuntime`の順でmove-only。各commitでfull green、`--color-moved`確認、`index.ts` 200行以下 |
| P10-4 | planは12言語server wire拡張を要求するが、製品設計は「server migrationなし」と記載。実DB CHECKとHTTP providerはja/en/zh(+auto)のみ | ownerに「新規additive DB migration+OpenAPI/AsyncAPI/version windowを許可」か「Commercial cloudは3言語に制限」の裁定を求める。契約だけ先行変更しない |
| P10-5 | 有界catch-upの時間幅・dedupe/order・gap置換契約が未裁定 | 数値と順序をownerが決めるまで実装しない。live lane影響0を必須受入にする |
| P10-6 | relay configを起動時captureする旧構造が残る | idle境界でAPI key/contractを再評価しLE2E-07bへ統合。Claudeの`index.ts`差分と競合するため先に内容をレビュー |
| P10-7 | driver/routing/loopbackの3層state union、copy、remediation対応が未裁定 | 3構成の実測を先に固定し、closed unionをowner裁定後にTDD。healthy driverをno-signal表示しない |
| P10-8 | major+2 release前は実施禁止 | 今は触らない |

### D. 最短の再開順

1. ~~上記Claude差分のレビュー~~ / ~~baseline採取~~ = **2026-08-24に完了**(§0.11)。
   以後はmasterから短命branchを切って作業する。
2. **owner裁定を1つ取る**: LE2E-09のtelemetry契約(下記C)。これが最長のクリティカルパス。
3. LE2E-09 telemetryのowner裁定を先に取り、同時に別Mac/正規staging accountで06/07b/08を並列取得する。
4. Phase 8の20/20、TCC、chaos、race、Kimi verdictをrunlogへ記録してからPhase 9をmove-onlyで実施する。
5. Phase 10はP10-6を07bと束ね、P10-4/5/7は上記裁定後に独立packetで進める。P10-8は待機。
6. 各packetはRED→GREEN→REVIEW、1 packet=1 commit。最後にPersonalの検証済みbuildをfixture env 0で
   起動したままownerへ渡す。

### E. 引き継ぎ時の注意

- ユーザーが会話へ貼ったAPI key/tokenをコピー・再掲・文書化しない。保存済みcredentialは値を
  読まずproduct pathから利用する。
- Parallels Desktop 20.4.2は初期化済みだがVMは0台。Standard licenseではCLI作成不可。
  GUIで別macOS環境を作るか、NinjaMic未導入の別物理Macを使う。
- Claude並行変更開始後のfull test/build/Personal起動は未実施。以前のgreenや起動状態を最新差分の
  合格証拠として流用しない。

## 0.7 決済トラック: CORE-6(性能最優先)の確立とserver設計への反映(2026-08-17〜18)

**engineから見た要点**: 課金・認証の設計は server リポジトリが正本だが、**その優先順位を決める原則が
engine の [PRINCIPLES.md CORE-6](PRINCIPLES.md#core-6) に入った**。今後リアルタイム経路へ機構を足す
判断は、engine/server どちらでもこの原則で行う。

**経緯**:

1. **Taku決定(2026-08-17)**: 優先順位を反転 —— ①顧客体験・性能(会議品質)最優先
   ②金銭損失は**有界なら受容し値付けで回収**。fail-closedが正当なのは**上界の書けない流出**
   (破滅級)のみ。→ **CORE-6として恒久化**(AGENTS.md にも1行索引)
2. **engine側でserver設計を全数レビュー(R10)**: 00/01/02/03/04(約6,800行)をCORE-6で判定し
   **違反44件(PF-1〜44)**を列挙。中核は「毎tickの同期DB予約が音声転送に先行=DBのブリップが
   そのまま転送停止に転写される」構造。**runway方式**(先行予約でホットパスのDB往復ゼロ。
   予約→転送の順序は維持=未回収は増えない)を対案として起草
   → [queue-perf-first-from-engine.md](../../server/docs/billing/research/reviews/queue-perf-first-from-engine.md)
3. **決済PMが全面採用 → server設計 v4.0（履歴）**: 要求 **Y0**(顧客体験・性能最優先)新設 /
   **RB-9** を数値基準化(first-audio p95 ≤ +100ms)/ **RB-10**(課金レーンは通訳レーンを
   ブロックしない=CORE-1の課金版)新設 / §11メータ核を **runway+grace** へ書き換え /
   **K・N・M2・tick秒は撤廃**
4. **その後DEC-14でv1を縮小**: v1はpack+`G=0`+残高枯渇時即停止。grace/未収はv2+。
   T92〜T101bでserver v1、T97〜T99でengine clientを実装し、server staging sliceまで検証した。
5. **R11(3系統独立レビュー)で設計レビューを卒業（履歴）**。その後の実装・staging状態は
   serverの現役HANDOVERとroot traceabilityを正とする。

**engine側に降りる要求(server v4.0 より。実装時期は決済P1に同期)**:

| # | 内容 |
|---|---|
| 1 | **残量表示の全面変更**: 「あと約◯分」→「**残高 ¥X(現在の時価で約N時間)**+使用実績」。**「時価」の語を使う**(レート改定時に円残高は変わらず時間表示だけ減る現象の説明。景表法・特商法対策) |
| 2 | **v1枯渇体験**: `quota_exhausted`でcloudを即停止しlocal縮退。`min(10分, セッション90分)`のgrace/未収はv2+ |
| 3 | **T-01a(リレー往復遅延の実測)は即時着手可**。RB-9の数値基準と runway 幅 W の入力。製品gateは[root Release Plan](../../docs/operations/RELEASE-PLAN.md) |
| 4 | **P0シャドーメータリングに4象限測定を追加**(D53): **text / audio × cached / uncached**。音声成分だけ測るとD53が塞ごうとした穴の縮小再生産になる |
| 5 | **セキュリティ要求**: `checkout_url`/`portal_url` の**Stripe正規ドメイン厳密allowlist検証**(不一致=開かずエラー)/ `vendor/` 配下バイナリの**digest台帳**/ 更新フィード署名鍵の独立管理 / client sink canary |
| 6 | ログイン=**ブラウザPKCE + Electron safeStorage(mainプロセス限定)**。APIキーはユーザーに配布しない(サーバのみが保持しリレー経由。FI-1/CE-5) |

T97〜T99でv1のedition、認証/同意/残量/pack、relay/fail-openは実装済み。項目3・4は価格と
release判定のための有効な再測定が残る。項目2のgraceはv2+で、v1実装へ混ぜない。

> 現在はserver 01 v4.5、OpenAPI/AsyncAPI v0.2、rootのDEC-14を使う。server 00/01/02に残る
> grace/未収はv2+保存設計で、v1挙動には使わない。状態と価格はserver現役HANDOVER、root traceability、
> [Business Numbers](../../docs/business/BUSINESS-NUMBERS.md) を参照する。

**server側の入口**: [HANDOVER-2026-08-20-T101.md](../../server/docs/billing/HANDOVER-2026-08-20-T101.md)(実装・staging後の引き継ぎ書。
ユーザー確定事項14件・作業規約・残作業はすべてここから辿れる)。engine側の決済責務の索引は
[BILLING.md](BILLING.md) / 商用化の全期限物は
[root Release Plan](../../docs/operations/RELEASE-PLAN.md)。

## 0.6 S35: 会議データ永続化v2(2026-08-16 設計確定・Phase1完了)

**経緯**: 旧形式はmd描画のみ保存(逆パースで言語・id・endMs・精度損失)+音声は1GBローリングの
使い捨て。ユーザー要求「発言クリック再生+誤訳検証」のため全面再設計。
**設計はセッション「データベース設計のレビュー」と合議・承認済み**(SQLiteは将来の派生索引のみ=S35-7)。

**ユーザー決定(2026-08-16)**: 録音3ch(remote/mic/ai)=S35-8 / 保持=サイズ表示+音声のみ削除+
上限超過で古い音声の自動削除、**保護アノテーション付き会議は対象外**=S35-9。

**完了(2026-08-16、全Phase)**:
- Phase1=segments.jsonl書き込み(c31d5ca, 41702cd)。stampの入口漏れ事故→**AP-23新設**。
  audio.jsonl形式(b3af609)
- **Phase2**(7b64685)=3ch録音の配線。remote/micは**Listenが録音器を所有**(会議フォルダと
  同寿命。旧userData/recordings 1GBローリングは廃止=S6-10 v2)。ai=Speakの送出2関数の
  ミラーで**発話1件=1ファイル**`ai-<me-uNN>.wav`+live=`ai-liveNN.wav`。**maxDriftMs新設**
  (チャンク内の正方向累積ドリフト=壁時計−音声尺が500ms超で切って再アンカー。実測で
  live中のmic途絶・AI音声バースト間のオフセット狂いを発見→DBレビュー指摘で「閾値未満
  途絶の累積」も同クラスと判明し、単発gap判定から片側累積判定へ。先行バッファ=負方向は
  再生が連続する限り写像が正しいので切らない)。me行endMs実尺=`shared/speakTiming.ts`(逐次=録音区間で
  凍結、S4-6補正で伸びない)。実機E2E+本番パーサでlog尺=WAV実尺一致を全ch確認済み
- **Phase3**(09c4df3)=履歴の両形式読み(同一stampは新形式が勝つ)+閲覧バナーに
  dropped/seq逆行/meta破損のヘルス表示+meeting.json破損でもsegments.jsonlで閲覧継続。
  削除=会議フォルダ丸ごとtrash。派生描画(transcript.md/minutes.md)を会議フォルダにも書く
- **Phase4**=S35-9保持ポリシー。一覧にサイズ表示+🔒/メニュー「録音を削除(文字は残す)」
  (purged追記・可逆trash・再purge冪等)/「自動削除から保護」(metaイベント)/停止後に
  上限執行(`config.retention.maxAudioTotalBytes`=8GB既定、保護は絶対に選ばない)

**残り**: S35-7(SQLite派生索引)のみ=FTS5検索を作るときに。真実はJSONLのまま。

**検索の相談結果(2026-08-16)**: 今は作らない。将来はFTS5から(S35-7)。意味検索はこの規模
(年10万発言)なら総当たりで足りる。RAG的発展は検索UIでなく**翻訳の文脈注入**(R12/R13の延長)へ。

## 0.5 S32: クラウドSTT主経路(2026-08-14の履歴、端末内は0.12/S62で改訂)

実声A/Bベンチ(213秒、日英切替込み。4エンジン比較)でOpenAIがほぼ完璧・whisperが反復幻覚1件・
Appleが英語切替で崩壊した結果を受け、ユーザーが方針決定:

- **クラウドモードのSTT=OpenAI Realtime transcription**(既定 `gpt-4o-mini-transcribe`、
  `config.openaiStt`)。**縮退=whisper**(旧S27-5と同型のフェイルオープン、`sttFailOpen.test.ts`)
- **Apple STT(stt-apple)は実装ごと撤去**(S32-3)。translate/tts/llm-apple は残る(ローカルレーンの正)
- **クラウド活性**: オンライン+キー有→活性。非活性は「クラウドなし」表示+whisper縮退
  (`src/shared/cloudHealth.ts` 純関数+`src/main/cloudHealth.ts` プローブ)
- サービス上、クラウド=正式/ローカル=ベータ。`processingMode` 既定cloud、実効=設定∧活性、
  反映はidle境界のみ(S20-1維持)

**受け入れ状況**: ユニット596件緑・typecheck・check:docs緑・実APIスモーク(ja/auto/zh)済み。
E2E: 本線(V1/V2/V5/V8/V11、zh含む)全緑・seq(V3×3ペア)全緑・**local系も全緑**
(V11 me-finalの常時失敗はE2E判定側の問題と判明し2026-08-14に解消。根因と経緯はAP-21、
残る製品側の懸念(meレーンVADのinSpeechロック)は§4参照)。残作業は §4 の表を参照。
**文書反映(2026-08-18)**: REQUIREMENTSへR25/V12を追加し、ARCHITECTUREのSTT選定と
main音声所有を現行化した。起草時の入力は
[archive/notes-for-docs-thread-S32.md](archive/notes-for-docs-thread-S32.md)へ保存した。
AGENTS.mdの短縮索引は別ownerが更新する。

---

## 1. 主題A: フロントエンド/バックエンドの分離

### 1.1 なぜやるのか(実地事故3件が同じ根)

ユーザーの言葉は「フロントエンドとバックエンドで実装が分かれていないのが気になる」。
これは体裁の話ではなく、**UI層の事故が音声を殺す**という実害として3回起きている。

| 事故 | 起きたこと |
|---|---|
| S31-5 | rendererのReactツリーがクラッシュ→TTS購読が消滅。**mainは送信成功のまま**で相手には無音。ログ上は正常 |
| CSP | `media-src 'self' blob:` が無いだけで**全モードの逐次通訳が無音**。1行のUI設定が音声経路を止めた |
| 仮想マイク不一致 | デバイス解決規則がmainとrendererで割れ、**TTSが別デバイスへ**出た |

共通の構造は「**音声経路の一部をUI層が所有している**」。UIは落ちるものなので、
落ちても音声が死なない位置に経路を移す。

### 1.2 現状(2026-08-15更新。着手時の実測は git 履歴の 2026-08-12 版を参照)

- renderer の音声資産: **ゼロ**(S33-4a/4bで全撤去。`src/renderer/src/audio/` は消滅、
  取込=main所有の `audio/micFeed.ts`+`micSession.ts`、再生=`audio/pcmPlayer.ts`+`speak/playback.ts`)
- IPC: 38本 → **32本**(音声PCM/音声制御の8本を撤去、表示イベント2本を新設。宣言はSPECS S33)
- プロセス生成: `helperProcesses.ts` の単一マネージャへ一元化済み(S33-2)、
  デバイス操作の実行権も同マネージャ管轄(S33-3)

### 1.3 目標

> **main = プロセスとデバイスの単一所有者。renderer = 表示と入力だけ。**

### 1.4 段取り(この順で。各段でテスト緑+コミット)

1. ✅ **棚卸しと境界の宣言**(S33-1, fa0a0d7)— IPC 38本の所有分類と到達基準
   「音声PCMと音声デバイス操作はIPC境界を渡らない」をSPECS E章へ明文化
2. ✅ **プロセス生成の一元化**(S33-2, 8a0286c)— `helperProcesses.ts` 単一マネージャ。
   取得APIはlane/channel/session必須、`node:child_process` import元の宣言表突合をテストで機械検証
3. ✅ **デバイス操作の一元化**(S33-3, 7e77848)— audioSetupを実行権(device-ops)として管轄へ。
   二重取得throw+will-quit復元の独立性をテストで固定。AudioRouteManagerの意味論は不変
4. **rendererの音声資産の移設**
   - ✅ 4a: マイク取込のネイティブ化(S33-4a, bf209e0)— V9実マイク閉ループ緑
   - ✅ 4b: 再生とsink選択のmain移設(S33-4b, 2dd275f)— V3逐次閉ループ・V8 live流量とも緑。
     Speak状態機械はmainが排水完了を直接検知、仮想マイク不在はフェイルクローズ
   - ⬜ 4c: 残渣掃除 — CSP `media-src blob:` の要否判断(音声の生命線ではなくなった。
     [renderer-csp-media-blobの教訓](ANTIPATTERNS.md#ap-04)があるため慎重に)/
     AGENTS.mdリポジトリ地図の実態化(**文書スレッド管轄**)/ E2E衛生(下記§4)

### 1.5 設計の決めごと(前任が集めた入力。設計時にそのまま使える)

- **所有権は4種**: ①単一(アプリに1つ) ②セッション(区間ごと) ③インスタンス(呼び出しごと)
  ④**レーン登録簿**(lane別に1つ)。すべてのヘルパーをこの4種のどれかに分類する
- **4つ目の分類「デバイス操作」を足す** — プロセス生成とは別カテゴリ。`audioSetup.ts` がここ
- **排他の前提を宣言させる** — 共有してよいものは
  `{ shared: true, reason: '...', guardedBy: 'micRouting' }` の形で理由を明示する
- **PTT(Fnキー)監視は対象外** — 別系統。今回の分離に混ぜない

### 1.6 落とし穴

- **`grep "spawn(" ` では数え漏れる**。`audioSetup.ts` は `promisify(execFile)` を使うため
  引っかからない。**`node:child_process` を import しているファイル**から数えること
  (前任はこれで1件落とし、監査で指摘された)
- **CORE-1(レーンは互いをブロックしない)を壊さない**。集約は「共用」ではない。
  lane別に分けたまま**所有者だけを一元化**する。共用にすると直列化してリアルタイム性が死ぬ
- E2E `npm run test:e2e` は音声経路を触ったら必須

---

## 2. 主題B: 文書の書き換え

### 2.1 現在の体系(2026-08-11に再設計済み)

```
CLAUDE.md(=AGENTS.md, 105行の索引。ここを長くしない)
 ├ docs/PRINCIPLES.md    不変条件 CORE-0〜5 の完全形
 ├ docs/ANTIPATTERNS.md  AP-01〜20。冒頭の「症状インデックス」から引く
 ├ docs/SPECS.md         現行仕様⇔テスト対応表(レーン別 A〜H章)
 ├ docs/REQUIREMENTS.md  engine要求 + 受け入れ検証。唯一の正
 └ docs/ARCHITECTURE.md  レイテンシ予算・モデル選定の根拠
```

### 2.2 分離に伴って書き換わるもの

| 文書 | 何を直すか |
|---|---|
| **PRINCIPLES CORE-1** | **モード×レーン表**。プロセスの所有者が変わるので必ず更新(CLAUDE.mdが明示的に要求) |
| **SPECS E章**(音声経路) | S6系に「所有権の境界」を新設。S6-14(経路ヘルス)は済 |
| **AGENTS.md リポジトリ地図** | `src/renderer/audio/` の記述が実態と変わる |
| **REQUIREMENTS V6** | 実デバイス開閉のE2Eは**T71後**に書く、と既に理由つきで記載済み |
| **ANTIPATTERNS** | 分離で「クラスとして」消えた事故(S31-5型)があれば追記 |

### 2.3 文書の作法(この2日で確立。守ること)

- **テスト列に実装クラス名を書かない**。監査で183行中37行が弱く、
  「根拠欄が実装名」「assertionゼロの空ファイル」が実際に見つかった
- **安全機構のテストは、一度手で壊して落ちることを確認してから「守っている」と書く**
  (変異注入)。T81では3種の変異で2/3/2件が落ちることを確認した
- **CORE-0の列挙は「漏れが無かった」記録も残す**。次に同じ問いを立てる人の時間を節約する
- **仕様をretireしたら、それを根拠にしていたテストも見る**。判定基準は「消す」ではなく
  **「残したテストが何を守っているか言い直せなければ消す」**(AP-17の6つ目)
- **`npm run check:docs` を文書変更のたびに回す**。AGENTS.md → PRINCIPLES(#core-n)→
  ANTIPATTERNS(#ap-nn)→ SPECS のリンク連鎖が体系の背骨で、**見出しを1つ改名すると黙って切れる**。
  切れると索引だけ残って中身へ辿れなくなる
- **「N箇所ある」と数えたら、数え方自体を疑う**。この2日で**3回**間違えた:
  ① `promisify(execFile)` でラップされた `audioSetup.ts` が `spawn(`/`execFile(` の grep から漏れた
  (**CORE-3の実行系がまるごと管理対象外になりかけた**)
  ② `armVirtualMicHealthCheck()` を関数名と単発 `setTimeout` から「1回だけ」と読んだが、
  呼び出し側が区間ごとに武装していた(**結論が反転した**)
  ③ 一覧に書いた要約(`wc -c` を「ファイルサイズ検査」)が誤っていて、
  **読む人が実物へ戻る動機を消した**
  → import 元から入る / 呼び出し側まで見る / **一覧は実物への入口であって代わりではない**
- **仕様IDの採番は並行セッションと衝突する**(2026-08-15に実際に起きた: T71境界宣言と
  VAD修正が同日に別セッションで「S33」を採番し、後者をマージ時にS34へ改番した)。
  採番前に master の SPECS **と未マージブランチ**を確認し、採番したら早めにコミットする

---

## 3. ユーザー待ち(1件。催促しない)

1. **EC(エコーキャンセル)実測A/B** — 手順は `scripts/experiments/ec-ab-measure.md`。
   **スピーカーを鳴らした状態**で `JIDO_CAPTURE_EC=0` と `=1` の2回、同じ台詞。
   仕様書内が矛盾(SPECS:121/133=EC有効 / S7-19=全OFF)しており実装の根拠が無い。
   一次データ(全OFFで最大RMS 6515=フルスケール比19.9%)は取得済みだが
   **BT骨伝導1台・1話者の1サンプル**なので判断材料に足りない

---

## 4. 未解決の既知問題

| # | 内容 | 状態 |
|---|---|---|
| ~~AP-20~~ | 旧Apple STTの幻覚(ゲート無し+S27-1無音注入) | ✅ **クラスごと解消(S62)**。後継実装は偽無音の生成経路を持たず、asset/TCC/exact localeが不成立ならWhisperへ縮退。finalは共通後段ゲートを通す |
| ~~S27-11~~ | Apple STTの語尾切れ修正(未マージブランチ) | ✅ **不要化(S32-3)**。対象の`stt-apple.swift`自体を撤去したためマージ対象が消滅 |
| **S32残り** | クラウドSTTの実地受け入れ | E2E全プロファイル済(§0.5)だが、**実会議でのクラウド→whisper縮退の実地確認**と、オフライン中の「クラウドなし」表示の目視が未実施 |
| S17-1残り | `StreamingResampler` の carry 保持が未検証。**壊れるとチャンク境界のプチプチ/ピッチずれが出るが、音として気づきにくくE2Eも通る** | T71後に(`audio-feed`がmainへ移るのでテストが書き直しになる) |
| ~~V11~~ | me-final がlocalプロファイルで常時失敗していた件 | ✅ **解消(2026-08-14, AP-21)**。根因=E2E判定側: R17結合でme確定が既存ID`my-u0`へテキスト追記され、「新ID」判定が構造的に不成立(失敗時/state実測で`my-u0`に契約条件文言が結合済みだった)。cloudが緑だったのはV8 live離脱のS17-7が結合連鎖を切っていたため=S30-6(localのlive拒否化)以降に常時失敗へ転じた。判定をja2文言のテキスト一致+isFinalへ変更しlocal全緑。「me入力≒2倍」はlocal実行が長い分の実時間キャプチャで副次指標だった |
| ~~meレーンVAD~~ | E2Eで露見した製品側の懸念: 適応VADのノイズフロア凍結による**inSpeechロック**→25s強制分割のみ→幻覚final+R17でme 1セグメントが無限成長(AP-21の前提(a)) | ✅ **解消(2026-08-15, S34-1)**。ロックは二段構造(フロア凍結+exit閾値がenterのabsMaxRmsクランプを継承し250で頭打ち)で、「滞留上限でフロア再推定(滞留中の**最小有声RMS**を採用)」+「exit閾値のフロア直結」の両方で解消。純関数`shared/vad.ts`の修正=remote/me両レーンに効く(CORE-0)。**残存限界**: 床ノイズ≥`absMaxRms`=500(post-gain)の帯域は旧固定閾値でも常時発話扱いだった境界で対象外(AP-21前提(a)に明記)。受け入れ実測: local×1緑、cloud×3中2緑——初回(最冷起動)のみV11 me final未出現(流量計測時点でもfinals=1のまま=遅延でなく未出現。E2Eの`finalize=1`は1秒無音後置でVAD endを誘発する方式のため、床ノイズ次第でendが出ない残存フレークと整合)。冷起動フレーク監視は**2026-08-15に完了: cloud冷×2+温×1でV11 me final 3/3出現=非再現**(V11調査セッション実施。再現時の初手=床ノイズ実測の手順はこの行の履歴版を参照)。実マイクE2E(V9)も同日ネイティブ取込経路で緑。**残りは実会議で「無音時にセグメントが伸び続けないこと」の目視のみ** |
| **S33-4b観察** | 温間E2EのV8 flow表示で `out=8/played=0` が1回観測された(冷間は played=54016。V8判定はplayedを見ないため緑)。排水カウンタのスナップショットタイミングか実排水の欠落かは**未切り分け** | **要調査**(タスク切り出し済み)。playedは位置イベント駆動(`speak/playback.ts` counters)で表示専用だが、実排水欠落なら実害。ログ一式=`data/e2e-logs/2026-08-15-v11-flake-watch/`(gitignore済み。played=0の対比は e2e-cloud-warm3.log vs e2e-cloud-cold2.log+devlog-warm3.log) |
| T58 | FlowMonitor `playback-stalled` の誤発火調整 | 未着手 |
| SPECS S6-1 / S30-14 | BlackHole の扱い(**同梱しないが非常口として候補に残す**)が実装・文書とも「全撤去」になっていた。ユーザー指示(2026-08-12)で候補へ戻し、頒布しない側を `packaging.test.ts` + `preflight:dist` で機構化 | ✅ **修正済み(S30-14改, b1a92fa)** |

---

## 5. 未マージブランチの扱い

`master` から見た未マージ:

| ブランチ | 中身 | 判断 |
|---|---|---|
| `claude/cloud-stt-primary` (5) | S32-1〜S32-4 クラウドSTT主経路 | ✅ **マージ済み(2026-08-14)** |
| `claude/competent-morse-04c5df` (3) | S27-11 語尾切れ修正 ほか | **不要化(S32-3)**。対象の`stt-apple.swift`を撤去済み。R19-2/S29-2もmasterに別経路で入っている。履歴として放置可 |
| `claude/sleepy-cannon-ad6acc` (1) | S16-7 live破棄の根因修正 | **内容はmasterに入っている**(`live.ts`等にS16-7あり)。ブランチは履歴として放置可 |
| `claude/dreamy-lamport-91ffed` (1) | S16-5(v2) V8フレーク | 同上。masterに反映済み |
| `claude/clever-faraday-2e0dfb` (1) | NinjaMic.pkg切替 | masterに同等の内容あり(同梱はNinjaMicのみ)。**取り込まない** |

> **必ず内容で確認すること。** 同じ仕様IDの作業が別経路でmasterへ入っている例が複数ある。

---

## 6. 環境と作法の罠

- **共有ワークツリー**: 複数セッションが同じツリーで並行作業する。**`git add -A` を使わない**
  (他セッションの作業中ファイルを巻き込む。実際に1回起きた)。ファイルを明示して add する

  **未コミット変更の所在(2026-08-18時点。コミットはユーザー指示があったときのみ)**:

  | ファイル | 状態 | 主体 |
  |---|---|---|
  | `docs/PRINCIPLES.md` / `AGENTS.md` | 変更 | **決済トラック(§0.7)**。CORE-6の追加+読む順へRELEASE-CHECKLISTの行 |
  | `docs/RELEASE-CHECKLIST.md` | 未追跡 | 決済PM。商用化に必要な全項目の索引 |
  | `docs/BILLING.md` / `docs/BUSINESS-NUMBERS.md` / root `scripts/check-docs.mjs` | 未追跡/変更 | 文書体系整備セッション(製品横断book・契約・事業数字台帳)。`npm run check:docs`はroot checkerを呼ぶ |
  | root `confidential/` | payload未追跡 / 安全な索引のみ追跡 | 知財・外部相談・参考画像をengineから隔離 |

- **E2Eがmainツリーで走っている間は、mainツリーのファイル編集も禁止**(2026-08-15実地:
  E2E実行中にrenderer/index.htmlを編集→viteのHMRが実行中のrendererを2回reloadし、
  他セッションのV8が❌になった。ポートの空き確認だけでは不十分——**編集前にE2Eスロットの
  合意を取る**。E2E側はworktreeから回すとこの class を回避できる)
- **秘匿資料**は [root安全索引](../../confidential/README.md)配下へ隔離済み。engineへ知財・外部相談・
  参考画像の実体を新規作成しない。通常agentはroot索引だけを読む
- Homebrewが**x86_64(Rosetta)**。ML系は `vendor/` の arm64+Metal ビルドを使う
- Swiftヘルパーは mtime で自動リビルド。`vendor/bin/` が古いと起動時に swiftc が走る
- APIキーは**mainプロセスのみ**。rendererへ渡さない
- **BlackHoleドライバの削除にはsudoが要る**。エージェントは実行せずユーザーに渡す
- **BlackHole は「同梱しない」が「使わせない」ではない**(S30-14改)。GPL-3.0の頒布リスクを避けるため
  当方は配らないが、**ユーザーが自分で入れた端末では非常口として動く**。候補から外さないこと

---

## 7. 分業体制

- **Claude = PM**(仕様・タスク分解・レビュー・E2E受け入れ・統合)
- **Codex CLI = 実装者**。指示書には必ず
  **対象ファイル / 仕様ID / 関連CORE / 関連AP / 受け入れ条件**を書く
- **文書スレッド**が別に走っている(セッション名「ドキュメント再設計の方針相談」、
  ブランチ `claude/xenodochial-kowalevski-812764`)。**文書はあちらが正**。
  実装側で仕様の矛盾を見つけたら、直接直さず**あちらへ回す**のがこれまでの運用

## 8. コマンド

```bash
npm run dev          # 開発起動。mainプロセス変更は再起動が必要
npm test             # vitest。コミット前必須
npm run typecheck    # tsc --noEmit。コミット前必須
npm run check:docs   # 文書間リンクの健全性。文書を変えたら必須(壊れたリンクで exit 1)
npm run test:e2e     # 仮想エージェントE2E。音声経路を触ったら必須
npm run test:listen  # ローカルSTT結合スモーク(Electron不要)
npm run setup:models # whisperモデル取得(auto言語に必須)
```
