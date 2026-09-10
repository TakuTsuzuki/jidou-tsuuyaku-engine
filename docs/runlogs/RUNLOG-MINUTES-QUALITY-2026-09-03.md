---
id: engine/runlog-minutes-quality-2026-09-03
type: review
status: active
tags: [minutes, billing, ui]
updated: 2026-09-10
---

# RUNLOG — 長時間議事録の根拠性・完全性・計量接続

> **統合注記(2026-09-05)**: 本runlogは`codex/personal-polish-integration`のWIP時点(baseline `ec8d133`)の証跡である。
> 記載の`MinutesFactExtractor`/`MinutesFactLedger`/`LiveMinutesGenerator`/`MinutesGenerator`/`listen.ts`、
> Commercial計量relay(`llmRelay`)、議事録のlocal/cloud独立設定は、その後masterが別経路
> (S49(v3)台帳・`DetailedMinutesGenerator`・`commercial/managedLlm`・S61処理モード)で解決したため本PRでは採らない。
> masterへ載せたのは`minutesModelPolicy` / `minutesQualityGate` / `npm run eval:minutes-models`(SPECS S49-4)と本runlogだけ。
> 「SPECS S60」への参照は当時の番号で、現行のS60(session非依存surface)ではなくS49-4を指す。

> **役割**: engine S49/S60とCommercial LLM attachの実装・検証証跡。
> 製品横断の原因・研究・裁定はrootの
> [詳細議事録品質監査](../../../docs/audits/MINUTES-GENERATION-QUALITY-AUDIT-2026-09-03.md)、
> 現行仕様は[SPECS S60](../SPECS.md)を正とする。

## AuditPlan / K0

- **baseline**: engine `ec8d13374479984eed88dcbdef00c222099c2bcc`、worktree
  `.worktrees/personal-polish-integration`、macOS arm64、2026-09-03 JST。
- **loss / gate**: 全確定segmentの欠落、原文にないdecision/action/question、詳細の固定12件制限、
  粒度変更・同一書き出しの再推論、Commercialの非計量provider利用を0にする。
- **authority**: engine source/test/docsとcompileまで。会議中PID 8572の停止、Personal dist上書き、
  本番server deployは行わない。

## K2 — truth lineage

```text
ContextStore.finalSegments()
  → chronological chunking (each segment exactly once)
  → structured fact extraction
  → ID / exact quote / speaker validation
  → unbounded MinutesFactLedger + active register
  ├─ bounded LiveMinutes projection
  └─ detail-aware final Markdown → session cache → export
```

cloud時だけprovider callは`metered-relay`へ流れる。Commercial editionはnative JWTをAuthorizationに使い、
serverが内部の短命machine credentialへ交換する。renderer/preloadへprovider keyや内部credentialを渡さない。

## 実装

- `MinutesFactExtractor`: token/character能力に合わせた線形chunk、strict JSON Schema、coverage再試行1回。
- `MinutesFactLedger`: evidence検証、決定的dedupe、根拠付きclosure、live/finalの別投影。
- `LiveMinutesGenerator`: 未処理suffixだけを抽出。既処理prefix変化時だけ再構築。
- `MinutesGenerator`: live stateを流用せず、確定原文から保存用Markdownを生成。
- `listen.ts`: 粒度変更は再投影、明示更新だけ再構築。生成identity cacheで同一provider callを再利用。
- `minutesModelPolicy` / `minutesQualityGate`: Luna→Terra、Terra暫定baseline、Sol通常禁止、
  coverage/中央/critical/evidence/latency/盲検人手rubricのrelease gate。
- `commercial/llmRelay`: native JWT、固定HTTPS endpoint、401時1回だけtoken refresh。
- 設定: 議事録処理をlocal/cloudで独立選択。local既定を維持。

## K5 — oracle

重点testは、正常出力だけでなく次をREDにする。

- chunkのsegment ID欠落・順序変更。
- 実在しないsegment、原文に含まれないquote、架空speaker。
- 一般論から作った根拠なしdecision/action。
- active registerにないfactのclosure、根拠のないclosure。
- 異なる20事実を12件へ切り詰める実装。
- transcript/model/schema/detailのどれかが変わっても同じcache keyになる実装。
- Solを通常候補へ戻す、または不合格Lunaを価格だけで採る実装。
- model名/価格を見せた人手評価、1名評価、4軸のいずれか4/5未満。

## 検証結果

| command / scope | result |
|---|---|
| 議事録・設定・relay重点17 files | 80/80 PASS |
| `tsc --noEmit` | PASS |
| Personal `electron-vite build` | PASS（172 main modules、renderer 72 modules） |
| Commercial `electron-vite build` | PASS（185 main modules、renderer 75 modules） |
| root `scripts/check-docs.mjs` | PASS（既存reachability warning 24件） |
| `git diff --check` | PASS |

