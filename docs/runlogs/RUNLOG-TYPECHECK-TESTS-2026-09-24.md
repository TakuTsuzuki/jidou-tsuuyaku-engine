---
id: engine/runlog-typecheck-tests-2026-09-24
type: review
status: active
updated: 2026-09-30
---

# テスト・スクリプト型検査の拡大

役割: `codex/typecheck-tests` における型修正、意味を保持できない箇所、検証結果の記録。
更新条件: 残件の判断または追加検証が得られたとき。
対象基点: `f001574`。`src/` と削除予定の旧課金テストは未変更。push・統合は未実施。

## 変更

`tsconfig.test.json` で tests/scripts/experimental の TypeScript を検査する。
renderer の既存 ambient 宣言だけを明示的に取り込み、src の独立検査は既存設定を維持した。
未使用のfixture変数は許容する。`.ts` 拡張子importと副作用のみのentrypointも扱う。
`allowJs` は既存 `.mjs` helper のimportと型推論のためで、JavaScript内部の `checkJs` は有効にしていない。
`typecheck` は `tsc --noEmit && tsc --noEmit -p tsconfig.test.json`。
旧課金の `billingPurchase.test.ts` と `commercialQuotaState.test.ts` だけを理由付きで除外した。

入力本文・対象言語・期待値の意味を変えず、mockの引数・戻り値、必須メタデータ、リテラルの型、null許容、既存型の参照先を合わせた。
新規 `as any`、`as unknown as`、`@ts-expect-error` は追加していない。
不正入力を意図する拒否テストとVitestのreceiver型消失に限って、理由をコメントした型assertionを使った。

## 意味・前提の判断を要する残件（最重要）

以下は型エラーを隠さず残している。全体の `typecheck` が通らない理由でもある。

| ファイル:行 | 確認したずれ | 修正案・判断事項 |
|---|---|---|
| `tests/debugServer.test.ts:141`（fake `:91`、型 `:40`） | `/state` の `flow` を完全一致で検査するが、fakeも期待値も本番必須の `underruns` / `rebuffers` を欠く。fakeだけに0を補う一時コピーを実行すると当該assertが失敗（14 pass / 1 fail）。 | 必須2項目をfakeと期待値の双方に追加する判断が必要。期待値は変更していない。一時コピーは削除済み。関連する9件の型エラーを保持。 |
| `tests/billingSurface.test.ts:293,299` | コメントはPersonal/Commercialの文言混在を型で禁止すると主張するが、`PurchaseActionPresentation.visibleLabel` は両variantとも `string`。既存 `@ts-expect-error` 2件は不要扱いになっており、型保証が存在しない。 | 文言を型で閉じる仕様にするか、実行時のpresentation検査として設計し直す。directiveの削除だけでは解決としない。 |
| `tests/listenSessionBoundary.test.ts:387,407` | `ListenPipeline.start` に製品側ID `zh-Hans` を直接渡す。引数契約 `ListenLang` はwire側 `zh`。calendarのfakeに隠れて不正な引数が通る。 | `toWireV1('zh-Hans')` を境界で適用するか、pipelineの公開契約を変更する。入力は未変更。 |
| `scripts/lib/boostExplorer.ts:51` | `BoostEntry` にないreason `provider_unreachable` を探索カタログに入れている。既存castも型検査に失敗。 | 現行portが返す `provider_unavailable` 等との対応を確定し、探索入力を修正する。文字列の置換だけでは探索の意味が変わるので未変更。 |
| `scripts/e2e/cloud-credential-start.ts:115,159` | 削除済み `AppStatus.processingMode` / `cloudActive` を成功条件に使う。 | `processingState` から該当する遷移とlane成立を検査するよう受入条件を更新する。 |
| `scripts/e2e/language-v2-rollback-roundtrip.ts:107` | **旧版を起動する部分**で旧settings APIに `myLang` / `meetingLang` を渡すが、現在の `window.cockpit` 型はそれを許可しない。旧版の互換テストであり、直ちに無効な試験とはいえない。 | 旧版APIの独立した型契約と実行対象revisionを束縛する。現行settingsへ置き換えるとrollback試験の意味を失うため未変更。 |
| `scripts/experiments/live-delay-bench.ts:15,97,286,347,348,351,360,493` | 削除済み `SilenceGate`、`listen.translator.qualityModel`、旧 `speak.live` のsilence/energy設定を参照。 | 実験当時の実装として隔離するか、現行のgate・modelへ実験条件ごと更新する。 |
| `scripts/experiments/rt-class-probe.ts:42,46` | 削除済み `sendAudio` に16kHz PCMを渡す。現行APIは `sendAudio24`。 | 16→24kHz変換を含めて送信経路を更新する。メソッド名の置換だけでは音声速度と内容を壊す。 |
| `scripts/experiments/screen-obvious-spec-bugs.ts:8,37` | 削除済み `MinutesFactLedger.verifiedMinutesFactKind` を、多言語の合意文がdecisionとして認識されることを検査する条件で使用。 | 現行の議事録fact契約へ実験条件ごと移行するか、当時の版に束縛して履歴実験として隔離する。 |
| `scripts/simul-replay.ts:91` | `SourceTracker` に今は必須のsource languageを渡していない。任意WAVを受けるため一律の言語を補えない。 | CLI入力としてsource languageを必須化し、再生条件に記録する。 |

