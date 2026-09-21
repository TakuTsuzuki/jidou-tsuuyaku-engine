---
id: engine/language-settings-v2-implementation-plan
type: handover
status: deprecated
tags: [stt, translate, simul, consecutive, ui, billing, e2e, release]
updated: 2026-09-21
---

# Language Settings V2 — 実装計画（Fableレビュー反映済み最終版）

> **役割**: 言語設定V2の実装履歴と旧工程の保存。現行の実装指示ではない。
> **更新条件**: 過去計画の訂正が必要なとき。現在地は [HANDOVER](docs/HANDOVER.md)、未完タスクは [TASKS](docs/TASKS.md)。
> Phase 1〜9の旧手順を再実行しない。Phase 10の残件も現行 [SPECS](docs/SPECS.md) と [CORE-1](docs/PRINCIPLES.md#core-1) で再評価してから着手する。
> 以下のCore 12/Whisper・指定レビュアーへの停止・固定工程は当時の前提であり、現行規則を上書きしない。

## 保存された実装計画

> **現在地(2026-09-05)**: Phase 1〜8は完了しmaster統合済み(2026-08-24)。Phase 9(composition root分割)は2026-09-06完了(SPECS S65)。残るのは
> Phase 10の一部(P10-4/5/7はowner裁定待ち、P10-6は部分解消、P10-8は待機)。現在地の正は[HANDOVER §1](docs/HANDOVER.md)。
> **目的**: [言語設定V2設計](../docs/product/LANGUAGE-SETTINGS-V2.md)を、既存の録音・文字起こしを
> 壊さず、TDDと小さなcommitで実装する。
> **対象**: engine。root contractはallowlistと証跡台帳だけを同期する。server/driversの挙動変更は対象外。
> **実装者向け結論**: 57言語基盤を縮小改造しない。V2の小さなpreferences pathを横に作り、Startを先に
> 音声単独でgreen化し、UIを切り替え、最後に旧pathを削除する。
> **着手gate（satisfied）**: [Fableレビュー結果](../docs/audits/FABLE-LANGUAGE-V2-IMPLEMENTATION-REVIEW-RESULT.md)
> が作成され、blocking Class A/B=0、FQ-01〜15裁定済み。本書はDEC-V2-01〜11を反映した実行版である。
> 本書にない設計判断が必要になったら**実装せず停止し、Fable/ownerへ返す**。「合理的に見える解釈」で
> 進めないこと。それが今回の事故の原因である。

## 0. 絶対ルール

### 0.1 今回守る原則

- CORE-0: 類似箇所を列挙してclass単位で直す。
- CORE-1: 録音/STT、翻訳、TTS/送出、課金を相互にブロックさせない。
- CORE-2: captureとAudioJournalを言語設定の結果で止めない。
- CORE-3: 言語設定変更で既定audio deviceを操作しない。
- CORE-4: STTへは具体言語または明示`auto`を渡し、省略しない。
- CORE-5: `ja/en`だけを条件分岐にハードコードせず、exact 12 allowlistを唯一の正にする。

### 0.2 禁止

- 既存dirty worktreeをstash/reset/checkout(-f)で破壊しない。
- 既存変更を「整理」の名目で一括formatしない。
- 旧57言語generatorをその場でV2のruntime ownerにしない。
- 新しいDB、検索index、汎用state-machine library、DI containerを追加しない。
- AudioRuntime/BillingRuntime/UiIpcRegistryへの物理分割をPhase 1〜8のchangeへ混ぜない
  （分割は**Phase 9で一括実施**する。owner裁定2026-08-22、DEC-V2-12）。
- fixtureだけでStart成功を主張しない。`JIDO_E2E` appをproduction Personalとして見せない。
- target 12をqualification前に全件select可能にしない。
- 型の不足を`as` castで隠さない（LF-17の対象。既存castは`index.ts:542-545`にあり、Phase 4で解消）。
- 本書のLF契約・表にない引数、戻り値、copy、保存形式、retry方針を発明しない。

### 0.3 commit規律

1 packet = 1 commit。音声・言語・課金・UIを同一commitへ混ぜない。各Phaseはテストgreenを確認して
独立commitにする。一つの巨大commitは禁止。

## Phase -1 — worktree保全（DEC-V2-10。全コード変更の前提）

現在のdirty worktree（root 41 / engine 150 / server 44、2026-08-22実測）を次の手順で保全する。
**この手順以外の git 操作でdirty treeへ触れない。**

1. repo毎（root、engine、server）に実行:

   ```bash
   git switch -c rescue/pre-language-v2-20260822
   git add -A
   git commit -m "wip: pre-language-v2 checkpoint (unreviewed mixed work)"
   ```

2. 3 repoのrescue commit hashをrunlog（`docs/runlogs/RUNLOG-LANGUAGE-V2.md`を新設）へ記録する。
3. 各repoで`rescue/pre-language-v2-20260822`から`feature/language-v2`を分岐し、以後の作業は
   そのbranchで行う。
4. driversはdirty 0件のため操作しない。

**分岐元の裁定（レビュー結果DEC-V2-10）**: feature branchはrescue tip（WIP込み）から切る。
理由: (a) 旧動作版のcommitは未特定（bisect不能）、(b) 検証済み修正（settings.tsのcloud切替、
audioSelfTest.tsのready待ち、build/codesign）がWIPにのみ存在し、対象fileが他のWIPと交錯している、
(c) V2のPhase 1〜8が問題領域（wizard/catalog/Start gate）をテスト付きで系統的に置換・削除するため、
WIPは進行に伴い「レビュー済みか、削除済みか」のどちらかへ収束する。
**fallback**: Phase 0のbaselineでfeature branchがbuild不能・unit red・実機Start経路が想定より悪い場合は
停止し、既知good探索とWIP採掘（cherry-pick方式）への切替をownerへ提案する。

5. serverの稼働relayが**どのcommit/状態のコードで動いているか**をrunlogへ固定する
   （dirty状態でdeployされた形跡があればその旨を記録。本計画ではserverを変更しない）。

## Phase 0 — baselineと安全境界

### 証拠固定（コード変更なし）

- [ ] `git status --short`（3 repo）と rescue/feature branch hashをrunlogへ保存。
- [ ] `npm test`、`npm run typecheck`、`npm run check:docs`、`npm run build:personal`の結果を保存。
      build不能ならPhase -1のfallbackを発動。
- [ ] `language-capabilities.json`のlanguages/pairs/status件数を保存（レビュー時実測: 57/48/全suspended）。
- [ ] production-like Personal（`JIDO_E2E`なし、clean userData）で起動し、**cockpit到達可否**とStart結果、
      audio tap ready、STT event、AudioJournal fileを記録する。レビュー結果F-01により
      「cockpit到達不能」が期待される現状値である。この失敗の再現記録がPhase 4の対照になる。
- [ ] **言語・capability系IPC channelの全列挙**（renderer→main、main→renderer）をrunlogへ保存する。
      `src/shared/ipc.ts`からgrepし、各channelに「V2後の処分（維持/shim/削除）」を記入する。
      LISTEN_SET_LANGSだけが対象という仮定を置かない（DEC-V2-06の棚卸し）。
- [ ] audio self-testの実測: 内蔵mic/BT/USBの3構成で`peak`実測値を記録する。測定手順を固定:
      tone=既存`selfTestTonePcm`（TONE_RATE、400ms）、listen窓=700ms、値=int16絶対値peak。
      現閾値655の妥当性を判定し、F-16のcloseまたは閾値変更packetを起こす。
- [ ] 全実機記録に環境dump（`env | grep -i jido`、packaged/unpackaged、edition、userData path、
      provider real/mock）を含める。fixture env残留のshellで「production smoke」を実行しない（F-24）。

### 受け入れ

- baseline failureを新実装のfailureと混同しない。
- current Startが失敗する場合、その失敗を再現するtestをPhase 4より前に追加する。

### commit

コード変更なし。runlogのみ `docs: capture language-v2 baseline`。

## 1. 完成形のファイル境界

### 1.1 新規

| file | responsibility |
|---|---|
| `src/shared/coreLanguages.ts` | `CORE_LANGUAGE_IDS`(12)、`SELECTABLE_LANGUAGE_IDS`(初版4)、型、ID validator、label/endonym lookup |
| `src/shared/languagePreferences.ts` | V2型、parser、locale mapping(全対応表)、pair変更純関数、V1 migration |
| `src/main/language/LanguagePreferencesStore.ts` | V2 file atomic read/write、revision CAS、mutex |
| `src/main/language/LanguagePreferencesService.ts` | hydrate、command直列化、snapshot publish、system再計算 |
| `src/main/audio/recordingStartInput.ts` | LF-13純関数。`RecordingStartInput`型のowner |
| `tests/coreLanguages.test.ts` | allowlist、metadata、一意性、SELECTABLE⊆CORE |
| `tests/languagePreferencesV2.test.ts` | locale/migration/pair pure tests |
| `tests/languagePreferencesStore.test.ts` | atomic write、CAS、corrupt/failure、mutex |
| `tests/startWithoutTranslation.test.ts` | Startと言語/翻訳/billing gateの分離 |
| `tests/languageSettingsV2.test.tsx` | Header/Settings/notice/component tests |
| `tests/languagePreferencesRace.test.ts` | main単体の並行テスト（select変更×toggle×quota応答、DEC-V2-11） |

### 1.2 変更

| file | minimal change |
|---|---|
| `src/main/index.ts` | `app.getPreferredSystemLanguages()`をserviceへ注入、typed IPC登録、Startから旧language gateを外す、`recoverPurchaseSingleFlight`をlistening遷移購読へ移設、LISTEN_SET_LANGSを転送shim化 |
| `src/main/listen.ts` | `RecordingStartInput`（具体hintまたは`auto`）を受ける。preferences failureで停止しない。`setInitialCapabilitySelection`のnull許容化（`listen.ts:275-278`のepoch≠1 throwを除去） |
| `src/main/language/LanguageController.ts` | §8の公開API表へ縮退 |
| `src/shared/ipc.ts` | V2 snapshot/commandの既存namespace内定数だけ追加 |
| `src/shared/types.ts`ほか | LF-17: wire/型層のwave-4整備（`Lang`にko、`LANG_LABEL`ko、cast除去） |
| `src/preload/index.ts`とedition preload | typed V2 APIを公開。Personal/Commercial同shape |
| `src/renderer/src/main.tsx`・`src/renderer/src/language/LanguageProvider.tsx` | hydration gateを撤去しcockpitを常時render（Phase 4、F-02） |
| `src/renderer/src/components/HeaderBar.tsx` | V2の2 selectへ接続 |
| `src/renderer/src/components/language/HeaderLanguageControls.tsx` | V2 snapshot/commandへ単純化 |
| `src/renderer/src/components/language/SettingsLanguageSection.tsx`・`SettingsLanguageEditor.tsx` | 検索/57 checkbox/mode selectを2 selectへ置換 |
| `src/renderer/src/App.tsx` | setup route除去、other未選択notice追加、`persistSetting({myLang/meetingLang})`の言語書込停止（`App.tsx:681-690`）、LISTEN_STARTへの`expectedSnapshotRevision`送出停止 |
| `src/renderer/src/components/InterpretButton.tsx` | copyは既に`逐次通訳する`（実測済み）。feature guard表示の接続のみ |
| `src/main/settings.ts` | legacy `myLang/meetingLang`への書込経路を閉じる（読取はmigration入力として維持） |
| `src/renderer/src/style.css` | 2 selectのreflowだけ。新themeを作らない |

### 1.3 最終削除候補（V2 E2E green後のPhase 8でのみ）

- `LanguageSetupRoute`、`LanguageHydrationRoute`とsetup progress lifecycle
- `CapabilityMatrix.tsx`、Settingsの検索/checkbox/地域/matrix UI、`language/copy.ts`の不要copy
- runtimeで使わない57件generated union
- `enabledLanguages`、`preferredMode`、wizard step用renderer state
- LISTEN_SET_LANGS channel（DEC-V2-06の3段目）
- `index.ts:301-311`と`index.ts:1091-1107`のneeds_setup依存close/quit gate（F-14。quit経路テスト必須）
- `language-setup-progress.json`の処分（F-25。保持する場合は期限コメント）

旧V1 parserとlegacy ID tombstoneは最低1 release残す。V1設定fileは削除しない（次々回majorで削除予定）。

### 1.4 function contract matrix（裁定済み。amendにはFable承認が必要）

| ID / function | owner file | input | output / side effect | failure（closed union） | required tests |
|---|---|---|---|---|---|
| LF-01 `isCoreLanguageId` / `isSelectableLanguageId` | `shared/coreLanguages.ts` | `unknown` | type guard。副作用0 | 常に`false`、throw 0 | 12件true、selectable 4件、旧45/空/null/object false |
| LF-02 `canonicalizePreferredLanguage(raw)` | `shared/languagePreferences.ts` | raw macOS tag | **第1段のみ**: separator/case正規化+`Intl.getCanonicalLocales`+legacy置換(`in`→`id`)。canonical tagまたは`null` | malformedは`null`。第2段(script/region推論)を行わない | `_`、case、invalid、`in-ID` |
| LF-03 `mapPreferredLanguage(tag, selectable)` | 同上 | canonical tag、selectable集合 | 設計§6.1**全対応表**の行のみでProduct IDまたは`null` | 表外入力は`null`（次の優先言語へ） | zh-Hans-JP/zh-CN/zh-SG受理、zh-TW/zh-HK/裸zh拒否、pt-BR受理、pt-PT/裸pt拒否、es-419受理 |
| LF-04 `selectInitialPair(preferred, selectable)` | 同上 | 優先順raw tag列、selectable | `{selfLanguage, otherLanguage}`。**初回起動の1回だけ使用**（OD-1: 以後macOSを参照しない。再計算経路を作らない） | selectableに`en`なしは`english_unavailable` invariant error。空配列→`{en, null}` | ja、en+es、全非対応、target但しselectable外、順序保持、空配列 |
| LF-05 `changeSelfLanguage(current, next)` | 同上 | valid current pair、selectable next | selfだけをnextへ置換しotherを不変に保つ。next===otherなsame-language pairも正当。**next===selfはtyped no-op（write 0）** | unknownはtyped validation error | same-language、other維持、other=null、同値no-op |
| LF-06 `parseLanguagePreferencesV2(raw)` | 同上 | untrusted JSON value | `{ok:true, preferences}`または`{ok:false, reason}` | `reason`: `parse_error`／`future_version`（schemaVersion>2、**上書き禁止**）／`unknown_language`／`invalid_field`。全て§11のread_error経路へ | 全field、safe integer、unknown ID、future、v1MtimeAtMigration |
| LF-07 `migrateLanguagePreferencesV1(...)` | 同上 | `language-settings.json`値、`settings.json`のmyLang/meetingLang、OS列、selectable、V1 mtime | V2候補+review flag。優先順=**language-settings.json > settings.json pair > fresh**。primary採用時`source='user'`、再計算時`source='system'`。`v1MtimeAtMigration`を記録 | V1 rawを変更しない。読めない値は§6再計算 | core pair、旧zh alias、core外self/other、same pair、settings.json fallback、両方無し |
| LF-08 `LanguagePreferencesStore.load()` | main store | なし | **純read**（write 0）。V2→V1 migration候補→freshの優先でsnapshot素材を返す。**永続はしない**: fresh初期pairとmigration結果の永続はLF-10（hydrate）が**LF-09 save()経由で**行う（F-07の裁定は「save()という機構経由でのみ生成」であり「ユーザー操作まで永続しない」ではない。`v1MtimeAtMigration`記録・LE2E-10/17の再起動保持はこの初回永続に依存する） | corrupt V2は上書きせず`read_error`+raw保持。I/O errorも同様 | fileなし、V2、V1(2系統)、corrupt、I/O error、loadがwriteしないこと |
| LF-09 `LanguagePreferencesStore.save(next, expectedRevision)` | main store | validated V2候補、revision | mutex直列化→CAS→canonical bytes→temp write→fsync→rename→dir fsync→revision+1 snapshot。**V2 fileの初回生成はここだけ** | `stale_revision`（write 0）／write/fsync/rename failure（旧file維持）。**corrupt file上の修復saveは無条件上書き**: revision=1リセット、旧fileを`.corrupt-<timestamp>`へrename保存 | CAS、concurrent、crash before/after rename、修復save、mutex直列化 |
| LF-10 `LanguagePreferencesService.hydrate()` | main service | store、起動時OS列 | 1回だけload→**fresh/migration結果ならLF-09 save()で初回永続**→V1 mtime比較で`v1_modified_after_rollback` issue→snapshot publish。**V2 fileが既に在る起動ではOS列を使わない**（OD-1完全sticky。再計算しない） | failure snapshotを返しthrowしない（初回永続のsave失敗はephemeral継続+`save_failed` issue） | single-flight、fresh/migrationの初回永続、既存file起動でOS列不使用、mtime notice 1回制、late result |
| LF-11 `LanguagePreferencesService.execute(command)` | main service | validated typed command | mutex下save、成功snapshot publish。**成功したset_pair/set_self_languageはいずれも`source='user'`にする（otherのみの変更も含む）**。**handler deadline 8s**、超過でwrite abort+typed error | stale/save failure時旧snapshot維持。retryは同一revision base CAS、`stale_revision`時はreloadし値一致なら成功扱い（DEC-V2-09） | rapid 2 commands、same command、rollback、deadline、retry冪等、otherのみ変更でsource='user' |
| LF-12 `registerLanguagePreferencesIpc(ipcMain, service)` | main IPC registry | Electron IPC owner、service | handleを各channel 1回登録。renderer側は**10s timeout**（preload/renderer実装に明記） | duplicate/invalid sender/payload拒否（typed error、throwで応答を欠かさない） | Personal/Commercial shape、unknown payload、double register、timeout時のUI復帰 |
| LF-13 `buildRecordingStartInput(settings)` | `src/main/audio/recordingStartInput.ts`（純関数） | audio settings | audio開始条件だけを返す。言語preferencesや別`sttHint`を複製しない | preferences状態と独立。`ListenOptions.myLang/meetingLang`だけをSTT言語のSSOTにする | loading/corrupt/other null/capability 0/quota 0で同一audio input |
| LF-14 `startRecordingCore(input)` | existing Listen/AudioRuntime | `RecordingStartInput`、meeting stamp | **現物順序を維持**: AudioJournal作成+書込probe→STT lane起動→tap capture await ready（F-11。resequencing禁止）。status publish。**冪等**: listening中の再呼出はno-opで現statusを返す。stale helperはready判定前にkill | permission拒否／tap ready timeout（10s）／journal作成・probe失敗→Start失敗、`index.ts:734-737`のstop連鎖でrollback。**STT起動失敗はStart失敗にしない**: whisper fallback→backoff 1s/2s/4s/8s/16s×最大5回→永続バナー+手動再試行（DEC-V2-04）。STT停止区間はjournal保存+議事録gap mark（追い掛け文字起こしはscope外） | order、timeout、retry有界性、Stop race、冪等、stale helper、journal probe、real smoke |
| LF-15 `resolveTranslationFeatureAvailability(feature, pair, path, ctx)` | language runtime pure boundary | feature=`simultaneous/consecutive`、pair、path、ctx={capability(bundled static artifact)、quotaState(LF-18)、credential有無、NinjaMic status（`audioDeviceStatus`+直近self-test結果を入力に固定）} | `{available:true}`または設計§8.2 closed unionのexact reason+UI action。exhaustive check必須 | recording stateを変更しない。unknown quotaは**拒否**（`quota_unavailable`） | §8.2全reason、other null、local fallback、STT縮退時の再評価 |
| LF-16 `requestRuntimePairTransition(pair, expectedPreferencesRevision)` | narrowed LanguageController | valid saved pair（same/nullを含む）、**preferences revision（CAS）** | distinct activeだけsafe boundary/new epoch。same/nullはPersonal/local/relay通訳をphrase boundaryで物理停止しListenにexact pair。最後authorized mode/path basisを会議終了まで保ち、後続distinctでnew epochを再構築。全受理revisionでmonotonic generationを進め旧async作業を無効化。rendererへepochを出さない（F-12） | staleはtyped error、save failureは旧pair継続 | rapid LWW、phrase boundary、distinct→same/null→distinct再構築、old callback、save failure |
| LF-17 wire/型層整備 | `shared/types.ts`、`shared/generated/languageCapabilities.ts`、`shared/micRouting.ts`、`listen.ts` | — | 2段で完全化: **(a) Phase 4まで**: `Lang`系にko追加、`LANG_LABEL`ko、`PRODUCT_TO_*`写像のwave-4完全化、`index.ts:542-545`等のas cast除去。**(b) Phase 7 wave B着手時**: 12言語フル拡張（旧P10-1。OD-2により本campaignのrelease gate内） | 写像にない言語はcompile errorになる構造（silent fallback禁止） | 写像全件、cast残渣0（grep）、ko表示、12言語label/hint/RTL |
| LF-18 `resolveQuotaState()` | BillingRuntime（**Commercial専有**） | relay/session状態 | closed union `available/warning/exhausted/grace/recovery_pending/unknown`。**`grace`は型予約のみ**（OD-5: server billing v1は即時停止=`G=0`のため現行では返さない。server v2のD71/D72実装時に有効化）。recovery deadline 15s超過で`unknown`へ。Personal buildは呼ばない | network failure→`unknown`（例外を漏らさない） | 全union値（graceはunreachable assert）、deadline、Personal未結線 |
| LF-19 実効mode表示・計上 | BillingRuntime+renderer | 設定mode、実効mode | rendererは**実効modeのみ**表示+設定との乖離badge。quota計上は実効modeにセグメント単位で追随し、切替履歴をmeeting journalへ記録 | — | 縮退表示、badge、journalセグメント、fallback時の翻訳guard再評価 |
| LF-20 purchase recovery駆動 | main billing surface | listening遷移event、起動 | listening遷移購読+起動時のsingle-flight実行。**LISTEN_STARTハンドラから直接呼ばない**（`index.ts:739`の移設）。Startの戻り値・失敗へ無影響（テスト固定） | recovery failureはguard状態にのみ反映 | Start無影響、single-flight、遷移駆動 |

### 1.5 cross-function invariants

1. LF-08〜12が失敗してもLF-14を呼べる。Start critical pathにbilling・翻訳・言語hydrationのawaitを置かない。
2. LF-15はLF-14のstart/stop/statusを変更しない。
3. LF-16はLF-09成功後だけ呼ぶ。renderer optimistic publishは禁止。
4. raw OS言語列はLF-04の引数以外へ渡さず、log/file/IPC/serverへ残さない。
5. selectable集合のownerはengine `coreLanguages.ts`唯一（DEC-V2-01）。他所に配列を作らない。
6. API key/processing mode saveはLanguagePreferencesStoreへ入れない。
7. Start gateのコード経路をproduction/fixtureで分岐させない。差異はprovider/catalog注入のみ（F-24）。
8. billing通知dedupe keyのcloud epoch依存（`index.ts:125-131`）はmeetingId単独fallbackへ直す（F-06）。
9. Phase 0〜3は、各Phase完了時点でproduction相当smokeを実行し、Phase 0で固定したF-01 baselineから
   新たな回帰がないことを証明する。新しいshared/store/IPC moduleをruntimeへ初めて接続するPhaseでは、
   その接続境界をproduction相当smokeへ追加する。hydration gateを撤去してStartを復旧するPhase 4以後は、
   「全UI導線からproduction相当のStartが成功する」ことを必須gateとする
   （owner裁定2026-08-22。Phase 1 G3 plan矛盾の解消）。

### 1.6 mandatory E2E matrix

全実機行に環境dump（env、packaged種別、edition、userData、provider real/mock、network calls）を必須とする。
Phase 0〜3のproduction相当E2Eはcross-function invariant 9どおりbaseline非回帰をgateとし、Start成功を
先取りしない。Phase 4以後は該当Phaseの変更を接続した上でStart成功を必須とする。
「production相当」の定義: fixture env無し、SELECTABLE=その時点のqualified集合（Phase 4〜6ではwave Aの
4言語、**出荷時は12言語全て**=OD-2）、capability注入なし、実provider経路。

| ID | environment | setup / action | exact acceptance evidence |
|---|---|---|---|
| LE2E-01 | Personal、clean userData、OS ja | 起動 | self=ja、other=en、wizard/search 0、Start enabled |
| LE2E-02 | Personal、clean、OS unsupported→en | 起動 | self=en、other=null、notice表示、Start enabled |
| LE2E-03 | Personal、saved user=fr、OS ja | 再起動 | self=frを維持、OS上書き0 |
| LE2E-04 | Personal、other=null | Start、**実mic+実system tap両方** | tap ready、AudioJournal増加、STT行1件以上、translation call 0 |
| LE2E-05 | Personal、corrupt V2 file | 起動→Start | read error表示（settings+cockpit indicator）、raw保持、auto hintで録音/STT成功 |
| LE2E-06 | Personal、NinjaMic unavailable | Start→逐次 | Start/STT成功、逐次だけ明示error、既定device変更0 |
| LE2E-07 | Personal、valid API key | key保存→cloud確認→Start | save ACK後cloud表示、Start可能、Realtime STT event 1件以上 |
| LE2E-07b | Commercial、relay構成 | key/契約→**再起動**→cloud確認→Start | relayは起動時1回captureのため再起動を要する現状を証拠化（§2 edition差） |
| LE2E-08 | Commercial、quota 0 | Start→同時toggle | capture/STT継続、cloud translationだけ停止、料金surface表示、`recovery_pending`と`quota_exhausted`の表示区別 |
| LE2E-09 | active meeting | self/otherのいずれかを単独変更 | current phrase旧pair、次boundary新pair、反対field不変、PCM gap 0、old callback 0 |
| LE2E-10 | upgrade V1 core pair | 起動 | V2移行、V1 bytes不変、pair保持、`source='user'`、再起動保持 |
| LE2E-11 | upgrade V1 unsupported language | 起動 | OS/en fallback、`source='system'`、review notice、Start可能、旧raw不変 |
| LE2E-12 | 両edition×320/934/desktop×200% | Header/Settings全操作 | Start/2 select/simul/逐次/設定が可視・keyboard到達、横overflow 0 |
| LE2E-13 | production signed Personal | buildを直接起動 | fixture env 0、window 1、Start→実STT、終了後再起動可能 |
| LE2E-14 | production signed **Commercial** | buildを直接起動 | 同上+billing surfaceが表示のみでStartへ無影響 |
| LE2E-15 | Phase 8後の全build | channel棚卸し照合 | LISTEN_SET_LANGS等、Phase 0列挙の削除対象channelが存在しない |
| LE2E-16 | active meeting、save失敗注入 | 会議中にpair変更→save fail | select rollback+alert 1回、runtime pair不変、録音継続 |
| LE2E-17 | V1→V2→旧build→V2 | 往復起動 | V2復帰後: V1変更は反映されない+`v1_modified_after_rollback` notice 1回、再表示なし |
| LE2E-18 | `source='system'`（未操作）、OS言語変更 | 再起動 | **保存値が不変**（完全sticky、OD-1）。OS変更がpairへ影響しないこと、無変化時revision bump 0 |
| LE2E-19 | Personal、fresh install、モデルなし | 起動→Start | whisperモデル自動DLが開始、DL中もStart成功+録音+「準備中」バナー、DL完了後にSTTが自動合流し文字起こし1行（OD-4） |

LE2E-04/06/07/07b/13/14はmock providerまたはUI fixtureでpassにしない。外部APIを使えない環境では
`blocked_external`として残し、製品完了を宣言しない。

Phase 8の受け入れに追加（DEC-V2-11）:

- **TCC手動checklist**: `tccutil reset Microphone <bundle-id>`等で権限を初期化→付与→拒否→再付与の
  遷移を手動確認し、証跡（画面+手順）を残す。dev buildとsigned buildのTCC identity差を明記。
- **network chaos 1本**: cloud session中にnetwork断→復帰。期待値: 録音/STT/journalは無影響（CORE-1）、
  UIにerror表示、復帰後に新しい翻訳操作が成功する（自動再開はassertしない）。
- **並行race統合テスト**: `tests/languagePreferencesRace.test.ts`（E2Eでなくmain単体）。

## Phase 1 — exact 12とmacOS locale pure logic

### 1 RED

`tests/coreLanguages.test.ts`:

- [ ] COREがexact 12、一意、canonical BCP 47。SELECTABLE=`[en,ja,zh-Hans,ko]`、SELECTABLE⊆CORE。
- [ ] label/endonymが全件あり、ArabicはRTL metadataを持つ。
- [ ] 57固有のregion/wave/source_indexをruntime型が持たない。

`tests/languagePreferencesV2.test.ts`（設計§6.1全対応表を1行ずつtest化する）:

- [ ] `['ja-JP'] -> {self:ja, other:en}`。`['en-US','es-419'] -> {self:en, other:es}`（es∈selectableのfixtureで）。
- [ ] `zh-Hans-JP`/`zh-CN`/`zh-SG` -> `zh-Hans`。`zh-Hant`/`zh-TW`/`zh-HK`/裸`zh`はmappingしない。
- [ ] `pt-BR` -> `pt-BR`。`pt-PT`/裸`pt`はmappingしない。`id-ID`とlegacy `in-ID` -> `id`。
- [ ] 不正tag skip、全件非対応→self=en/other=null、空配列→self=en。
- [ ] targetだがselectable外のOS言語をskipし、次のselectable言語またはenを採用。
- [ ] 保存済みV2はsourceに関わらずOS入力で不変（完全sticky、OD-1）。
- [ ] selfを現在otherへ変更してもotherは不変で、same-language pairを保存できる。selfへの同値指定はno-op。

### 2 GREEN

`src/shared/coreLanguages.ts`と`src/shared/languagePreferences.ts`だけでgreenにする。
Electron、React、filesystemをimportしない。

### 3 REVIEW

- [ ] 12件/4件の別配列が他fileにない。
- [ ] `startsWith()`だけの雑なscript mappingがなく、全対応表がコードとテストで一致する。
- [ ] `getLocale()`を初期self言語に使わない。

### commit

`feat(language): add core-12 preferences model and macOS locale mapping`

## Phase 2 — V2 storeとV1 migration

### file

`userData/language-preferences-v2.json`。V1 file（2系統）とは別にする。write順はLF-09のとおり。

### RED

- [ ] fileなしはOS列からrevision 0のfresh候補（**loadはwriteしない**）。
- [ ] valid V2はV1より優先。V1は`language-settings.json`→`settings.json` pairの順でmigration入力。
- [ ] expected revision不一致は`stale_revision`、write 0。retry冪等（reload一致→成功扱い）。
- [ ] rename前後crashで旧validか新validのどちらかだけ。
- [ ] malformed V2はraw上書きせず`read_error`。修復saveは無条件上書き+`.corrupt-<ts>`保存+revision=1。
- [ ] `schemaVersion>2`は`future_version`で**上書き禁止**。
- [ ] V1 core pairをlossless migration（`source='user'`、`v1MtimeAtMigration`記録）。
- [ ] V1 selfがcore外ならOS fallback+review issue+`source='system'`。
- [ ] V1 fileは変更・削除しない。
- [ ] concurrent commandはmutexで直列化し、late responseで巻き戻らない。

### GREEN

既存`LanguageSettingsStore`へ条件分岐を足し続けず、V2 storeを新規作成する。
既存V1 loaderはmigration input adapterとしてだけ呼ぶ。

### commit

`feat(language): persist v2 pair preferences with safe migration`

## Phase 3 — main bootstrapとtyped IPC

### RED

- [ ] `app.whenReady()`後に`getPreferredSystemLanguages()`を1回呼ぶ。`getLocale()`を言語初期化に使わない。
- [ ] raw OS言語列をlog、file、renderer、serverへ渡さない。
- [ ] Personal/Commercial preloadのsnapshot/command shapeが同じ。
- [ ] unknown IPC payload、unknown ID、stale revisionをmainでtyped errorとして拒否（throwで応答を欠かさない）。same pairは正当として受理。
- [ ] renderer 10s timeout、main deadline 8s、timeout後のretry冪等（LF-11/12）。
- [ ] V2 fileが既に在る起動ではOS言語列がpair決定へ一切影響しない（完全sticky、OD-1）。
- [ ] `v1_modified_after_rollback`検出が1回だけnoticeを出す。

### GREEN

`LanguagePreferencesService`をmainで1 instance作る。`index.ts`には次のcompositionだけを置く。

```ts
const languagePreferences = new LanguagePreferencesService({
  store: new LanguagePreferencesStore(app.getPath('userData')),
  preferredSystemLanguages: app.getPreferredSystemLanguages()
})
registerLanguagePreferencesIpc(ipcMain, languagePreferences)
```

`registerLanguagePreferencesIpc`を`index.ts`内へ展開しない。Audio/Billingのreferenceをserviceへ渡さない。

### commit

`feat(language): hydrate macOS preferences through typed main IPC`

## Phase 4 — Startを録音/STTへ戻す（最重要。UI切替より先）

### RED

`tests/startWithoutTranslation.test.ts`:

- [ ] preferences loading/corruptでもStartはcapture準備へ進む（ephemeral auto）。
- [ ] `otherLanguage=null`、pair capability 0件、cloud credentialなし（whisper fallback）、quota 0、
      NinjaMic不在、**whisperモデル欠如**でもcapture/AudioJournalを開始する。
- [ ] STT起動失敗はStartを失敗させず、有界retry（5回backoff）後に永続バナー状態になる。
- [ ] capture permission拒否、tap ready timeout、AudioJournal作成・書込probe失敗はStartを失敗させ、
      partial resourcesをrollbackして再試行できる。
- [ ] listening中の再Startはno-op。stale helperがready判定前にkillされる。
- [ ] `restartListenTap`自己修復（`index.ts:263-268`）がready検証つきで張り替わり、並行張替え時の
      返値edge（`index.ts:251`）が誤ったfalse/trueを返さない（F-18）。
- [ ] `recoverPurchaseSingleFlight`がStartの戻り値・失敗へ影響しない（LF-20）。

### 実装

Start pathから削除するgate（`index.ts:679-745`）:

- `LanguageController.hydration === ready` / profile・catalog revision一致 / pair・mode capability existence /
  local・cloud application authorization / translation epoch作成 / `expectedSnapshotRevision`引数

追加・移設:

- LISTEN_STARTの新IPC契約=**引数なし**。rendererの`expectedSnapshotRevision`送出とlanguage context gate
  （`App.tsx:472-473`）を削除。
- `listen.setInitialCapabilitySelection`のnull許容化（`listen.ts:275-278`）。
- `recoverPurchaseSingleFlight`をlistening遷移購読へ移設（`index.ts:739`から除去）。
- LISTEN_SET_LANGSを転送shimへ（DEC-V2-06第1段）。**payload対応表**（このPhaseのcommitに含める）:

  | 旧payload | V2 command |
  |---|---|
  | `myLang: 'ja'\|'en'\|'ko'` | そのままのIDで`selfLanguage` |
  | `myLang: 'zh'` | 逆写像で`selfLanguage='zh-Hans'` |
  | `meetingLang: 'ja'\|'en'\|'ko'` | そのままのIDで`otherLanguage` |
  | `meetingLang: 'zh'` | `otherLanguage='zh-Hans'` |
  | `meetingLang: 'auto'` | otherを変更しない（`set_self_language`として扱う） |
  | 旧`mode`系field | 破棄 |

  変換後のsame-languageは正当な議事録pairとして受理する。未知言語だけtyped errorを返す（throwしない）。
- **最小renderer変更（F-02）**: `LanguageProvider`のhydration gateを撤去しcockpitを常時render。
  この時点のHeader selectは旧componentのままでよい（Phase 5で置換）。

### feature guard test

- [ ] simultaneousはother/pair/cloud capabilityを要求する。consecutiveはother/pair/path/NinjaMicを要求する。
- [ ] guard reasonが設計§8.2のclosed unionに閉じ、exhaustive checkがある。
- [ ] feature failure後も録音、STT、議事録が継続する。billing stopはcloud translation laneだけを止める。
- [ ] STTのcloud→whisper縮退時に翻訳guardが再評価される。

### whisperモデル初回自動取得（OD-4。独立commit）

- [ ] fresh install（モデルなし）の初回起動でバックグラウンド自動DLが始まる（ユーザー操作不要）。
- [ ] DL中もStartは成功し、録音+journalが回り、「音声認識の準備中」バナーが出る。
- [ ] DL完了でSTT laneが自動合流し、以後の発話が文字起こしされる（LF-14のretry機構を流用）。
- [ ] DL失敗・中断時のみ`model_missing`+手動取得actionへ落ちる。resume可能。
- [ ] DLはStartのcritical pathに入らない（不変条件1と同じ扱い）。checksum検証後にatomic配置。

commit: `feat(stt): auto-download whisper model on first launch`

### 実機（production相当、env dump必須）

- [ ] no API key Personal: Start→tap ready→文字起こし1行。
- [ ] API keyありcloud: save→cloud active→Start→文字起こし1行。
- [ ] NinjaMic offline: Start/文字起こし成功、逐次だけ明示error。
- [ ] fresh install: モデル自動DL→合流を実機で確認（LE2E-19）。

### commit（複数に分割してよいが音声/billing/UIを混ぜない）

`fix(audio): make recording start independent from translation readiness`

## Phase 5 — UIを2 selectへ縮小

### RED component

- [ ] Header順序=`相手の言語`→`自分の言語`。Settingsは`自分の言語`と`会議で使う相手の言語`だけ。
- [ ] 検索input、checkbox list、region filter、matrix、wizard stepが0。
- [ ] fresh other=null noticeは非modalで、Startをdisabledにしない。
- [ ] read_error時のcockpit 1行indicator（設計§7.1）。
- [ ] selectは「選択肢∪{現在値}」を表示し、selectable外の現在値に「(現在利用できません)」注記。
- [ ] self/otherのどちらを変えても反対fieldは不変。両selectでsame-language optionを選べる。
- [ ] save pendingは両select disabled。save失敗/timeoutは元値へ戻しalert 1回。
- [ ] simultaneous toggleはHeader既存位置。bottom copy=`逐次通訳する`（現物確認済み。検証のみ）。
- [ ] `聞く`、`使い方`、単独`通訳する`が0。
- [ ] `migration_review_required`はSettings言語section直下1行+起動時notice 1回。
      copy: `以前の言語設定の一部を引き継げませんでした。言語を確認してください。`

### RED accessibility/reflow

- [ ] 320/934/1440px、200% zoomでStart、2 select、同時toggle、逐次button、Settingsが到達可能。
- [ ] keyboard、Full Keyboard Access、Escape、focus return。light/dark/Increase Contrast。
- [ ] Arabic endonymは`<bdi lang="ar" dir="auto">`でbidi崩れなし。
- [ ] Personal/Commercialの共有部分DOM/AX/pixel一致。

### 実装

- 既存`HeaderLanguageControls`を流用し、V2 snapshot/commandへ単純化。popover等の新component treeを増やさない。
- App.tsxの`persistSetting({myLang/meetingLang})`書込を停止し、settings.tsのlegacy言語書込経路を閉じる（F-05）。
- LISTEN_SET_LANGSのrenderer呼出を全廃し、shimをwarn no-op化（**typed成功応答を即返す**。hangさせない）。
- `index.ts:301-311`/`1091-1107`のneeds_setup依存close/quit gateを撤去し、quit経路テストを追加（F-14）。

### commit

`feat(ui): replace language catalog wizard with two-select settings`

## Phase 6 — runtime pair切替の縮退

### RED

- [ ] idle pair変更はpreferences save後、次feature開始から新pair。
- [ ] meeting中pair変更は1つのatomic command（CAS=preferences revision。epochは内部採番、renderer非公開）。
- [ ] current→newの間にsame/null pairをpublishしない。active phrase中は次のsafe boundaryまで旧pair。
- [ ] boundary後は新epoch、旧callbackを無視。save failureはruntime pairを変えない。
- [ ] billing通知dedupeがlocal会議でも動く（meetingId fallback、F-06）。

### GREEN — 縮退後のLanguageController公開API（この表が全て。表外の判断は禁止）

**残す**: `requestSelection` / `authorizeSelection` / `markLocalApplied` / `authorizeCloudAttempt` /
`markCloudReady` / `markCloudFailure` / `failLocal` / `endMeeting` / `currentCloudAttempt`
（`currentCloudAttempt`はbilling dedupe(`index.ts:125-131`)とcommercialEdition(`index.ts:433-438`)の依存先。削除不可）

**追加**: `requestRuntimePairTransition(pair, expectedPreferencesRevision)`（LF-16の実体。新規メソッド。
既存`requestSelection`は署名が異なる〔selectionを取りrevisionを取らない、`LanguageController.ts:226-247`〕
ため流用せず、内部でselection組立へ委譲する）

**駆動主体**: LF-16はIPC handler連鎖ではなく、**LanguagePreferencesServiceがLF-09 save成功後に
main内部呼出しで起動する**（active meeting中のみ。idle時は何もしない）。rendererは言語commandを
LanguagePreferencesServiceへ送るだけで、controllerへ直接届く言語系channelは残さない。
旧`LANGUAGE_COMMAND`系channel（`change_active_capability`等、Phase 0棚卸しで列挙）はDEC-V2-06と
同じ3段（shim→no-op→削除）で処分する。

**消す**: hydration系（`beginHydration`/`canStart`等）/ draft/wizard state / profile catalog predecessor判定 /
enabled language graph / preferred mode persistence

各削除メソッドの呼出元と移行先をcommit messageに列挙する。provider catalog identityが必要なcloud requestは
実際にauthorizeしたcapability snapshotから生成し、user preferencesから捏造しない。

### commit

`refactor(language): narrow controller to runtime pair transitions`

## Phase 7 — 12言語のqualificationとselectable/capability確定

**owner裁定OD-2（2026-08-22）: 12言語全てをqualificationしてから出荷する。** 言語のqualificationは
release gateであり、段階rolloutにしない。waveは**内部の作業順**にすぎず、UI・release単位ではない。

### 作業順

| wave | languages | 前提 |
|---|---|---|
| A | `en`, `ja`, `zh-Hans`, `ko` | LF-17（wire/型のwave-4整備）完了+実音声gate green |
| B | `es`, `fr`, `hi`, `id`, `vi` | **wire/型/写像の12言語フル拡張**（旧P10-1。本Phaseへ移管）+corpus green |
| C | `de`, `pt-BR`, `ar` | 同上。ArabicはRTL/方言scope（MSA）を明示 |

### qualification方法（OD-2でownerが指定）

- 各言語×双方向で、**公開の音声認識ベンチマーク・合成音声・実音源（動画/podcast等）**を検証corpusとして
  使用する。corpusの出所と選定理由をrunlogへ記録する（検証利用に限定し、音源を再配布物へ含めない）。
- 通過条件: STT、text translation、必要なTTS、数値/否定/固有名詞、60分stability。
- 全12言語がgreenになるまで出荷しない。**基準未達の言語が出た場合は黙って落とさず、その言語の
  実測結果を添えてownerへ差し戻す**（scope変更はowner裁定）。
- **qualificationテストの述語**（DEC-V2-01補強）: SELECTABLE内の各言語が、他のSELECTABLE言語との
  qualified pairを最低1つ持つことをassertする。証跡行の存在だけでは通らない（今回の事故は「48行存在・全suspended」）。

### 57 assets

- root target seedをexact 12へ、qualification台帳を言語単位+pair単位の2層へ更新する。
- pair capabilityのruntime供給はbuild時生成のbundled static artifactとする（remote取得なし）。
- 旧45 IDはV1 migration parser用tombstoneへ分離する。
- **fixture parserの57 hardcode（`runtimeCatalog.ts:26-27`）を撤去**し、V2 fixture検証へ置換（F-10）。
- 旧57 search/region/wave testをV2 exact 12 testへ置換する。T105/T106用server migrationは実行しない。

### stop

provider 200だけ、text-only testだけ、fixtureだけではselectable/capabilityを上げない。

### commit

`chore(language): reduce product catalog to qualified core languages`

## Phase 8 — cleanup、full verification、起動

### cleanup

- [ ] §1.3の削除候補を全て処理（quit経路テスト、channel棚卸し照合=LE2E-15を含む）。
- [ ] `rg`で57、region filter、enabledLanguages、preferredMode、`as ProductLanguageId`系cast、
      `myLang: 'ja'`等の既定言語hardcode（`listen.ts:439`、F-17/CORE-5）のruntime残渣を確認。
- [ ] V1 migrationに必要な残渣はコメントで期限を示す。
- [ ] T104/T105/T106をsupersededとして索引から外す（実施済みなら照合のみ）。
- [ ] SPECS/REQUIREMENTS/USER-JOURNEYS/traceabilityをV2実装状態へ更新。

### commands

```bash
npm test
npm run typecheck
npm run check:docs
npm run test:e2e:ui-parity
npm run test:e2e:start-real
npm run test:tap
npm run build:personal
npm run build:commercial
```

### production-like GUI checklist（全行env dump）

- [ ] `JIDO_E2E`なしのPersonalをclean userDataで起動。macOS優先言語とself初期値を照合。
- [ ] Start→録音→文字起こしを実音声（mic+tap両方）で確認。other未選択でもStart成功。
- [ ] API key保存→cloudへ切替→Start成功。
- [ ] Header/Settingsでself/otherを個別変更し、same-languageと反対field不変・再起動保持を確認。320px/934px/通常幅で操作必須buttonが隠れない。
- [ ] NinjaMic不調時もStart成功し、逐次だけerror。
- [ ] TCC checklist、network chaos、raceテスト（§1.6のDEC-V2-11項）。
- [ ] Personalの外部HTTPは意図したprovider呼出以外0、billing actionは0。
- [ ] 新Personal processを起動したままownerへ渡す。

### release acceptance

- unit/component/Electronだけでなく、実mic、実system tap、cloud credential、restartを通す。
- signed appのdeep strict/entitlement検証を通す（LE2E-13/14）。
- 実音声qualification未完の言語はselectへ出さない。

### commit

`test(language): verify v2 preferences and independent recording start`

## Phase 9 — composition root物理分割（AudioRuntime / BillingRuntime / UiIpcRegistry）

RC-3で確定した`index.ts`集中の構造修正。**owner裁定（2026-08-22）により最終状態に含める。**
挙動の巻き直し（Phase 1〜8）と物理移動を同一diffへ混ぜないため、全E2Eがgreenになった後に
move-onlyの独立campaignとして一括実施する。

### 前提（全て満たすまで着手しない）

- Phase 8完了: unit / typecheck / LE2E-01〜18 / TCC / chaos / race 全green。
- この時点のテスト群が「挙動の固定網」であり、Phase 9はこの網を一切変更しない。

### ルール

1. **move-only**: 挙動・シグネチャ・copy・閾値・IPC channel名を一切変えない。変更は
   import path、ファイル配置、composition wiringのみ。移動中に見つけた改善は実施せず
   TODO issueへ記録する（今回の事故様式の再演防止）。
2. 1 runtime = 1 commit。順序: UiIpcRegistry → BillingRuntime → AudioRuntime
   （依存の少ない順。各commitで全テストgreen）。
3. 各commitは`git diff --color-moved=dimmed-zebra`で「純移動」であることをレビューし、
   非移動行（wiring以外）が混じっていればcommitを分割し直す。
4. rollbackは各commitの単独revertで成立すること。

### 移動先ownership（この表が全て）

| 移動先 | 内容 |
|---|---|
| `src/main/runtime/AudioRuntime.ts` | listen/speak/tap/MicSessionController/audioSelfTest/`startListenTap`/`restartListenTap`/`startRecordingCore`結線、`recordingStartInput`の消費側 |
| `src/main/runtime/BillingRuntime.ts` | commercialEdition結線、LF-18〜20、billing通知dedupe、purchase recovery購読、cloudHealth/relay結線 |
| `src/main/runtime/UiIpcRegistry.ts` | 全IPC handle登録（`registerLanguagePreferencesIpc`含む）、preload契約の結線、window lifecycle |
| `src/main/index.ts`（残置） | app lifecycle、3 runtimeの生成と接続のみ。**目標200行以下**。ビジネスロジック0 |

3 runtime間の参照は、Phase 1〜8で確立した契約（LF群・invariants）越しのみとし、
runtime同士のfield直接参照を新設しない。

### 受け入れ

- [x] 全テスト（unit/E2E/race）がPhase 8完了時と同一のpass集合。skip/削除0。(2026-09-06: unit 2101 pass、環境依存の既存失敗4件は分割前と同一。E2Eは下記)
- [ ] production相当smoke（LE2E-13/14相当）を再実行しStart→実STTを確認。(2026-09-06: 8299を握るdev appのため未実走。`test:listen`/`build`はPASS。[RUNLOG](docs/runlogs/RUNLOG-PHASE9-COMPOSITION-ROOT-2026-09-06.md))
- [x] `index.ts`が200行以下で、audio/billing/UIロジックのgrep hit 0。(200行、`ipcMain` 0件)
- [x] 各commitがmove-onlyであることのレビュー記録。(各commit messageに非移動行の一覧。RUNLOG参照)

### commit

`refactor(main): split composition root into audio/billing/ui runtimes`（×3）

## Phase 10 — 最適状態への残工程（owner裁定2026-08-22: 「後回し」を全て完遂する）

Phase 1〜9は復旧と簡素化のcampaignであり、最適状態にはまだ次の残工程がある。**各packetは独立の
RED→GREEN→REVIEW campaign**として実施する（Phase 9のmove-onlyルールは適用しない。挙動追加を伴う）。
順序はP10-1→P10-2が直列、他は依存記載のみ守れば並列可。1 packet=1エージェント=1worktreeを維持する。

| ID | packet | 前提 | 内容と受け入れ |
|---|---|---|---|
| P10-1 | ~~wire/型層の12言語フル拡張~~ | — | **Phase 7へ移管済み**(OD-2。LF-17(b)) |
| P10-2 | ~~wave B qualification~~ | — | **Phase 7へ移管済み**(OD-2。release gate化) |
| P10-3 | ~~wave C qualification~~ | — | **Phase 7へ移管済み**(OD-2。release gate化) |
| P10-4 | server wire契約のadditive拡張 | Phase 7のLF-17(b) | root所有task(openapi/asyncapi/compatibility同時更新、DOC-STANDARDS §5)。engineはDTO同期のみ。破壊的変更禁止、契約版up+移行窓。**12言語出荷に間に合わせる**(cloud relay経路で新言語を使うための前提。direct経路のみで足りる言語はrelease後でも可、判定をPhase 7で明記) |
| P10-5 | STT停止区間の追い掛け文字起こし | Phase 8 | DEC-V2-04でscope外にしたgap回復。AudioJournalからwhisper batchで停止区間を有界転写し議事録のgap markを置換。live laneへの影響0(CORE-1)を受け入れに含む |
| P10-6 | Commercial relay再起動なし再構成 | Phase 8 | 起動時1回captureの解消(`index.ts:470`相当)。API key/契約変更をidle境界で再評価し、LE2E-07bの「再起動が必要」注記を削除してLE2E-07と同一受け入れへ統合 |
| P10-7 | NinjaMic 3層診断分離 | Phase 8 | driver生存/routing/loopback診断を独立判定・独立表示・個別remediation(RC-5の残課題)。Phase 0実測(3構成)に基づく閾値校正を含む。healthyなdriverをno-signal表示しない回帰テスト |
| P10-8 | legacy V1 storeの最終削除 | major+2 release | `language-settings.json`読取・settings.json pair読取・45言語tombstone・LISTEN_SET_LANGS shim残骸の撤去。DEC-V2-03のrelease notes予告と整合させる |
| P10-9 | AudioJournal disk空き警告 | Phase 8 | 空き容量の絶対閾値(500MB)を**警告**として定義(Start gateにはしない)。縮退表示のみ |
| P10-10 | ~~whisperモデル取得UX~~ | — | **裁定済み(OD-4)・Phase 4へ移管済み**(初回自動DL) |
| P10-11 | server billing v2 grace(D71/D72) | billing v2 campaign | server所有。grace 10分+`usage_arrears`+チャージ相殺(server `docs/v1/billing/00-BASIC-DESIGN.md` §0のv2+範囲)。engine側はLF-18の予約済み`grace`値を有効化するだけ(OD-5) |

Phase 10完了の定義: 未移管の全packet(P10-4〜9。P10-11はbilling v2 campaign側の完了に従う)がgreenで、
LE2E-07bが削除され、議事録にSTT gapが残らない。これをもって本計画の「最適状態」とする。

## 11. rollback

1. V2は別fileなので旧buildへ戻してもV1設定を読める。rollback=**旧buildの起動**（V2 file温存）。
   V1切替用のUI feature flagは存在しない（F-03で削除済みの誤記。作らない）。
2. rollback往復のV1変更はV2復帰後に反映されない（DEC-V2-03既知制限。`v1_modified_after_rollback`
   noticeで検出だけ行う）。
3. Start分離のfix（Phase 4のcommit）はrevert禁止。V1 UIへ戻しても録音/STT非依存testを維持する。
4. server migrationを伴わないためDB rollbackはない。
5. selectableから言語を外す場合、保存済みuser pairは保持したまま「(現在利用できません)」注記+
   翻訳guardのみblock（設計§3.2）。

## 12. 完了報告template

```text
Implemented commits:
- <hash> Phase -1 rescue: root/engine/server
- <hash> Phase 1 ...

Language scope:
- core: 12 / selectable in this release: [...] / hidden: [...]
- qualification predicate green: yes/no

macOS initialization:
- preferredSystemLanguages fixture results: ...
- unsupported fallback: en / system-source再計算: pass/fail
- persisted user override test: pass/fail

Core function:
- real Start transcription (mic+tap): pass/fail + evidence + env dump
- cloud key save -> cloud Start: pass/fail + evidence
- NinjaMic unavailable -> recording continues: pass/fail + evidence
- STT bounded retry / model_missing banner: pass/fail

Billing boundary:
- recoverPurchase moved out of Start path: pass/fail
- quota union全値のUI: pass/fail / local会議のdedupe通知: pass/fail

Verification:
- unit/typecheck/docs: ... / race test: ...
- UI parity/reflow/TCC/chaos: ...
- Personal/Commercial build/sign: ...
- running Personal PID: ...

Remaining gates:
- language qualification: ...
- staging/provider: ...
- owner確認欄(レビュー結果§9.2)の回答状況: ...
```