full engine testは1,822/1,835 PASS、13 FAIL。socket/port制約の7件はsandbox外の再実行で27/27 PASS、
同時実行時だけ落ちたnative lineage 1件も単独再実行でPASSした。残る5件は、worktreeから兄弟
server/driversを`engine/.worktrees/*`として探す既存fixture 4件と、system Node 18を起動する既存
packaging fixture 1件である。議事録重点test、型検査、両edition compileは復旧後もGREENであり、
本変更との共通entrypointはない。

engine worktree合成文書checkerは本変更由来の違反0だが、同時進行中のroot料金監査が参照する未配置の
provider-cost artifact 4件と、root PRODUCT-SPECが別engine差分のS61 anchorを先行参照する1件でFAILする。
root実体側のcheckerはPASSしており、この5件は本変更では編集しない。

## Bounded verdict

**focused PASS**。長時間議事録の欠落・反復・架空actionを生む旧機構は到達経路から除去した。
ただし起動中Personal Previewは旧bundleを読み込んだままであり、会議停止後のpackage再生成と再起動までは
現在のprocessに反映されない。Commercial cloudのlive使用は、server migration、rate card、代表会議の
モデル評価artifactが揃うまでfail closedとする。


## 2026-09-08 リアルタイム全体議事録の作り直し

今回の対象はPID 64079の稼働会議と、Personal/Commercial共通のLive経路。
S49(v3)は分類後に原文へ戻し、直近3/6/12件だけを投影していたため、要約にも全体議事録にもなっていなかった。
また、quiet timerの再予約は連続発話で自動更新を延期し続けた。

修正はS49(v4)。Liveと詳細exportが原文chunkを根拠に議題別要約を生成し、全モードで全話題を残す。
簡潔=一文要旨、標準=経緯と結論、詳細=具体的説明を追加。未変更chunkは再利用し、遅着翻訳と内部outcomeは
原文fingerprintを変えない。本文訂正・削除は現在の原文から再構成する。
未要約部分を黙って落とさず明示し、次の原文更新または「全体を更新」で再試行する。
exportは「議事録」を先頭、その下に時刻・話者・原文・保存済み訳を含む「文字起こし全文」を置く。

ローカルApple FMを各probe時点の会議の冒頭・中盤・末尾から12確定発言で実測した（音声混入とは分け、remoteのみ）。
従来相当の入力・出力予算はcontext window超過。自由JSON生成はテンプレート文への退行、必須根拠IDの欠損、
日本語反復で閉じないJSONを観測した。型付き`minutes-v1`生成は12/12根拠を8話題の日本語要約へ含めた。
1,000文字/推定450 token、出力900 tokenで4 chunk、30.2/33.1/33.8/36.8秒。
入力を広げた2,000文字/800 token・出力1,200 tokenはこの稼働条件でinactivity timeoutとなり採用しない。
タイムアウト後にnative生成をcancelしない既存欠陥も修正し、次の要求へ放棄ジョブを残さない。
通常の30秒inactivityでは型付き生成の進捗前に期限を迎える事例があり、この形式だけ猶予を3倍にする。
この実測は形式・言語・根拠coverageの確認であり、全会議の意味的正確性やS49-4の盲検rubric合格を意味しない。
全会議の初回再構築は区間数に応じて時間を要し、通常更新では未変更chunkの再推論を避ける。

検証: 全体は230 file PASS、制約に当たった4 fileは権限付き再走で61 test PASS/1 skip。
その後のnative型付き生成・取消・coverage・scheduler・exportの関連回帰もPASS。
Native helperは既存build receipt方式で再ビルドした。稼働中appの差し替えは行っていない。
両editionのpackageにはS63 OWNER-local corpus環境未設定が残る。

### 最終採用構成と再検証（2026-09-08）

最終構成は入力1,000文字/推定450 token、出力900 token、native schema注入あり。
出力予算の増量、schema注入省略、文字列regex guideの試行は、当該実機でtimeout等を解消できず不採用とした。
これらの試行だけからApple内部の原因を断定しない。
最後の再走は保存済みの同一12発言を固定入力とし、5 chunkすべて成功。
処理時間は6.973/8.712/5.223/16.434/8.576秒、12話題に要約あり、日本語出力を確認。根拠12/12、未要約fallback 0。
以前の4 chunk probeとは入力snapshotが異なるため、直接の速度比較には使わない。
実会議全量の再構築、長時間連続更新、要約の意味的正確性の盲検評価は未検証である。

最終関連回帰は8 file / 61 test PASS、typecheck PASS、Personal/Commercial compile PASS。
compile結果はengineのdist/diagnostic-fixes/{personal,commercial}に保存。
native llm-apple source SHA256=b2800eaedb09d4b49637c51d31284b4930c5ca9b72e5d83f4adfb05b4000c686、
binary SHA256=a0c483e53d2b8b5d5040b12fcd4a7fa121ad8d7208d90cc15ed364f7b1c7dc57。

