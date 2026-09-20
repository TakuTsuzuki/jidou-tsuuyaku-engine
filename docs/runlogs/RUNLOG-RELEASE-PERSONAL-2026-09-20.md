---
id: engine/runlog-release-personal-2026-09-20
type: review
status: active
tags: [release, personal, driver, signing]
updated: 2026-09-20
---

# RUNLOG: Personal 配布物(署名・公証)と販売前 gate の実走(2026-09-20)

> **役割**: Track A(Personal)の「署名・公証・staple・Gatekeeper」と、driver 側 gate(署名済み pkg・実 HAL soak)、
> 実コーパス gate、議事録未完了の是正を、同一日の成果物 hash 付きで記録する。
> **正本の位置**: gate 台帳は root [RELEASE-PLAN](../../../docs/operations/RELEASE-PLAN.md)。ここは証跡。

## 1. 署名・公証の経路(broker 不要、この Mac の Keychain だけ)

| 対象 | スクリプト | 検査 |
|---|---|---|
| NinjaMic.pkg | drivers `mac/scripts/release/sign-notarize-local.sh` | bundle を Developer ID Application(Hardened Runtime・secure timestamp)で署名 → `pkgbuild` → `productsign`(Developer ID Installer)→ `notarytool --wait` → `stapler staple/validate` → `spctl -t install` → `release-evidence.json` |
| 同梱 | engine `scripts/materialize-ninjamic-signed-pkg.mjs` | 署名・staple・Gatekeeper・payload の Developer ID・release tuple・evidence の sha/commit を検査し、系譜 sidecar **schemaVersion 2 / distributionAllowed: true** で `vendor/drivers/` へ |
| app | engine `scripts/release-sign-personal.sh` | inside-out 署名(dylib/.node/vendor/bin → framework → helper app(entitlements)→ 本体)→ DMG → 公証 → staple → `spctl -t open` / `-t exec` → `release-evidence.json` |

dry-run で確認した事実: `finalize-signature.sh`(ローカル用、`--timestamp=none`)のままの app は公証で 59 件拒否
(secure timestamp 無し・同梱 helper/dylib の Developer ID 無し・同梱 pkg 無署名)。inside-out 署名で 58 件解消、
残り 1 件(同梱 pkg)は署名済み pkg の同梱で解消。

## 2. driver 0.1.9 / build 10

- **P0 修正**(実 HAL soak 0.1.8 で発見): 送話プロセス(最初の client、StartIO を運ぶ)が終了し録音側が残ると、
  `RemoveDeviceClient` が装置 I/O を閉じ、以後の WriteMix が全数 `admitEpochZero` で拒否された(570 s)。HAL は他 client が
  読み続ける間 StartIO を出し直さない。0.1.9 は Remove で装置 I/O を閉じず(登録 client が他に無いときだけ閉じる)、
  StopIO は名指し client の有無に関係なく装置の停止として数える。cargo test
  `device_io_survives_removal_of_the_client_that_carried_start_io`(旧挙動へ戻すと RED)。
- nmdc v4(入口/復路の計数、callback 最大所要 ns)、実 HAL soak harness(`mac/harness/real-hal-soak.sh`)。
- 署名済み pkg: sha256 `225b215ae6fcb401007315908f7cc790c00936eb9403bedf47cb39d2c667ef4d`、公証 `71457959-496c-4536-bcd3-9be3ed04925c`
  Accepted、`spctl -t install` accepted(source=Notarized Developer ID)。証跡 drivers `docs/evidence/signed-pkg-0.1.9-build10.json`。
- drivers commits: `c56ce57`(0.1.9)、`0dae7c2`(compat)、`0190104`(evidence)。

## 3. 実コーパス gate(S63、Apple 経路)

`npm run gate:local-corpus` = **GREEN**(schemaVersion 2)。両 scenario PASS(silent-near-end: remote 37/37、me 0/0、leak 0 /
double-talk: remote 6/6、me 3/3、leak 0)、AEC 1:1、drops 0、contentFields 0、external 0。Apple 認識器は run 間で非決定的
(5 run で 37/38、digest 3 種)なので transcript digest は record-only、入力 SHA・件数帯・leak・drops・latency・cadence を gating とする
(PM 判断。owner 確認事項は [RUNLOG-LOCAL-CORPUS-APPLE](RUNLOG-LOCAL-CORPUS-APPLE-2026-09-20.md) §3)。

## 4. 未完(この記録の時点)

- 議事録未完了(minutes-incomplete)の根治 → 別セッション記録(後述で更新)。
- 署名済み 0.1.9 の導入と導入後 soak(COMPAT-DVR-003/004 の合格判定)。
- 署名済み app の DMG 公証・staple・導入・TCC 再付与・会議アプリ 2 種。
