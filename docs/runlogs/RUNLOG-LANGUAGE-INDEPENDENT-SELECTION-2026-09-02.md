---
id: engine/runlog-language-independent-selection-2026-09-02
type: review
status: active
tags: [ui, ipc, stt, translate, minutes]
updated: 2026-09-02
---

# RUNLOG — 言語選択の独立性と会議中切替のfocused監査

> **役割**: 「自分の言語」と「相手の言語」の独立性、同一言語ペア、会議中の
> 言語切替が現在のSTT/翻訳セッションへ正確に反映されるかを、固定revisionの
> K0/K2/K5/K6で監査・修正・再検証する証跡。現行仕様の正は[SPECS](../SPECS.md)に置く。

## AuditPlan

- **mode / decision**: `focused`。ユーザーが編集した言語fieldだけが変わり、
  `self == other`を含む任意の選択ペアが表現・保存でき、稼働中のSTT/翻訳が常に
  選択済みの正確なペアを消費するかを判定する。検出した該当クラスの欠陥は
  最小の構造修正と再発防止testで閉じる。製品全体のrelease/readinessは判定しない。
- **frozen subject**: engine `731ed7e801e338c17c5c5ca00905279063271f43`
  (`origin/master`)から作成したrepo内worktree
  `.worktrees/language-independent-selection`、branch
  `codex/language-independent-selection`。開始時はtracked/untrackedともにclean。
  arm64 macOS Darwin 25.4.0、shellのNodeはv18.15.0。テストが要求するNode 20は
  workspaceの利用可能な実体を確認し、実行できなければ制約として残す。
- **candidate / baseline**: baselineは上記固定commit。candidateはこのworktreeに
  RED test→構造修正→文書同期を順に作り、最終commitで固定する。
- **scope**: rendererの2つのselectとevent handler、preferences/settingsのSSOT・正規化・
  永続化、preload/IPC境界、mainのactive session・チャンネル別STT・Whisper/
  Realtime要求言語・翻訳方向・同一言語時の無翻訳・議事録、切替の順序/中断/
  古いcallbackを対象にする。
- **explicit exclusions**: audio tapのPCM変換・ドリフト・チャンク分割、driver、
  課金/server、provider実network、実設備音声品質、商用配布、他worktree。
- **authority / forbidden effects**: この隔離worktreeのsource/test/docsの変更、ローカルの
  test/typecheck/docs checker、使い捨てfixtureの負例変異だけを行う。外部network、provider
  送信、決済、production書込、credential利用、破壊的操作、`commercial-ui-polish`
  /`local-stt-quality`の変更は行わない。
- **critical journeys**:
  1. `other=en, self=ja`でselfだけを`en`へ変更し、`other=en, self=en`を保存・表示する。
  2. other/selfのいずれを単独で連続編集しても、未編集fieldはバイト同値のまま。
  3. 会議中の変更後、remote channelは`other`、me channelは`self`を次のSTT要求で使い、
     古いsession/callbackが新しい選択に上書きしない。
  4. same-language時はSTTと議事録を継続し、不要な翻訳だけを行わない。
- **unacceptable losses / hard gate**:
  - L1: self編集がotherへ副作用し、ユーザーの明示選択を破壊する。
  - L2: same-languageペアが不可構築、自動flip、または起動/保存後に別ペアへ復元される。
  - L3: UI/保存値とactive STTセッションの言語が乖離し、中途切替後の発話が
    反対言語として認識・記録される。
  - Gate C1: 上記のいずれかが再現するか、正しい会議出力という中核promiseに
    ついて負例oracleが無効ならば本focused gateはFAIL。
- **boundaries**: renderer↔preload↔IPC↔main、settingsファイルの永続化、
  main↔STT provider/child process、セッション世代とasync callback。金融・外部release境界はN/A。
- **selected passes / axes**:
  - K0: 固定revision/worktree/環境/権限とgateの記録。
  - K2: UI入力からSTT/翻訳/議事録効果までのmechanismと、self/other pairの
    SSOT truth-lineage。通常、validation、中断、並行/交差、遅延callback、再起動/復元を適用。
  - K5: 反対field不変、same-language保持、active pair更新、stale callback無効化の
    RED→GREEN、意図的な逆行/除去で失敗、復元後PASSを確認する。
  - K6: 実装traceレーンとoracle/並行性挑戦レーンの所見を根因統合し、
    固定candidateで再実行する。
  - 焦点軸: 1要求追跡、2UX、3機能正確性、9境界、10 IPC契約、11 SSOT、12検証有効性、
    14変更性、15単純性。他の軸は本問の結論に必要な正負の証拠が無い限り未選択。