稼働appの旧llm補助PID 9980へ終了を試みた時点で、対象は既に終了しており再起動操作は実行されなかった。
稼働app本体は差し替えていない。S63の7環境変数と実コーパスが未配置のため、配布packageの更新は未完了。
汎用test:e2eは別app起動・仮想mic/音声出力を伴うため稼働会議に対して実行せず、
音声変更は既存の実音声native replayと30分経過を模した同一経路回帰を証拠とする（speaker echo runlog参照）。

統合commit: 94c817e（masterへfast-forward済み）。Commercial関連7 file / 42 testもPASS。
統合後root docs checkerはPASS（既存reachability warning 84件）。
診断終了時に当該runの音声・原文・モデル出力を含む20ファイルを削除し、
rootの.local-diagnostics/aec-20260908-recurrence/deletion-receipt.jsonへ内容非依存の削除記録を保存。
アプリ本来のsession保存には触れていない。両作業worktreeは統合先の祖先であることを確認して撤去した。

## 2026-09-08 保存議事録への英語・韓国語混入

09:05開始会議の停止後minutes.mdは99,257文字、議題見出し1件、原文参照785件だった。
元の確定発言786件中、韓国語を含むme原文は4件で、議事録の韓国語4箇所と一致した。
今回は原文への縮退が直接の混入経路であり、モデルの生成言語切替だけを原因とはしない。

修正は失敗原文の議事録本文への転用禁止、出力文字体系の矛盾検出と一度の再生成、
再失敗の指定言語通知・根拠ID保持、全保存粒度の共通生成、言語revision変更後の旧結果排除。
保存時に欠落していた未解決の問いも全粒度へ描画する。
検査は未知のラテン文字言語間や意味的正しさの完全保証ではない。元の文字起こしは変更しない。

変更前の負例（原文が本文へ現れる、異言語を採用する、旧言語の生成が遅着して表示される、
標準/簡潔保存が原文台帳になる、未解決の問いが保存にない）は各testで失敗を確認した。
修正後の重点5 file / 29 testとtypecheckはPASS。
全体は234 file PASS、packaging native検査の1 testだけ同時実行中に5秒timeout。
単独再実行はpackaging24/24 PASS。後続のlanguage revision変更は関連4 file / 46 test PASS。

製品横断のscreening結果はroot docs/audits/PRODUCT-SPEC-SCREENING-2026-09-08.mdを参照。
出力予算・明示的再生成のserver契約不整合は実routeと模擬money/providerで再現し、
実外部送信・実課金は0。金銭契約は今回変更しない。

会議全量の再生成は11:06開始、11:57頃終了（約51分、ローカルApple FMのみ）。
786発言を216 source chunkで処理し、初回266呼び出しでは241発言が未要約。
成功cacheを再利用した二回目まで合計393呼び出し、最終でも190発言が未要約だった。
これは詳細議事録の完全性・実用速度の合格ではなく、全量時の品質課題を示す。
処理開始時点の検査器は後続の短い英語節検出追加前だったため、現在のmain検査器で再検査した。
残留英語4行を意味を保った日本語へ手動翻訳し、本文のHangul 0・明白な言語不一致0を確認。
意味的正確性の全件評価は未実施。元文字起こしのSHA256は変更前後で一致した。

11:58にsession/legacy両minutesを非上書きbackup付きで修復。アプリ本来の保存には議事録だけを置き、
engine/dist/repaired-minutes/meeting-20260908-090556.mdには議事録→文字起こし全文を保存した。
冒頭に未要約190/786発言と意味的正確性の未検証を明示した。
minutes SHA256=d57899ba6b1af2c19d79d0ae0b411dc8853b5269fd2a4aaf4661577042c7edc1。
全文付きexport SHA256=e309c7034c641094a96ad14cc557aa5ad457ab3e7996255f7b7811077f19eda3。
診断用の生成本文は削除し、.local-diagnostics/minutes-language-20260908には内容非依存のreceiptのみ保持する。
修復した会議成果物と復元用backupは保持する。
両editionのcompileはdist/minutes-language-fixへ保存し、稼働中appの置換とは区別する。


## 2026-09-08: ローカル会議タイトルの復旧 (S31-4 / AP-70)

全文議事録の完了後に命名する依存関係と、発言数だけで制限していたタイトル入力を修正。
Personal/Commercial共有経路で命名を先に保存・通知する。共通TitleGeneratorのローカル入力を
最大10発言・1,800文字に制限したため、既存移行処理の過大入力も同じ箇所で直る。
手動命名は保存時の既存判定で保護する。全文議事録や文字起こしの保存内容は短縮しない。

修正前の再現テストは3件FAIL(命名未開始2件、入力上限超過1件)、修正後は関連7件PASS。
実Apple FMで合成100発言・675,000文字から「製品発売計画のレビュー」を1,046msで生成。
証拠はengine/dist/hotkey-claim/evidence/title-local-real.log。これは実ローカルAIの確認であり、
実音声での会議終了操作や配布appを更新した証拠ではない。現在の配布appは旧版のまま。