## src 側の型とworktree依存

- `src/renderer/src/commercial/TokenBilling.tsx:56`: `CommercialBillingSheet` は実装では `onClose` / `returnFocusRef` のみ使うが、`AccountBillingSurfaceProps` の全項目を必須にしている。テストは現在の契約に従う空値・no-opを追加済み。src担当が `Pick<AccountBillingSurfaceProps, 'onClose' | 'returnFocusRef'>` へ狭める余地がある。
- `src/renderer/src/billing/types.ts:62`: 文言混在を型で禁止するという上記テストの主張と、`visibleLabel: string` が不一致。型修正の要否は製品側の契約判断になる。
- 新たなsrc型exportは不要だった。`ProcessingMode` は既存のshared exportを使用し、audio routeの非公開 `Event` は公開 `reduce` の引数型から取得した。
- `tests/tokenBillingContract.test.ts:7`: `../../billing/src/app.js` がworktreeでは存在しない。`quotaContract.test.ts` のOpenAPI読込にも同じ兄弟配置依存がある。環境依存として残し、`any` 宣言や別実装への差し替えはしていない。

## 検査

検証結果は末尾の更新欄に記録する。実機・cloud E2Eは未実行（音声経路の本番実装は未変更）。

## 変更ファイルと要点

| ファイル | 要点 |
|---|---|
| `package.json` | src検査とtest検査を連続実行 |
| [scripts/artifact-factory-lib.mjs](../../scripts/artifact-factory-lib.mjs) | 既存関数のenvironmentをJSDocで明示 |
| [scripts/bench-translate-quality.ts](../../scripts/bench-translate-quality.ts) | 既存API引数・移動済みimport・バイナリbodyの型整合 |
| [scripts/e2e/cloud-credential-start.ts](../../scripts/e2e/cloud-credential-start.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/e2e/commercial-100-packaged-journey.ts](../../scripts/e2e/commercial-100-packaged-journey.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/e2e/commercial-keychain-startup.ts](../../scripts/e2e/commercial-keychain-startup.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/e2e/language-v2-le2e05-16.ts](../../scripts/e2e/language-v2-le2e05-16.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/e2e/language-v2-rollback-roundtrip.ts](../../scripts/e2e/language-v2-rollback-roundtrip.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/e2e/language-v2-safe-phase8.ts](../../scripts/e2e/language-v2-safe-phase8.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [scripts/experiments/dual-locale-demo.ts](../../scripts/experiments/dual-locale-demo.ts) | 既存API引数・移動済みimport・バイナリbodyの型整合 |
| [scripts/experiments/lang12-pair-probe.ts](../../scripts/experiments/lang12-pair-probe.ts) | 既存API引数・移動済みimport・バイナリbodyの型整合 |
| [scripts/test-local-stack.ts](../../scripts/test-local-stack.ts) | 既存API引数・移動済みimport・バイナリbodyの型整合 |
| [tests/acousticEcho.test.ts](../../tests/acousticEcho.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/appleMt.test.ts](../../tests/appleMt.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/appleOnlyPolicy.test.ts](../../tests/appleOnlyPolicy.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/appleSpeechDrain.test.ts](../../tests/appleSpeechDrain.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/appleSpeechStreaming.test.ts](../../tests/appleSpeechStreaming.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/artifactFactory.test.ts](../../tests/artifactFactory.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/audioRouteModel.test.ts](../../tests/audioRouteModel.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/boost/derive.test.ts](../../tests/boost/derive.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/boost/exploreRuntime.test.ts](../../tests/boost/exploreRuntime.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/calendarSync.test.ts](../../tests/calendarSync.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/captionRail.test.tsx](../../tests/captionRail.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/commercialAdmission.test.tsx](../../tests/commercialAdmission.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/commercialManagedLlm.test.ts](../../tests/commercialManagedLlm.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/commercialStagingNotice.test.tsx](../../tests/commercialStagingNotice.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/debugServer.test.ts](../../tests/debugServer.test.ts) | mock型・statusを整合、重複nullを除去。flow前提は保留 |
| [tests/e2e/designLint.e2e.ts](../../tests/e2e/designLint.e2e.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [tests/e2e/headerLanguageReturn.e2e.ts](../../tests/e2e/headerLanguageReturn.e2e.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [tests/e2e/sharedUiParity.e2e.ts](../../tests/e2e/sharedUiParity.e2e.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [tests/e2e/uiLanguage.e2e.ts](../../tests/e2e/uiLanguage.e2e.ts) | env・引数・optional値・重複propertyの型整合（実機未実行） |
| [tests/headerPerformanceMode.test.tsx](../../tests/headerPerformanceMode.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/helperProcesses.test.ts](../../tests/helperProcesses.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/helpers/commercialRuntimeConfig.ts](../../tests/helpers/commercialRuntimeConfig.ts) | 完全な公開metadataの型付きfakeを共用 |
| [tests/helpers/llmModeMock.ts](../../tests/helpers/llmModeMock.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/helpers/speakController.ts](../../tests/helpers/speakController.ts) | writeの戻り値を本番契約から参照 |
| [tests/historyV2.test.ts](../../tests/historyV2.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languagePreferencesRace.test.ts](../../tests/languagePreferencesRace.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languageProfile.test.ts](../../tests/languageProfile.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languageQualification.test.ts](../../tests/languageQualification.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languageRuntime.test.ts](../../tests/languageRuntime.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languageRuntimePairTransition.test.ts](../../tests/languageRuntimePairTransition.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/languageSettingsV2.test.tsx](../../tests/languageSettingsV2.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/listenSessionBoundary.test.ts](../../tests/listenSessionBoundary.test.ts) | emitとcalendar mockの引数型。言語入力2件は保留 |
| [tests/liveMinutesUsability.test.ts](../../tests/liveMinutesUsability.test.ts) | SDK全体へのcastを除去し、同一応答を返すfake fetchへ |
| [tests/localWhisperPreparation.test.ts](../../tests/localWhisperPreparation.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/micSession.test.ts](../../tests/micSession.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/minutesStore.test.ts](../../tests/minutesStore.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/ninjaMicHelperProtocol.test.ts](../../tests/ninjaMicHelperProtocol.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/operationalStatusNotice.test.tsx](../../tests/operationalStatusNotice.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/personalBillingAuthority.test.ts](../../tests/personalBillingAuthority.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/personalCredentialStartup.test.ts](../../tests/personalCredentialStartup.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/relay.test.ts](../../tests/relay.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/relayDedicated.test.ts](../../tests/relayDedicated.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/retentionDisclosure.test.tsx](../../tests/retentionDisclosure.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/settingsCloudTransition.test.tsx](../../tests/settingsCloudTransition.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/shortcutSettings.test.tsx](../../tests/shortcutSettings.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/simulSessionErrors.test.ts](../../tests/simulSessionErrors.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/speakLanguageSwitch.test.ts](../../tests/speakLanguageSwitch.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/speakRecovery.test.ts](../../tests/speakRecovery.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/speakingAssist.test.tsx](../../tests/speakingAssist.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/standaloneSpeechIndependentReview.test.ts](../../tests/standaloneSpeechIndependentReview.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/startWithoutTranslation.test.ts](../../tests/startWithoutTranslation.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/streamingSession.test.ts](../../tests/streamingSession.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/tokenBilling.test.ts](../../tests/tokenBilling.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/transcriptRenderingWork.test.tsx](../../tests/transcriptRenderingWork.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/whisperModelDownload.test.ts](../../tests/whisperModelDownload.test.ts) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| [tests/whisperModelRecovery.test.tsx](../../tests/whisperModelRecovery.test.tsx) | fixture/mock/型参照を現行契約に整合、assertの意味を維持 |
| `tsconfig.test.json` | 対象拡大・理由付きの設定と旧課金除外 |
| [docs/README.md](../README.md) | 今回の検証記録への索引 |
| `docs/runlogs/RUNLOG-TYPECHECK-TESTS-2026-09-24.md` | 変更一覧・判断を要する残件・検査結果 |

## 2026-09-24 最終検証結果

- `npm run typecheck`: **未通過**。srcの既存検査は通過、追加設定は **32件 / 11ファイル** が残る。ambient宣言等を整えて型修正に入った時点は234件 / 73ファイル。上表と外部billing importが残件の全件。
- `npx vitest run`（変更前）: **3510 passed / 17 skipped / 11 failed**、別途2 suiteがimport失敗。360 files中349 pass / 10 fail / 1 skip。
- `npx vitest run`（変更後・最終、他のテスト実行と並行しない状態）: **3512 passed / 17 skipped / 9 failed**、別途2 suiteがimport失敗。360 files中351 pass / 8 fail / 1 skip。
- 指定基準 **3534 pass / 9 skipped** はこのworktreeの変更前にも再現していない。変更前後の結果も完全一致ではないため、完了条件を満たしたとは扱わない。
- 変更したunit test **49ファイルを各々 `npx vitest run <file>` で実行**。48ファイルは通過。`acousticEcho.test.ts` は28 pass / 2 failで、失敗は変更前と同じ `vendor/bin/audio-aec` 不在。
- `languageSettingsV2.test.tsx` の個別初回は1件失敗（async snapshot反映前の8言語表示を読み、fixtureの12言語と不一致）。変更前コードの単独実行17 pass、変更後再実行17 pass。期待値や待機条件は変更していない。
- 中間の全体実行で `streamingSession` の5秒timeoutが1件発生したが、個別43 pass・最終全体実行でも通過。baselineの `listenSessionBoundary` / `recordingOptIn` / packaging署名timeoutも最終では解消。native資産、OS入力権限、兄弟billing配置に由来する失敗は残る。
- `npm run check:docs`: **未通過**。合成rootで既存参照等82件が不成立、続くpricing checkerもworktree相対パスで見つからない。今回の報告書自身のリンクは個別確認済み。
- `git diff --check`: 通過。`src/`、`tests/billingPurchase.test.ts`、`tests/commercialQuotaState.test.ts` に差分なし。全体テストで生成された追跡済みaudio-explorerカタログは作業前内容へ戻した。

全体テストの固定的な失敗: `quotaContract` / `tokenBillingContract`（billing配置）、`acousticEcho`（native helper）、`hotkeyClaim` / `nativeShortcutService`（sandbox/OS入力）、`packaging`（native同梱資産）、`relayDedicatedIntegration`（harness起動）、`speakerReleaseAssets`（モデル資産）。
テスト実行がvendor配下へ一部helperを生成するため、packagingの「生成済み資産」判定は初回と後続実行でも変わった。

ローカル生ログ: `/tmp/typecheck-tests-baseline.log`、`/tmp/typecheck-tests-final-typecheck.log`、`/tmp/typecheck-tests-final-vitest-standalone.log`、`/tmp/typecheck-tests-individual/`、`/tmp/typecheck-tests-debug-flow-probe.log`。
報告時点でsrcの変更、型抑制、残件ファイルの追加除外は行っていない。

## 統合後の残件処理(2026-09-24、PM=Claude)

`audit/core-2026-09-24` へ統合し、残り 32 件(統合で増えた自分の変更由来 3 件を含め 35 件)を次のとおり閉じた。`npm run typecheck`(src+tests/scripts/experimental)は **0 件**。

| 残件 | 処理 |
|---|---|
| `debugServer.test.ts` の flow/AEC カウンタ | fake と期待値の両方へ本番の必須項目(`underruns`/`rebuffers`、`referenceMatched` ほか4項目)を足した。サーバは素通しで、期待値は部分一致のため検査の意味は変わらない |
| `billingSurface.test.ts` の `@ts-expect-error` 2件 | 本番型は文言を `string` で持ち、混在を型で禁止していなかった(指令は一度も効いていなかった)。型の主張を外し、生成関数の出力で文言が混ざらないことを検査する形へ置換 |
| `listenSessionBoundary.test.ts` の `zh-Hans` | wire 言語(`zh`)を受ける `ListenPipeline.start` へ製品 ID を渡していた試験側の誤り。本番は `AudioRuntime.toListenOptions` で変換してから渡す |
| `scripts/lib/boostExplorer.ts` | `BoostEntry` に存在しない入場(`unavailable:provider_unreachable`)を探索していた。外した |
| `scripts/simul-replay.ts` | `SourceTracker` の必須 source language を `--lang`(既定 ja)で渡す |
| `scripts/e2e/cloud-credential-start.ts` / `language-v2-rollback-roundtrip.ts` | 旧 `processingMode/cloudActive` を `processingState.kind` へ。旧 build の settings IPC へ legacy 形式で書く箇所は意図を注記して型を合わせた |
| `scripts/experiments/**` | 監査・runlog の根拠として残す凍結済み実験(削除済みモジュールを import するものを含む)。`tsconfig.test.json` の対象外とし理由を注記。`audio-aec-wav-replay.ts` の vad import だけは移設先へ直した |

## 監査第2段の後の全体検証(2026-09-24、PM=Claude)

要件の対応表で見つかった欠陥(L2/L5/L13/C2/C3/C7/C9/M2/S3)と、仕様と逆・空振り・撤去済みを検査していたテストを直した後の結果。
記録と処置の一覧は [コア機能の全体監査](../audits/CORE-AUDIT-2026-09-24.md) を正とする。

- `npx vitest run`: **3582 passed / 9 skipped / 4 failed(361 files)**。4件はいずれも時間切れ(`acousticEcho`・`packaging`・`streamingSession`・`uiCopyCoverage`)で、Astra の検証が並行してテストを回していた負荷下の実行。4ファイルを単独で再実行して **101 passed**。
- `npm run typecheck`(src+tests/scripts/experimental): **0 件**。
- `npm run check:docs`: OK(server/ 配下の2ホップ外 WARN は既存)。
- `npm run check:state-machines`: **13 passed**、design-check 15要件でエラー0件。
- 音声経路の実機 E2E は未実施(既定入力の切替と音声再生を伴うため、利用者の承認待ち)。

## Astra V1〜V7修正後の全体検証(2026-09-24)

対象: `audit/core-2026-09-24`、コード/テスト最終revision `8270346`(V1〜V7は`4721cfb`〜`86367b1`)。macOS 26.4 / Node 20.19.3 / Vitest 4.1.10、OWNER端末で実行。各処置と変異の結果は[監査②](../audits/CORE-AUDIT-2026-09-24.md#astra-検証v1v7と処置)を参照。

- 全体 `npx vitest run --maxWorkers=4`: **362 files passed / 3617 tests passed / 9 skipped / 0 failed**。15:10:12 JST開始、100.13秒。テスト同士以外の重い検査を並行せず、OS検査に必要なsandbox外実行で確認。
- 初回のsandbox内 `npx vitest run`: 3605 passed / 13 skipped / 8 failed。ノート境界をawaitしない2件とcontextDigest移設前パス1件を`8270346`で修正。残るOSテスト用設定・Carbon登録・署名検査・負荷timeoutは、該当4ファイルの権限付き再実行で64 passed / 3 skipped、その後の上記全体実行でも通過。失敗をskipへ変える変更は行っていない。
- `npm run typecheck`(src+tests/scripts/experimental): **0件**。`npm run check:docs`: **通過**(既存の文書到達深度WARNあり、料金policy検査も通過)。`git diff --check`: 通過。
- V1〜V7の変異はすべて意図した失敗を検出し、復元後の関連suiteは通過。V7は本物のHeaderBarへ`disabled={true}`をclassNameの前に追加する変異と、onToggleListen無効化の両方を検出した。
- 構造確認: V1は`open(id) → 観測 → 同じidの本文補充 → settle`、V2は`交換所有 → STT/翻訳排水 → 新ノート/STT設置 → finally解放`、V6は`stopping → 停止/降格結果 → 所有中だけoff → throw`。別発話の観測混入、境界途中の再開、古いOFFの上書きを対応する回帰で検査した。
- **実機音声E2Eは利用者の指示で未実施**。実Apple認識・訳音声の相手側送達・CoreAudio復元は未検証。次回は監査④の実機手順で、長尺逐次の送達/欠落注記、新ノートと言語切替の境界帰属、live停滞時の通知/復旧、障害停止時の実マイク復元を確認する。server/は編集せず、root confidential/は開いていない。

生ログ: `/private/tmp/astra-v-fixes/`(各Vのred/green/mutation、全体/typecheck/docs)。最終全体ログ`final-vitest-verified.log`のSHA-256: `5cb63279c8612307d1d152683aca408c34f574d246a14fde6992ce763f9f011a`。

## 仕上げの監査と実機 E2E(2026-09-29、PM=Claude)

対象: `audit/fixes-2026-09-29`(`.worktrees/audit-fixes`)、最終コード revision `b390c94`。macOS 26.4、OWNER端末。記録と処置は[コア機能の全体監査](../audits/CORE-AUDIT-2026-09-24.md) ⑤ を正とする。

- `npx vitest run`: **3747 passed / 9 skipped / 2 failed(376 files)**。2件は packaging の P-09・P23(worktree に配布物の一部が無い環境だけの失敗。master の作業ツリーでは通る)。1回目の全件実行では負荷下で `settingsCloudTransition` も落ち、単独で3回通過。
- `npm run typecheck`(src+tests/scripts/experimental): **0 件**。`node scripts/check-docs.mjs`(worktree 合成ルート): **OK(518 Markdown)**、2ホップ外 WARN は既存。
- 実機 E2E(開始前に音声入出力を使うアプリが無いことを `audio-setup capture-readers` で確認。終了後に既定入力が元の機器へ戻ったことを確認):
  - `npm run test:e2e:local`: V1 / V1 translation / V2 / V2 translation / V5 / V8 live拒否 / V11(同時発話・speaking中・流量 dropped=0・zh)/ V13(違反0)すべて ✅。S9-2a の後に再実行して同じ結果。
  - `npm run test:e2e:seq`(V3): ja→en ✅(peak 0.122)、en→ja ✅(0.075)、zh→en ✅(0.251)。修正前は master でも3方向とも「録音に入らない」。
  - `npm run test:e2e:mic`(V9、音量 0.05): ✅。
  - `npm run test:e2e:simul-guard`: 手順1〜3 ✅。手順4の注釈は修正後「同時通訳の接続を再開できなかったため、停止しました。」(修正前は「仮想マイクへ切り替えられなかったため、通訳を開始できませんでした」、AP-133)。
- 未実施: cloud の `npm run test:e2e`(worktree に API キーを置かない)、`npm run test:e2e:start-real`(スピーカー再生と部屋の実マイク録音を伴う)。

### Astra の独立検証と修正後の再検証(2026-09-30)

- Astra(`codex exec -m gpt-6-astra`、reasoning high、読み取り専用)で14コミットを検証: P1 0 / P2 1(L-A7 の残りの経路、合成で旧4フレーム混入)/ P3 1(監査結論の範囲)。関連32ファイルのテストは Astra 側で 576 passed / 1 skipped。
- `fbe3a1d` で P2 を修正。回帰テストは修正前に同じ4フレームの混入で落ちることを確認。
- 修正後の `npx vitest run`: **3749 passed / 9 skipped / 2 failed**(packaging P-09・P23、worktree の環境だけ)。`npm run typecheck` 0件。
- 修正後の `npm run test:e2e:local`: V1〜V13 すべて ✅(V11 流量 dropped=0、V13 違反0)。
