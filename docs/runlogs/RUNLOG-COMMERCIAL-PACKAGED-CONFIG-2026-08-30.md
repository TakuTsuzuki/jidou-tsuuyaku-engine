---
id: engine/runlog-commercial-packaged-config-2026-08-30
type: review
status: active
tags: [commercial, release, packaging, oauth, authority, audit]
updated: 2026-08-30
---

# RUNLOG — Commercial packaged runtime config / OAuth callback

> **役割**: baseline `2178c4863ac75fe86381ae23f0408d02430620a4`で確認した
> Finder起動S4 blockerと、その最小修正・検証の証跡。現行仕様は[S37-6/S37-7](../SPECS.md)。

## Frozen finding / bounded AuditPlan

- Commercial runtime configのconsumerは`commercialRuntimeConfig()`へ収束するが、baselineはroot/server
  authority path+SHAとSupabase publishable keyを`process.env`だけから読み、builder/factoryが`.app`へ
  materializeしない。Finder起動ではconfig=nullとなりlogin不能だった。
- runtimeには`setAsDefaultProtocolClient`と`open-url` handlerがある一方、baselineのactual
  `Info.plist`に`CFBundleURLTypes`がなく、OAuth callbackのOS配送も成立しなかった。
- 計画は(CORE-0/0b/6) consumer/producer列挙、build-time exact authority検証、Commercial customer artifact
  だけへのresource/plist固定、env優先順位のfail-close、actual packaged configured-login oracleの5点に限定した。
  決済・外部login・署名・notary・network effectは実行対象外とした。

## Changed mechanism

- `config.ts`と単一materializerが、configured root exact bytes、server exact projection、両SHA、
  publishable-key SHAを検証し、path/secretを除いた`commercial-runtime-config.v1.json`を生成する。
  unconfigured/null/partial/hash mismatch/service-role系keyは生成前に拒否する。
- runtimeは5個のexplicit env入力が1個でも存在すればenvだけを評価し、失敗時にresourceへ逃げない。
  全て無い場合だけtarget `app.asar`相対のResourcesを読み、authority bytesを再hash検証する。
- `build-edition.sh`とartifact factory `commercial-100`が同じmaterializerを使う。PersonalとCommercial
  dependency artifactはresource/key/callback宣言を含めない。builderはcustomer Commercialの
  `Info.plist`へexact `jidotsuyaku` URL typeを出す。
- artifact factoryはsign broker admission前にresourceの物理ファイル・closed shape・hash・configured
  projection・publishable keyとplist callback宣言を再検証する。
- packaged oracleはactual app.asar/Resources/Info.plistを読み、全`JIDO_COMMERCIAL_*`を除いた起動から
  HTTPS Supabase authorize `openExternal`を1件だけ捕捉し、callback前network/actual browser effect 0を要求する。
- native helperのpre-sign raw SHA一致は`check-required-native-helpers.mjs`が所有する。codesignはMach-O bytesを
  正当に変更するため、post-package oracleはraw SHAを再要求せず、source SHA/behavior markerの埋込とhelperの
  strict signature、appのdeep strict signatureを検証する。post-sign phaseでは`JIDO_EXPECTED_TEAM_ID`が必須で、
  app/helper両方のTeam ID、non-ad-hoc Hardened Runtime、designated requirementのApple generic anchor、
  Developer ID Application leaf OID、leaf OUを照合し、app DRはexact bundle identifierも要求する。
  `Timestamp=none`はsecure timestampとして扱わない。`codesign -d`の`Authority=`表示は証明書の
  表示可否で`(unavailable)`になりうるため判定に使わず、expected CNはsigning actionのreceiptが所有する。
- ceremony順序を循環させないためoracleはtyped phaseを必須にする。`pre-sign-configured`はunsigned directoryの
  config/loginと隔離コピーtree不変だけを検査し、結果を明示的にnon-release evidenceとする。`post-sign-release`は
  新plan/GO後だけ実行し、Team/DR/Hardened Runtime/secure timestamp/deep strictを満たした場合だけartifact admissionとする。

## TDD / verification