最終全体回帰237 file / 2183 test PASS、4 skip。型検査、両edition compile、Commercial関連22件PASS。
worktree合成ルートの文書検査はserver/lanes/v2-build.md参照切れ5件でFAILだったが、
統合後の製品ルートでの最終検査はPASS(335 Markdown / 236 metadata ID / 2 manifest、既存警告84件)。


## 2026-09-08: 90分会議の生成時間の原因調査

**判定**: 約51分という実測は実用速度の合格ではない。ローカルAIの不可避な限界と断定せず、
不要な再生成と小さい分割ごとの生成負荷を先に解消する。今回は原因調査であり、性能改善の完了報告ではない。

### 稼働中アプリと修復処理の区別

13時台のread-only調査で、稼働中Personal app PID64079の子プロセスにllm-appleはなかった。
native UIには「議事録を保存しました。」と表示されており、生成中表示の残留は観測しなかった。
stdout/stderrは/dev/nullで、旧アプリでの各要求時間・失敗回数は事後復元できない。
11:06〜11:57の約51分・393呼出・未要約190/786は、上記の**修復用再生成**の記録であり、
旧アプリ内の手動書出しの所要時間と混同しない。対象保存ファイルの更新は11:58だった。

配布asarの`out/main/index-BJo1RFL3.js`を読み取り、詳細生成の直列chunkループ、
最大4,800文字の入力、ローカルでも最大3,000出力token、自由JSON生成を確認した。
入力予算と自由JSONの問題は上記の実機調査で観測済みであり、mainの型付き生成と
小さい入力への変更はまだ配布appに入っていない。

### 現行mainで再現した不要な再生成

再現器: `node --import tsx scripts/diagnose-minutes-workload.ts <session directory>`。
segments.jsonlだけをread-onlyで読み、AI応答は成功した仮要約へ置換する。外部通信、AI起動、
元会議の変更、会議本文の出力は行わない。日本語出力・空briefで生成負荷の構造だけを調べる。
意味的品質やモデル速度のベンチマークではない。

対象meeting-20260908-090556、source SHA256=e349bd477c0c7d8b51b34e0f9436ce2efa5f4a42de3ab834de681f8a185507fe。
イベントを畳んだ後の確定785発言・原文110,534文字、破損行0。
以前の修復receiptの786件と今回の確定filter後785件は集計条件が異なるため同一値としない。

| 経路 | AI呼出数(模擬) | AI待ちを除くwall時間 |
|---|---:|---:|
| 初回の詳細生成 | 216 | 2,188ms |
| 同じ生成器で再表示 | 0 | 2,080ms |
| Live生成済みの内容を保存 | 216 | 2,201ms |
| 同じ保存用生成器でもう一度保存 | 216 | 2,388ms |

結果receiptは`engine/dist/minutes-performance/evidence/workload.json`。

**主因1: 経路間で成功結果を共有しない。** Liveは自分のDetailedMinutesGeneratorにcacheを持つが、
MinutesGenerator.generateは毎回new DetailedMinutesGeneratorを作る。会議終了の自動保存と
手動exportも別々にnew MinutesGeneratorするため、同じ全文を再度AIに渡す。
保存ボタンを再度押すだけでも再生成する構造は旧配布版と現行mainに共通する。

**主因2: 書出しの副作用でLive生成も起動する。** exportMinutesはrefreshLiveMinutesNowを呼び、
その結果を使わず別の保存用生成を始める。未更新材料があると両方が同時にAIを使う。
二重起動のコード経路は確認できたが、当該旧アプリの過去実行での競合時間はログ不在で未計測。

**主因3: 多数の小さい直列生成と再試行。** 現行localは1,000文字/450 tokenのsource予算に
毎回指示と型schemaを付け、最大900 tokenの詳細を生成する。全量216分割を直列に処理し、
出力言語不一致なら再試行する。約51分の実修復では再実行も含め393要求になった。
小さい入力はcontext超過対策なので、単純に拡大・無制限並列化する修正には品質保証がない。

### 改修の優先順位

1. 会議単位の成功したsource要約をLive/終了保存/exportで再利用し、終了時には未処理・変更部分だけを処理する。
   cacheの同一性には原文・言語・brief・model/provider・schemaを含め、手動再生成と次会議を区別する。
2. 書出しを完成文書の保存にし、Liveの別生成を副作用で開始しない。同時要求は同じ生成結果を待つ。
3. 型付き出力の重複項目・分割幅を実会議の短い代表区間で比較し、品質と網羅性を保つ範囲で1要求を軽くする。
4. 進捗と未要約件数・要求時間をcontent-freeで記録し、遅い/失敗/完了を区別できるようにする。

この優先順なら会議全文を短縮して速く見せる必要はない。90分全量での改善後実測は未実施。