- **conditional modules**: M2はsession切替とstale callbackの並行性がtriggerするが、
  有界model checkerではなく交差テストとgeneration invariantに比例縮退する。
  音声/文字起こしは個人データだが実データを読み書きしないためM5は選択しない。
  M1/M3/M4/M6は本来のリスク境界を今回変えないため未選択。
- **independent-lane policy / limitation**: 実装traceと、先入観を与えないoracle・交差test設計を
  別レーンとして記録する。本作業者が両方を統合するため完全な別model独立性は
  得られない。その限界はK6 unknownとして残し、release全体の収束とは扱わない。
- **evidence sources / unavailable evidence**: 直接code/test/config、git diff、RED/GREEN test出力、
  typecheck、docs checkerを使う。実音声とprovider、packaged app、長時間会議、本番テレメトリは
  利用できず、それを必要とする結論は`U`。
- **stop conditions / outputs**: 外部network/provider/実会議、別repoの契約変更、または
  他ownerのdirty変更が必要になったら停止する。出力は原因、CORE-0同クラス列挙、
  最小構造差分、RED/GREEN/負例復元/交差test、typecheck/docs結果、exact commit、
  本runlog、blocker/unknown。

## 監査結果

### 判定と結論

**focused gate: PASS。** 固定candidateでL1〜L3の機構を閉じた。ただし実音声、実provider、
packaged app、長時間会議は未検証であり、製品全体のrelease readinessは判定しない。
候補はbaseline `731ed7e801e338c17c5c5ca00905279063271f43`からの単一commitとし、exact hashは
Git履歴と引渡しで固定する（本commitが本ファイル自身を含むため、本文にself hashを複製しない）。

### K0 — 対象と権限の固定

- repo内worktree: `.worktrees/language-independent-selection`
- branch: `codex/language-independent-selection`
- baseline: `origin/master` = `731ed7e801e338c17c5c5ca00905279063271f43`
- test runtime: `/Users/taku/.nvm/versions/node/v20.19.3/bin/node`
- 外部network、credential、provider送信、決済、server/driver書込は0。
- 別worktree `commercial-ui-polish` / `local-stt-quality` は未参照・未変更。

### K2 — mechanism / truth lineage

| 境界 | 正とする値 | candidateの不変条件 |
|---|---|---|
| Header / Settings | 表示中`{selfLanguage, otherLanguage}` | 操作したfieldだけをcommand化。same pairを選択肢から排除しない |
| preferences純関数 | `LanguagePair` | `changeSelfLanguage` はselfだけ置換。反対fieldのswapを0にする |
| store / migration | `LanguagePreferencesV2` | same pairをparse/save/reload/V1 migrationのどこでも別pairへ修復しない |
| IPC / main callback | 保存成功後のexact pair + revision | distinct/same/nullの全revisionをruntime ownerへ渡す |
| runtime controller | accepted preferences revision + monotonic generation | 全受理revisionが先行async作業を無効化。same/null中は最後authorized mode/path basisを会議終了まで内部保持 |
| Listen | `ListenOptions{myLang, meetingLang}` | remote=`meetingLang`(`null`だけ`auto`)、me=`myLang`。別`sttHint`を持たない |
| STT session | 起動時の`this.langs` | 初回・ライブ切替・provider切替・障害復帰が同じfactoryを通る |
| translation / minutes | exact pairからのtarget集合 | same/nullはphrase boundaryでPersonal/local/relay通訳を物理停止、STT/議事録は継続。後続distinctは直前mode/pathからnew epoch |

#### 確定した根因

1. `changeSelfLanguage` がnext===otherを暗黙のswap intentと仮定し、未編集fieldまで変更した。
2. 永続preferences由来の`ListenOptions.myLang`と、録音開始にだけ存在する`sttHint`が分裂した。
   後者は初回起動だけに使われ、ライブ切替・provider切替・障害復帰は`auto`に戻った。
3. preferences serviceがsame/nullのruntime callbackを抑止し、UI/保存値と稼働中Listenが乖離した。
4. same/null cleanup中に受けた新しいdistinct revisionの「committedなし」分岐がgenerationを
   進めず、古いcleanupが最新pairを後から上書きできた。
