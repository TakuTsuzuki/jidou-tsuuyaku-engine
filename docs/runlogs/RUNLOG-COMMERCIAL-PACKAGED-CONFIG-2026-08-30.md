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

## TDD / verification

| 条件 | コマンド | 結果 |
|---|---|---|
| RED | `npx vitest run tests/commercialRuntimeConfig.test.ts tests/packaging.test.ts tests/commercial100PackagedJourney.test.ts --reporter=dot` | 意図した6 failure(resource API/producer/configured oracle欠落)。別に既知のignored native asset欠落1件 |
| focused GREEN | `npx vitest run tests/commercialRuntimeConfig.test.ts tests/commercial.test.ts tests/commercial100PackagedJourney.test.ts --reporter=dot` | 3 files / 41 passed |
| builder/Personal negative | `npx vitest run tests/packaging.test.ts -t "S37-7" --reporter=dot` | 1 passed |
| pre-sign negative | `npx vitest run tests/artifactFactory.test.ts -t "Commercial100.*(resource|callback)" --reporter=dot` | 2 passed、broker effect 0 |
| artifact factory全profile | `npx vitest run tests/artifactFactory.test.ts --reporter=dot` | sandbox外で17 passed（sandbox内Unix socket EPERMを分離） |
| 全unit回帰 | `npm test -- --reporter=dot` | sandbox外で1647 passed / 8 failed / 2 skipped。8件はrepo内worktreeからの`../server`/`../drivers`不在とgit-ignored native/helper/model不在に限定。変更対象のfocused suiteは全緑 |
| type | `npm run typecheck` | exit 0 |
| Commercial compile | `JIDO_EDITION=commercial npx electron-vite build` | exit 0、main/preload/renderer生成 |
| docs | `npm run check:docs` | `OK: 345 Markdown、159 metadata ID、2 manifest、governance v2` |
| hygiene | `git diff --check` | exit 0 |

## Candidate verdict / remaining admission

**実装candidateはS4修正済み。実リリースadmissionは未完了**。rootの
`RELEASE-ENVIRONMENT-0.3.json`がowner承認済み`configured` authorityになること、およびserverの
secret-free commercial-live public authority候補がcanonical main上のexact commit/path/hashとして確定することが残る。
その2入力とpublishable keyをceremonyでbuild-time入力し、actual package oracleを通した新artifactが必要である。
本candidateはproduction key bytes、service-role key、tokenをsource/docへ保存していない。
owner-configured production authorityが未確定で、このworktreeにはgit-ignored native release assetsも無いため、
actual `.app` package/configured-login E2Eはこのcandidate作成中には実行していない（成功とは記録しない）。