## 2026-09-08: 議事録の重複生成を解消 (S49 / AP-71)

上記調査の主因1・2を実装で解消。ListenPipelineが会議単位のMinutesGenerationCacheを所有し、
LiveMinutesGenerator/MinutesGeneratorの全instanceに共有する。成功結果とin-flightだけを再利用し、
失敗分は次の要求で再試行する。出力粒度は生成結果の投影なのでAI再呼出を要求しない。
同じローカルApple modelでは別laneのclientでも再利用でき、cloudでfast/quality modelが異なる場合は
混用しない。keyにはlocal/provider/model・言語・brief・source prompt・schema/rebuild revisionを含める。

exportはLiveの全体更新を起動せず、同じsource生成を待つ。新会議は別cacheを所有し、
旧会議の終了保存はタイトル待ち中に会議やproviderが変わっても旧cache/providerを保持する。
export本文・言語・briefも開始時snapshotから保存する。
未成功・変更sourceだけが生成対象。初回生成のchunk幅・native schema・出力予算は品質を守るため変更していない。

再現器`diagnose-minutes-workload.ts`を共有cache経路へ更新した。同じsource SHAで785確定発言・
110,534文字、初回216要求、Live再表示0、保存0、再保存0。AIを模擬したデータ整理・描画は各約2秒。
これは原文を削って得た高速化ではなく、変更前と同じ全216chunkの成功結果を再利用した結果である。

実機検証は`node --import tsx scripts/verify-minutes-reuse-local.ts`で合成3発言を実Apple FMへ渡した。
初回1要求・9,641ms、保存1ms、保存/再保存の追加要求0をassertした。生成内容の発売月も保持を確認。
90分全量を実AIで再生成する速度試験は繰り返していない。未処理部分が多い場合の残り時間は
その生成量に依存し、この修正を「常に1msで90分会議を要約」と解釈しない。
証拠は`engine/dist/minutes-reuse/evidence/`に保存する。

新規回帰6件は修正前FAIL。共有・in-flight・失敗再試行・入力境界・manual rebuildを修正後PASS。
Listen呼出側の2件を追加し、Commercialの関連44件PASS。実機スモークが開発用llm-appleを自動buildしたため
最初の全体回帰ではnative receipt不一致のpackaging2件がFAILした。正規native buildで記録を再作成し、packaging24/24 PASS、最終全体238 file / 2191 test PASS、4 skip。
型検査・Personal/Commercial compileはPASS。

ソースを両editionへ反映するが、稼働中の旧配布appは置換していない。既存S63実音声corpus gateの
未完了は本修正で迂回しない。cacheは会議中のメモリ内だけで、次会議・アプリ再起動を跨ぐ永続cacheは追加しない。


## 2026-09-08: Local/Cloudの生成方式分離案（提案・未実装）

OWNERの希望は「Localは端末の制約内、Cloudは品質最優先」。以下は設計相談への推奨案で、
クラウド方式変更やモデル変更を承認済みの現行仕様へ昇格させるものではない。
Personal/Commercialというeditionの区分と、Local/Cloudという処理方式は別軸で扱う。

- 共通にするのは会議原文、発言ID、言語、生成物の保存/再利用/同時要求統合、根拠の検証。
  生成アルゴリズムとmodelのcontext/output予算は処理方式ごとに選ぶ。
- Local: 会議中の小分割要約を蓄積し、終了時は未処理・訂正chunkだけを生成して構造的に編集する。
  端末内で全会議の再生成を保存の前提にしない。未要約は明示し原文で補ったふりをしない。
- Cloud: 会議中の速報は差分更新。終了時の完成版は、最終原文全文+発言ID+議題から高品質modelで
  会議全体を一度に編集する方式を基本とする。Live要約を唯一の入力にせず、途中の誤解・撤回・
  決定の変更を原文から再評価する。これは品質のための別生成工程なので、今回撤去した同じchunkの無駄な再処理と区別する。
- 全文が安全な入力予算に収まらない場合だけ話題/時間単位で分割し、根拠付き中間記録と必要原文を
  上位編集へ渡す。単純な短縮要約の連鎖は重要情報を落とすため避ける。
- Cloudの完成版も保存済みならexportは追加AI呼出不要。入力/言語/model/編集方針の変更や
  明示的再生成だけ別jobにする。完成版のidentityはLive版と分け、Live cacheで最終品質工程を省略しない。
- 一括入力だけで品質を保証しない。十分な出力予算を確保し、採用/撤回、条件、担当/期限、
  未決事項、冒頭/中盤/終盤の主要論点について根拠と欠落を検査し、問題部分を原文から補修する。

現在のmainではCloudもappleFm由来の文字数上限を使い、Commercialはfast/qualityが同じmodelかつ
30秒timeoutである。既知S10の出力token名不整合も残っている。採用時はengineだけでなく
serverの入力/出力/timeout/予約契約を合わせ、長文の受理と最終品質を検証する必要がある。
最適値は今回の90分会議と、話題変更・途中訂正・決定変更を含む会議の比較評価で決める。
本提案段階では外部AIへの会議送信、model呼出、課金設定・生成経路の変更は行っていない。