5. CORE-0列挙で、V1 migrationもsame pairを異なるpairへ暗黙修復していた。

#### 構造修正

- selectorは関数として対象fieldだけを変える。same pairは新規選択と旧設定復元の両方で保持する。
- `RecordingStartInput` をaudio-onlyに戻し、me STTの具体言語は`ListenPipeline.startMySession()`が
  常に`this.langs.myLang`から取る。生成経路は1本のみ。
- preferences callbackはnullableなexact pairを常にruntimeへ渡す。same/nullはphrase boundaryで旧Personal/local/relay
  通訳runtimeを物理停止し、稼働中Listenにexact pairを適用する。その間だけ最後authorized
  mode/path basisをcontrollerに保持し、後続distinctをnew epochとして再構築する。
- controllerはrevision受理を1関数に集約し、epochを作らない分岐でもgenerationを必ず進める。

### CORE-0 同クラス列挙

| 箇所 | 処置 | 理由 |
|---|---|---|
| Header / Settings / preferences / store / migration / IPC / main composition | 修正・検証 | ユーザー選択pairを運ぶ同一truth line |
| Listen remote STT | 既存機構を検証 | exact other、未指定だけ`auto`で目的と一致 |
| Listen me STTの初回/ライブ/provider/障害復帰 | 修正・検証 | 全てexact selfを同一factoryへ渡す |
| translation target / minutes | 既存機構を検証 | same pairはtarget空だが原文・議事録は継続 |
| `languageProfile` / relay / translation feature guard | 変更0 | 翻訳・通訳は異言語pairが必要。選択可否ではなくfeature境界の制約 |
| `speak/consecutive.ts` / `pipeline/simul/SourceTracker.ts` | `auto`のまま | 混入した相手発話を判定・拒否するsource-isolation。exact selfは誤認識をゲート通過させ得る |