| 条件 | コマンド | 結果 |
|---|---|---|
| RED | `npx vitest run tests/commercialRuntimeConfig.test.ts tests/packaging.test.ts tests/commercial100PackagedJourney.test.ts --reporter=dot` | 意図した6 failure(resource API/producer/configured oracle欠落)。別に既知のignored native asset欠落1件 |
| focused GREEN | `npx vitest run tests/commercialRuntimeConfig.test.ts tests/commercial.test.ts tests/commercial100PackagedJourney.test.ts --reporter=dot` | 3 files / 41 passed |
| builder/Personal negative | `npx vitest run tests/packaging.test.ts -t "S37-7" --reporter=dot` | 1 passed |
| pre-sign negative | `npx vitest run tests/artifactFactory.test.ts -t "Commercial100.*(resource|callback)" --reporter=dot` | 2 passed、broker effect 0 |
| artifact factory全profile | `npx vitest run tests/artifactFactory.test.ts --reporter=dot` | sandbox外で19 passed（sandbox内Unix socket EPERMを分離） |
| 全unit回帰 | `npm test -- --reporter=dot` | sandbox外で1647 passed / 8 failed / 2 skipped。8件はrepo内worktreeからの`../server`/`../drivers`不在とgit-ignored native/helper/model不在に限定。変更対象のfocused suiteは全緑 |
| type | `npm run typecheck` | exit 0 |
| Commercial compile | `JIDO_EDITION=commercial npx electron-vite build` | exit 0、main/preload/renderer生成 |
| canonical authority materialize | root `cbf4a75.../RELEASE-ENVIRONMENT-0.3.json` + server `6003ad90.../commercial-live-public-authority.json` + publishable key | resource SHA `64d05dfac3706b4742e7dbc3f9d7c85d81b9ae2b15de04857e516aaf20c43651`、secret/service-role marker 0 |
| helper/signature統合 | `vitest run tests/commercial100PackagedJourney.test.ts tests/swiftHelperLineage.test.ts tests/packagedSwiftHelpers.test.ts tests/packaging.test.ts` | 4 files / 35 passed。署名後raw SHA drift positive、missing/stale、asar test-host、Commercial Team/DR/runtime/timestamp negativeを含む |
| actual 10 helper build | `npm run build:native:required` + `node scripts/check-required-native-helpers.mjs` | 10 binary / 10 manifest / source SHA埋込 / behavior marker / minOSすべてPASS |
| actual clean package preflight | `npm run preflight:dist -- --edition=commercial` + `CSC_IDENTITY_AUTO_DISCOVERY=false electron-builder ...` | native 10本/whisper/edition manifest/runtime resource/Info.plist PASS。electron-builder ad-hoc出力はpre-sign非release directoryとしてのみ使用、notary 0 |
| post-sign oracle regression | pre-sign manifest binary SHAとpost-sign packaged Mach-O raw SHAが異なるactual artifact | raw SHA差を正当なcodesign mutationとして分離。source SHA `af750d34...38ff0`、埋込SHA、exact 3 behavior marker、helper strict/app deep strictでGREEN |
| actual `pre-sign-configured` E2E | `JIDO_COMMERCIAL_PACKAGED_E2E_PHASE=pre-sign-configured npm run test:e2e:commercial-100-packaged` | GREEN / `configured-login-non-release`。actual app.asar SHA `377ccec6...2a500`、2675 entries、tree SHA `2454fdf2...d7875`がlogin/quit前後不変。root SHA `829e6902...30b0`、server SHA `c9b39501...592c`、key SHA `e22a48bf...e4b6`、Supabase Google PKCE 1件捕捉、actual browser 0/network 0、正常終了 |
| docs | `npm run check:docs` | `OK: 355 Markdown、161 metadata ID、2 manifest、governance v2`（既知の到達距離WARNのみ） |
| hygiene | `git diff --check` | exit 0 |

## Candidate verdict / remaining admission

canonical public authorityの同梱、10 helperの事前materialize/lineage、packaged runtime compile禁止、
Commercial ad-hoc fallback禁止、typed configured-login oracleが成立し、**実装candidateのS4 blockerは修正済み**。
root authorityはcommit `cbf4a75eedf530426b82352bcc936273ca59a8b1` / SHA
`829e69021b81f44c75eb4260861ffdba98667baf5645b64d3cc70ae6f4f830b0`、server authorityはcommit
`6003ad90a4f19df78d9ee4579392ab7a8679f686` / SHA
`c9b39501db2cf1d30502617712e7cec66c6104a95b8f19fa6ebb682d4b6a592c`で固定した。
本candidateはservice-role key/tokenをsource/docへ保存せず、同梱keyはpublishable keyだけである。

初回actualで判明したResources runtime compile経路は、必須10 helperの単一pre-sign materializer、source SHA埋込、
asar test-hostを含むpackaged read-only fail-closeへ置換した。pre-sign E2Eの隔離コピーtreeはlogin/quit後も不変だった。

残るのはceremony admissionであり実装blockerではない。Developer ID署名、notary、upload、deploy、paymentは実行していない。
独立review後に新release tuple/effect-zero planを固定し、別のOWNER GO後にdistribution-approved NinjaMic pkgを使うofficial
artifact factoryと`post-sign-release` E2Eを通すまで、配布artifact完成とは記録しない。