## 2026-09-08: Localでも終了後数分を品質向上へ使えるか（実測・設計相談）

OWNERは、Localでも会議終了後の処理が数分なら待ち時間を許容し品質を優先したいと表明した。
「Localは終了時に機械的に結合するだけ」という前節の提案に固定せず、終了後の全体編集を検討する。
以下は計測と推奨案であり、最終編集の製品実装や90分全体の品質合格を意味しない。

Apple公式context管理資料をContext7の公式索引から再確認。現行on-device modelは4,096 token/session、
指示・入力・schema・出力をすべて含む。資料入口はroot source register SRC-71。
全文を1要求で渡せない制約は待ち時間では解消しない。これは現在採用しているAppleモデルの制約であり、
全ローカルモデル共通の上限ではない。このMacはMac17,6 / 128GiBで、別の長文対応モデルの比較余地はあるが未測定。

計測器: `node --import tsx scripts/benchmark-local-minutes-finalization.ts <session directory>`。
対象meeting-20260908-090556の確定原文110,534文字を本番のchunk生成へ渡して216要求を抽出し、
区間index 0/43/86/129/172/215だけを実Apple FMへ送った。全文・生成本文は出力/再保存せず、
read-onlyで時間・文字数・根拠参照数のみを計測した。外部送信・稼働中アプリの変更は0。
入力の簡易推定は34,380 token（Appleの正確なtokenizerによる計数ではない）。

| source区間 | 所要時間 | 限定的な構造・言語検査 |
|---|---:|---|
| 0 | 8,211ms | summary根拠4/4、文字体系矛盾なし |
| 43 | 6,116ms | 3/3、文字体系矛盾なし |
| 86 | 8,890ms | 4/4、文字体系矛盾なし |
| 129 | 7,253ms | 3/3、文字体系矛盾なし |
| 172 | 14,311ms | Generable deserialize失敗 |
| 215 | 8,646ms | 5/6。1根拠がsummary未参照、完全性合格ではない |

平均8,904.5ms。216要求への単純外挿は約32.1分（再試行なし）。サンプル6件の概算であり、
終了後に全量を再実行した実測値ではない。前の修復実測約51分は393要求・再試行を含む。
現行方式でゼロから90分の原文を数分で詳細化できるという証拠はない。

有効な5区間のsummaryから作った852文字のメモを1要求で再整理する限定試験は6,643msだった。
日本語902文字の出力を得たが、指定300文字を超過し、意味的正確性・欠落は未評価。
従ってこれは最終編集の実装合格ではなく、小さい再整理要求の速度測定に限る。
実測ログはengine/dist/minutes-final-timing/evidence/、同じsource SHAと導出値を保存した。

**推奨案**: Localも「会議中の原文要約蓄積→終了後の話題横断整理→重要な決定/撤回/条件の原文照合」
を持つ。終了後3〜5分を設計目標にすることは可能だが、まだ全90分で速度・品質を満たした値ではない。
詳細の根拠付き記録を保持したまま全体の編集層を追加し、短いメモへの圧縮だけで元の詳細を置換しない。
未処理sourceが多い場合はその消化時間が上乗せされる。時間を待つだけでAppleモデルの能力が
Cloud相当になるとは判断しない。長文対応の別local modelについては別途実Mac比較が必要。


## 2026-09-08 — Apple local最終編集（方式3）

OWNER採用の方式3をPersonal/Commercial共通の保存経路へ実装した。Liveの原文要約を再利用し、
保存時だけ階層的な全体整理と決定変更候補の原文照合を追加する。Cloud経路は変更しない。
原文要約の未処理分に60秒、全体に300秒の予算を持ち、期限・言語不正・生成失敗では部分結果と
未完了通知を残す。全話題の詳細と原文参照は保持し、全文の再生成を完了条件にしない。
同一会議の成功した中間編集もcacheへ残し、再保存で繰り返さない。

実装前のredはLocalMinutesFinalizer未実装で失敗。境界テストは8件で、後半の話題投入、
架空参照の拒否、原文が否定する候補の破棄、ja/zh、Cloud非変更、再利用・共有Live待機の期限を検証。
Apple nativeは小さいedit/check schemaとAbortSignalを追加。cancel後に次要求が進むことを確認した。

実機の入力は既存90分会議の修復Markdownから再構成した378話題で、Liveの完全replayではない。
初回は3回目のGenerable deserialize失敗で19.8秒で停止したため、区間単位の再試行/継続へ修正。
次の試行は240,001msで35要求、予算切れで部分整理6,442文字を保持した。ここでは完了を主張しない。
通常説明まで照合候補を増やす挙動があったため、promptで候補を明示的な撤回・変更に絞った。native配列上限1では実機生成エラーが
再現したため、動作した上限2を保持する。照合結果は内部判定に使い、自由生成された説明文を
表示せず、入力言語検査済みの候補文へ原文照合済み参照を付ける。最終測定と検査ログはengine/dist/local-final-edit/evidence/に保存する。

