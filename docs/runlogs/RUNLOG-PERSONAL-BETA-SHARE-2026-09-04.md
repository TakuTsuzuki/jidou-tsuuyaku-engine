---
id: engine/runlog-personal-beta-share-2026-09-04
type: runbook
status: active
tags: [release, security, e2e, driver]
updated: 2026-09-04
---

# Personal限定β 共有記録（2026-09-04）

> **役割**: 知人2〜5名へ渡すPersonal/BYOK版について、GitHub統合候補、検証、配布物、既知の制約を同じrevisionへ結び付ける。
> **更新条件**: 候補commit、ビルド入力、検証結果、配布artifact、停止条件、既知問題が変わるとき。

## 対象と境界

- 対象repoは`jidou-tsuuyaku-engine`のみ。Personal版は利用者自身のOpenAI APIキーでproviderへ直接接続する。
- `kakigori-server`、Commercial認証、残高、quota、購入、relayは対象外であり、Personal bundleへ含めない。
- root製品ブックは今回の実装・配布artifactの入力ではなく、変更対象外とする。
- NinjaMicはcleanな`jidou-tsuuyaku-drivers`を固定入力としてengineがpkgを生成・同梱する。driver sourceに変更がない限りdrivers repoは変更しない。
- 実データ、実APIキー、production mutation、外部providerへの音声送信は検証対象外。合成fixtureとローカル検証を使う。

## 不変条件

1. Personalのmain/preload/rendererへCommercial moduleを含めない。
2. OpenAI APIキーはmain processの安全な保存境界からrendererへ出さない。
3. APIキーまたは接続確認がない場合、Localは利用可能なまま、Boostと同時通訳だけを成立させない。
4. Personal版からログイン、残高確認、購入、Commercial relayを起動しない。
5. 共有するartifactは、統合済みcommit、ビルド入力、SHA-256、署名・公証状態を明記する。
6. PersonalとCommercialは共通コア・状態union・presentation selector・UIを同一revisionで使い、差分をedition adapterへ閉じる。PRごとに両editionをcompileし、相互混入と表示・状態のdriftをCIで拒否する。
7. push前にGit全履歴をgitleaksで検査し、実APIキーやcredentialが1件でもあればpushを停止する。GitHub側でも同じsecret gateを再実行する。

## 候補と検証

- source candidate: `d93e93b`（edition parity / secret gateを含む。以後は記録更新のみ）
- branch: `codex/personal-beta-share-20260904`
- GitHub PR: `#5`（`codex/personal-beta-share-20260904` → `master`）
- environment: macOS Darwin 25.4.0 arm64、Node 20.19.3、Electron 41.7.1
- drivers input: `e476912a652f9a945bcc0097157a7c6fd1fcc8ee`
- `tsc --noEmit`: PASS
- Personal focused tests: 13 files、115 PASS、2 skip
- edition parity tests: 15 files、190 PASS
- packaging tests: 23 PASS（clean CIのbundle-only正例と、Personal↔Commercial相互marker混入の負例を含む）
- Personal / Commercial compile + bundle-only preflight: ともにPASS
- `npm run build:personal`: PASS
- Personal main/preload/renderer manifest: PASS。Commercial module 0
- packaged app: `dist/personal/mac-arm64/自動通訳くん.app`、417 MB、`app.asar` SHA-256 `a72c25b349b9cb2f167a81ab44c71fb2aa2f4c2a933c9e8b94c56c6f265d9b87`
- bundled NinjaMic pkg SHA-256: `09a0bbec06730220c010385e9211cc7306e650579320454183979719d500fed4`
- staged source diff secret scan: 6.21 MB、検出0
- branch全履歴secret scan: 371 commits / 9.32 MB、検出0（gitleaks 8.30.1、redacted output）
- clean detached engine worktreeの文書検査: engine内の違反0。合成対象rootの未コミット文書4件が、root側に存在しない`provider-cost-calibration-summary-2026-08-30.json`を参照するため全体結果はFAIL。今回のengine候補とroot変更を同じPRへ混ぜず、root ownerへ分離する。
- clean detached PR headのfull Vitest: 218中212 files、1999 PASS、4 skip、7 environment failures。失敗はworktree内に兄弟server/drivers、無視対象speaker model/native helper、過去evidenceがない固定パス参照で、候補コードのassertion failureは0。
- `npm audit --omit=dev`: production dependencyの既知脆弱性0。`npm ci`の全依存監査が報告した16 high / 1 criticalはdev dependency側であり、Personal配布runtimeへは含まれない。

build前に残っていた片側だけの`vendor/drivers/NinjaMic.pkg`は削除せず`/private/tmp/jido-personal-partial-20260904-1558/`へ退避し、cleanなdrivers sourceからpkgとlineage manifestを再生成した。最初の検証shellはNode 18、次はsystem toolを欠く縮小PATHだったため、最終結果にはNode 20.19.3、Cargo、`/usr/bin`、`/usr/sbin`を明示した成功runだけを採用する。

## 配布HOLD

- このMacのDeveloper ID Application identityは0件。appはdeep strict検証済みのad-hoc署名で、`TeamIdentifier=not set`。
- NinjaMic manifestは`distributionAllowed=false`のunsigned local preflight。
- Developer ID署名、notarization、staple、clean Macへのinstall試験は未実施。

したがって、この時点で許可できるのはprivate GitHubへのソース統合までである。生成済み`.app`を知人へ配布せず、Developer ID Applicationでapp、Developer ID InstallerでNinjaMic pkgを署名し、notary/staple/Gatekeeper検証を通した同一commitのartifactを次の配布候補とする。
