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

## 4. 議事録未完了(minutes-incomplete)の根治

AP-105 / S49-5(v2)・S49-6・S49-7。原因は時間切れではなく、(A) 端末内 MT lane への `source=auto` が 12 言語候補で誤判定し
未導入ペアで失敗 → 要約済み根拠が「未要約」へ化ける、(B) 言い直し 1 件を未要約と数える、の 2 つ。実会議録音の replay で
before 4/4 incomplete → after 4/4 complete。記録 = [RUNLOG-MINUTES-FINALIZATION](RUNLOG-MINUTES-FINALIZATION-2026-09-20.md)。

## 5. Personal 配布物(署名・公証・staple 済み)

| 成果物 | 値 |
|---|---|
| DMG | `dist/personal/release/jido-tsuyaku-kun-personal-0.1.0-arm64.dmg` sha256 `3ab79a6f3e93625a43b32bb3e52d3ad2c5fd245fb8b06f95ad0e2dcc1434d3af` |
| 公証 | app `59432aa3-ad8a-4a0f-a5be-be401dcddbf9` Accepted、DMG `0f97b80d-ec28-403a-959c-38cab7d230c1` Accepted、issues なし |
| Gatekeeper | mount した app: `accepted source=Notarized Developer ID`(DMG 自体の `spctl -t open` は macOS 26 で "Insufficient Context" を返すため情報のみ) |
| 同梱 driver | NinjaMic 0.1.9 / build 10 署名済み pkg(sha `225b215a…`) |
| 実コーパス gate | GREEN(build 手順の中で実走) |
| engine | commit `494a00f`(証跡 `docs/evidence/personal-release-2026-09-20/`) |

配布 build 手順: `source ../.local-audio-corpus/owner-release.env` → `scripts/build-edition.sh personal` と同じ手順(gate → materialize → build → preflight → electron-builder → finalize → entitlements)→ `bash scripts/release-sign-personal.sh`。

導入: DMG から `/Applications` へ(旧 app は `自動通訳くん.app.before-release-20260920`)。`tccutil reset Microphone` で初回権限導線を再現。
起動時に driver 0.1.8 → 0.1.9 の更新確認が出る(単一の管理者導入)。

## 6. 導入後の実機確認(owner が app の起動時プロンプトで 0.1.9 を導入、17:21)

| 項目 | 結果 | 証跡 |
|---|---|---|
| 導入版 | NinjaMic 0.1.9 / build 10(Developer ID + Hardened Runtime、公証済み) | `plutil` / soak JSON の `driver.signed` |
| 実 HAL soak 600 s(COMPAT-DVR-003/004) | **合格**: 拒否 0、全 40 窓に信号、滞留 0、WriteMix 最大 92.5 µs / ReadInput 152 µs、既定入出力不変。無音は writer 再起動と client 参加・退場時の 1 buffer(10.7 ms)のみ | drivers `docs/evidence/real-hal-soak-0.1.9-build10.json` |
| 実 helper `hold`(RA-23/24) | 4/4 | `tests/audioSetupHold.test.ts` |
| ABI harness(導入バイナリ) | 7/7 ok | — |
| 逐次 E2E(実音声、dev build) | ja→en / en→ja / zh→ja 3/3 ✅(VMIC peak 0.234 / 0.068 / 0.066) | scratch log |
| 初回マイク許可(TCC reset → 署名済み app) | owner が許可(プロンプト経由) | — |
| 会議アプリ 2 種 | **未**(GUI 操作の権限がこのセッションに無い。手順は §7) | — |
| 別 clean Mac | **未**(外部環境) | — |

## 7. owner 手順: 会議アプリでの確認(各 1 分)

前提: 自動通訳くん を起動、設定 → 言語で相手=English / 自分=日本語、会議を「● 開始」し「クラウド」を ON。
**会議アプリのマイクは「システムと同じ」(Zoom: Same as System / Teams・Discord: Default)のままにする。**
NinjaMic を手で選ばない(R11-1: 会議アプリの設定は触らない / R11-3: 「システムと同一」以外に固定すると通訳音声が届かず、
通訳外の区間は相手に無音が届く)。検証対象は S6-8 の「通訳区間だけ OS 既定入力が NinjaMic へ切り替わり、区間後に実マイクへ戻る」
自動切替そのものなので、手で選ぶとその経路を迂回してしまう(PM 訂正 2026-09-20。旧手順は誤り)。

1. **Zoom**: zoom.us → 設定 → オーディオ → マイクが「システムと同じ」であることを確認し「マイクのテスト」を開いたまま、
   自動通訳くんで Fn 2 回押し(逐次通訳)→ 日本語で一文話す → 話し終えた後に Zoom の入力レベルが英語音声で振れ、再生で英語が聞こえる。
   このとき システム設定 → サウンド → 入力 が一時的に「NinjaMic 16ch」になり、通訳音声の送出後に実マイクへ戻る。
   停止(■)→ 再開(●)→ もう一度同じ操作で再び聞こえる。
2. **Teams**: 設定 → デバイス → マイク「Default」のまま「テスト通話」。同じ手順で英語が返る。
3. **Discord**: 設定 → 音声・ビデオ → 入力デバイス「Default」のまま「マイクテスト」。同じ手順。
4. 各アプリで、通訳していない間はマイク入力レベルが生声で振れ、通訳の送出後にシステム設定 → サウンド → 入力が実マイクへ戻っている。
   戻らない/切り替わらない場合は、そのときの システム設定 の入力デバイス名と自動通訳くんの通知文を控える(S6-8 v9 の調停器の不具合として扱う)。

## 8. 未完(この記録の時点)

- 会議アプリ 2 種(§7、owner)。別 clean Mac での導入(外部環境)。
- 長時間(60 分)の実 app 試験と S64 本人同時発話の実地。