全体回帰は239 files / 2,200 PASS / 4 skipped。実機生成と全並列テストの同時実行時には既存包装検査の
5秒timeoutが起きたため、テスト条件を変えずmaxWorkers=4で全体PASSを確認した。
版の互換テスト15 files / 200 PASS。型検査・Personal/Commercial compileを実施。
実音声の再現やS63 OWNER corpus gateの充足を示す検証ではない。起動済みの旧packageは更新していない。

最終の長時間測定は193,026ms（約3分13秒）、378話題から32編集要求+6原文照合要求、
provider失敗0、全体整理81文字と原文照合済み6項目を生成した。照合候補が上限を超えたため
`complete=false`で未完了注記を保持した。全議題の詳細を81文字に置換した結果ではなく、
元の詳細に追加する全体整理だけの文字数である。全体の意味的品質・recallは未採点。
この測定後、同じ6件の照合枠は後半の候補を優先し、大きすぎる候補が照合可能な候補を押し出さない
よう並べ替えた。最終差分は関連14テストと合成実機smokeで確認する。3分13秒は保存済み要約の
再構成に対する測定であり、原文未処理分の消化やアプリ終了保存の全経路を含む保証値ではない。

最終コードの合成実機smokeは4,171ms、2話題・編集1要求+照合2要求、`complete=true`、
日本語の全体整理と原文照合済み2項目を確認した。native source SHAは
`ae73f24611e428bbe5db26f2e5bf7fd91a41cf2ed0ecaaa48ef62a7eb3f9299b`。
worktreeの合成root文書検査は既知のserver `lanes/v2-build.md`欠落5件で失敗するため、
統合後に実rootで検証する。server文書は変更しない。


## 2026-09-10 — 稼働中Liveの発言羅列と品質の再点検

ユーザー画像で「うんうん」が現在論点に入り、原文全行が主張一覧に出ることを確認した。
稼働中アプリは旧台帳投影、master `6a39035`は原文chunk要約への移行後だったが、
R9/S21には旧規定が残っていた。要件をR9(v4)、表示仕様をS21(v3)/S49-2aへ揃えた。
現在の候補から未使用の旧台帳・抽出器・旧投影テストを削除した。

### 観測・修正

- sourceから全発言をpointにする旧設計を廃止。意味を持つ原文は維持し、相づちだけで独立議題を作らない。
- A→B→Aの議題再訪と未要約通知が現在論点になる反例を修正。現在論点は有効な議題の最終原文時刻から導く。
- 原文IDの実在は出典検証であり、意味の保証ではない。実Apple FMで未決事項の決定化、作業欠落、
  架空の2025年日付、他の根拠話者IDへの誤帰属を観測。否定の決定候補、根拠外話者ID、原文にない期限を受理しない。
- native schemaの重複した要旨欄を減らし、相づちだけなら議題0件を許す。具体的な作業・未決事項を優先して生成する。
- 部分的な要約漏れは原文IDから欠落範囲だけ一度補完する。同じ全量を再送して議題を重複させない。
  再試行しても失敗なら未要約状態を表示。未知ID混在の出典集合を拒否する。
- 要約は見出しと本文、決定・作業は先に表示。原文の話者・時刻は展開式の参照へ移した。
  最終更新時刻と未要約状態を表示し、コピーを含む操作見出し・担当/期限ラベルはja/enに対応。
  狭いパネルでのタイトル折返し、過剰な字下げも実画像で確認して修正。

### 検証と限界

- `liveMinutesUsability`の初回は3 FAIL/2 PASS。議題再訪・未要約分離・相づちを実際に再現。
  追加の否定決定・架空期限・混在根拠・話者誤帰属を含む関連6 files/39 tests PASS。
- `verify-live-minutes-quality-local.ts`は架空の6発言を実Apple FMへ渡す。単なる応答モックではない。
  途中の出力は品質未達として採らず、最終の26,319msの出力を目視確認した。
  採用は未定、評価例の比較、金曜日までの三件準備、費用未決を保持し、相づちの議題化・架空日付なし。
  原文や模擬応答を期待文に差し替えず、生成物はローカル`/tmp/live-minutes-quality-native.json`に保存。
- Personal実Electron E2EはPASS（3.2秒）。実モデルの模擬出力を表示し、ja/en・light/dark・出典開閉・
  未要約表示を確認。画面は`test-results/live-minutes/`へ保存して目視確認。
- 両edition compile/typecheck PASS。全体回帰と失敗項目の切り分けは下記へ追記する。
- この固定例は全会議・全言語での意味正確性を保証しない。要約は生成モデルの出力であり、
  長い会議のchunkをまたぐ決定撤回・質問解決の統合品質は今回の実モデル試験では未確認。
  Native品質とUI検証、インストール済みアプリ更新を同一視しない。S63の音声翻訳遅延REDは別途継続。