詳細は[AP-60](../ANTIPATTERNS.md#ap-60)の完全な「同性質の箇所」を正とする。

### K5 — oracle challenge

#### 初期RED

```text
npx vitest run tests/languagePreferencesV2.test.ts tests/languagePreferencesRace.test.ts \
  tests/languageSettingsV2.test.tsx tests/listenThread.test.ts

Test Files 4 failed (4)
Tests 6 failed | 156 passed (162)
```

失敗は、selfの単独変更、serviceの反対field不変、same/null callback、me STTの
初回/切替/provider/障害復帰に直結した。

#### 負例変異と復元

| 一時変異 | 落ちたoracle | 結果 |
|---|---|---|
| `changeSelfLanguage`に旧swap分岐を復活 | pure pair + service pair | 2 failed / 138 passed |
| me STT hintを`this.langs.myLang`から`auto`へ退行 | 初回/ライブ/provider + 障害復帰 | 2 failed / 20 skipped |
| committedなしrevisionのgeneration incrementを除去 | same/null cleanup→new distinct交差 | 1 failed / 10 skipped。旧`ja/ja`が新`ja/ko`の後に適用 |
| same/null時のphysical `deactivate()`をlogical `degrade()`に退行 | live translation停止 | 1 failed / 11 skipped。relay offだけでlive stop/cancel/drainが0 |
| suspended mode/path basisの保存を除去 | distinct→same→distinct再構築 | 1 failed / 11 skipped。後続distinctのlocal/relay effectが0 |

全変異は`apply_patch`で復元し、復元後のfocused suiteが236/236 PASSすることを再確認した。

#### 並行/交差oracle

- revision 2 same/nullが`setCloudAttempt(null)`内で停止→revision 3 distinct完了→revision 2解放:
  final Listen pairはrevision 3の1回だけ。
- revision 2 distinctがsafe boundary内で停止→revision 3 same完了→revision 2解放:
  old selection/local prepareは0、final pairはrevision 3 sameだけ。
- active `simultaneous/relay`→same→distinct:
  live stop-input/cancel-unsent/drain、relay off、exact same Listenを確認後、保持済み
  `mode=simultaneous/path=relay/local=not_required/cloud=relay`からnew epochを作り、
  relay attemptが最新distinct pairだけで復帰。
- active `consecutive/local`→same→distinct:
  exact same Listenの後、`mode=consecutive/path=local/local=required/cloud=not_required`を保って
  local publishだけを再構築し、cloud pathを捏造しない。

### K6 — 検証・収束

| コマンド | 結果 |
|---|---|
| `npm run typecheck` | PASS |
| focused `npx vitest run ...` 9 files | **236 passed / 236** |
| `npm run check:docs` | PASS。正当な既存reachability warning 24件 |
| root `node scripts/check-docs.mjs` | PASS。同じ既存warning 24件 |
| `git diff --check` | PASS |
| `npm test` | 185 files / 1762 passed、2 skipped。13 failed |

full suiteの13失敗は下記の環境制約に全数分類でき、変更した言語経路の失敗は0。

- worktreeからの相対パスにsibling `server` / `drivers` が無い: billing 2、pcmPlayer 1、NinjaMic pkg 1。
- 配布用native/model実体が隔離worktreeに無い: packaging 1、speaker asset 1。
- sandboxがUnix socket listenを`EPERM`にする: artifact factory 4。
- sandbox内のport/process起動が成立しない: serverPool 3。

### 選択軸スコア

| 軸 | 判定 | 根拠 |
|---|---|---|
| 1 要求追跡 | A | R26 / S1-1 / S11-10 / S11-14 / S46 / AP-60 / testを同期 |
| 2 UX | A | 編集したfieldだけ更新、same pair選択可、rollback既存維持 |
| 3 機能正確性 | A | RED→GREENと5系統のmutation oracle |
| 9 境界 | A | UI→store→IPC→runtime→STTをexact pair+revisionで追跡 |
| 10 IPC契約 | A | full nullable pairを受理。新channel/外部契約0 |
| 11 SSOT | A | 言語を`ListenOptions`へ集約し別`sttHint`を撤去 |
| 12 検証有効性 | A- | 負例は実際に失敗。実音声/providerはU |
| 14 変更性 | A | field replacementとmonotonic invalidationの2規則に縮約 |
| 15 単純性 | A | 二重hintを削除。translation featureとpreferencesの制約を分離 |

### findings ledger

| ID | severity | 状態 | 証拠 / 対処 |
|---|---|---|---|
| F-LANG-01 | S1 | closed | self選択の暗默swap。pure/service/UIで反対field不変を固定 |
| F-LANG-02 | S1 | closed | me STTの二重SSOT。初回/切替/provider/復帰のexact hintを固定 |
| F-LANG-03 | S1 | closed | same/null runtime callback抑止。exact Listen pairと翻訳非活性化を固定 |
| F-LANG-04 | S1 | closed | same/null cleanupと新distinctのrevision race。単調generation+交差test |
| F-LANG-05 | S1 | closed | same/nullがlogical stateだけ消しactive Personal/local Speakを止めない。physical phrase-boundary deactivate |
| F-LANG-06 | S1 | closed | transient same後のdistinctがcommitted=nullでListen-onlyに固着。bounded suspended basisからnew epoch再構築 |
| F-LANG-07 | S2 | closed | V1 migrationがsame pairを暗默置換。exact復元test |

### strengths / unknowns / 非適用

**Strengths**: preferences storeのrevision CAS、rendererのrevision単調ガード、`ListenPipeline.setLangsLive`の
session generationと直列transition、translation targetのsame-language空集合、feature開始時のclosed guardは
すでにあり、今回の修正はその境界漏れと二重SSOTの撤去に限定できた。

**Unknowns**:

- 実マイク/実タップで日本語→英語→日本語と会議中に切り替えた文言一致。
- OpenAI/relay/Whisper実providerのrequest metadataと再接続後の実認識品質。
- packaged Personal/Commercial GUIの再起動保持と長時間rapid switch。
- K6の2レーンは実装traceとoracle挑戦を分けたが、同一作業者が統合したため完全な別model独立性はない。

**N/A**: 課金額、認証・権限、決済、server API、driver protocol、削除/保持政策は今回変更0。

### K6 freeze

2026-09-02 09:35 JSTの最終candidateで以下を再実行した。

- `npm run typecheck`: PASS
- focused 9 files: **236 passed / 236**
- `npm run check:docs`: 本記録のstatus語彙の修正前に1件失敗し、
  統制語彙`active`へ復元後の再実行はPASS（既存reachability warning 24件のみ）。
- root `node scripts/check-docs.mjs`: PASS（同じ既存warningのみ）。