最終回帰: 通常並列では2205 PASS/4 FAIL/4 SKIP。失敗はacousticEcho/packaging 2件/speakerEmbedLifecycleの
タイミング検査で、当該3 filesを同時実行1にして46 tests PASS。同条件の全体は241 files/2209 tests PASS、
既存4 SKIP（113.23秒）。補完失敗時の部分保持と中国語の追加反例は関連39 testsで確認した。
Native helper source/receiptを再生成して一致を確認し、Personal/Commercial compileとtypecheck、root docs checker PASS。

Personal CIではElectron未導入環境で新規2 test fileのimportが失敗した。JSON抽出がllm.ts経由で
Electron runtimeを読み込む依存があったため、純粋なjsonOutputへ移し、全同種consumerを切り替えた。
configからのedition adapter参照はテスト境界で定数だけに置き換え、Electron本体をimportしたら失敗する負の制御を追加した。
テストをskipせず、生成処理をElectron本体なしで検証する。

統合完了: engine PR #20/#21はmaster `3afc7d34b7f83d773b33d5f32fe67d55edbf842f`へ統合済み。
Personal PR #3はmaster `26fcbda56961b36dc394e2db0d3a210d0aaa6807`へsquashマージ済み。
同期元`6284ed11d15424892a23b602b243a75c4aaf219a`、379 managed files、
同期タグ`upstream-engine-6284ed11d154`をPersonalマージcommitへpushした。両repoの必須CIはPASS。
Personalは23 files/222 tests、typecheck、compile、boundary、bundle-only preflight PASS。
実機インストールは未更新。稼働中の通常終了・保存についてユーザーの回答を待ち、S63の再検証と更新を継続する。


## 2026-09-10 — 区間をまたぐ撤回の再現と不採用の試行

`codex/meeting-runtime-rebuild`で架空の8発言（論理時刻0〜35分、実35分soakではない）を3 source chunkへ分け、
実Apple FMに渡した。冒頭の「十月一日公開・予算百万円」に対し後半で「十月一日公開を撤回・公開日未定・予算維持」と発言する。
`scripts/verify-live-minutes-quality-local.ts --revisit`が再現入口。ユーザーの実会議本文は使っていない。

基準runは109,314msで8話題を生成したが、撤回済み公開日が決定事項に残った。
日本語summaryへの短い英文混入も観測した。単なる根拠IDの存在やtopic数の合格では、この誤りを検出できない。

後続の原文と候補の原文を`minutes-check-v1`で照合する試行は165,180ms・10要求・未要約0だった。
公開日は削除できた一方、変更のない予算を含む項目や未解決の問いも削除した。
「公開日が消えた」だけを期待するassertionは合格してしまったが、全出力の点検で不採用にした。
主張を日本語の単一命題にした4件の追加試行でも、予算維持と保存先未定を変更済みと誤判定した。
原文引用・理由・状態enumを順に生成するnative schemaの追加試行も、4件すべてをsupersededとして不合格だった。
追加照合処理とnative schemaは本番差分から撤去した。既存の保存時最終編集も意味の保証とは扱わない。

今回残した修正は、短い英文混入の検出と、別発言を挟んだ同一原文の再採用を重複除去しない変更。
変更のない予算・未決事項を保ったまま撤回を反映する機能は未解決であり、実装済みとは記載しない。
合成出力は`/tmp/live-minutes-revisit-native.json`、追加実験は`/tmp/minutes-revision-probe.json`と
`/tmp/minutes-revision-enum-probe.json`。前者は最後の照合試行の結果であり基準runの成功証拠ではない。


同日追加の全原文→現在状態、前状態＋差分、原子的な一事実ずつの生成も不採用。全原文の型付き生成は13,759msで撤回と予算維持を同じ決定へ混在させ、差分更新は12,305msで後続原文の段落を作業/決定へそのまま複写した。日本語の原子的生成指示も、非構造化出力は4,395msで撤回済み日付を残し出典IDを欠き、型付き出力は13,481msで公開日未定と予算維持を結合し保存先の問いを欠落させた。単一命題と後続原文だけの4照合も、公開日の正しい変更判定に加え、予算・保存先・FAQを誤って変更扱いにした。プロンプトの文体だけの試行継続は止め、これらを本番へ追加しない。

合成データだけの実験入力と出力は`/tmp/minutes-current-state-probe.ts`/`.json`、`/tmp/minutes-atomic-state-probe.ts`/`.json`、`/tmp/minutes-sentence-probe.ts`/`.json`。この日本語の固定反例から全モデル・全言語の能力を一般化しない。段落内の事実を分けて変更対象を保持する表現と、その意味更新を実行できるモデル能力の両方が残る論点である。
