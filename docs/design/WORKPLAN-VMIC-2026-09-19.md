---
id: engine/workplan-vmic-2026-09-19
type: design
status: draft
tags: [audio, driver, release]
updated: 2026-09-19
---

# 作業書 — 仮想マイク経路の是正(driver 0.1.6 を 1 回で導入する段取り)

> **役割**: [設計 AUDIO-DEFAULT-ELIGIBILITY-LEASE](AUDIO-DEFAULT-ELIGIBILITY-LEASE-2026-09-19.md) を
> **1 コミット = 1 つの意味**へ落とし、各コミットで**どのテストが RED→GREEN になるか**を固定する。
> 実機導入(管理者パスワード)は **D 段の 1 回だけ**。それより前のコミットは実機を一切触らない。
> 前提の実測は [RUNLOG-VMIC-DELIVERY-2026-09-19](../runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md)。
> **更新条件**: コミットを積むたびに §7 の進捗表だけを更新する(本文の段取りは変えない。変えるなら設計へ戻る)。

## 0. 作法(破ると事故になる)

- `engine/AGENTS.md`(CORE-0〜8)と `drivers/AGENTS.md` 規則 4(install / uninstall / coreaudiod 再起動 / sudo を無断実行しない)。
- **コミットはオーナーが明示的に頼んだときだけ**。`git add -A` 禁止(root の `COMMERCIAL-BRIEF` 等は別セッションの作業中ファイル)。
- 文書を変えたら root で `node scripts/check-docs.mjs`。設計を変えたら `node scripts/design-check.mjs <design.md>`。
- **意味のないテストを書かない**。各テストは「どの変異で落ちるか」を 1 行で言えること(§2〜§4 の「変異」列)。
- driver に混ぜてはいけないもの(設計 §6): writer 所有権 `nmws/nmwd/nmwr` の撤去、channel/format/latency、device UID、client 寿命の再設計。

## 1. 現在地(2026-09-19 10:00)

| 事実 | 状態 |
|---|---|
| 実機 driver | 0.1.5 / build 6(`6beccfcc…`)。output 資格 1 のまま。`ffi.rs` の草案は未ビルド |
| 実機の既定 | 入力 `BuiltInMicrophoneDevice` / 出力 `BuiltInSpeakerDevice` / journal なし |
| NinjaMic 音量 | -37.8 dB になっていたのを **1.0 に戻した**(2026-09-19 09:10、runlog §1) |
| 別プロセスへの到達 | **全二重の読み手は 0%**、入力専用の読み手は ~90%(runlog §2) |
| engine 作業ツリー | 調停器(未コミット)。ghost 31/31、model 2/2、typecheck 緑。`packaging.test.ts` 2 件 RED(同梱 pkg が旧版。drivers が clean になるまで正しい停止) |
| drivers 作業ツリー | 0.1.5 のリング + ffi 草案(未コミット)。`cargo test` 57/57 |

## 2. B 段 — driver(ビルドとテストだけ。導入しない)

リポジトリ `drivers/`。各コミットで `cargo test` と `bash mac/harness/run-client-lifecycle.sh` を通す。

| # | コミット(1 つの意味) | RED→GREEN になるテスト | 変異(これで落ちなければテストは無意味) |
|---|---|---|---|
| B1 | **既定資格を selector×scope の契約にし、入力資格をリース `nmil` に結ぶ**。`has_device_property` / `property_data_size` / `get_device_data` / `property_settable` / `set_property_data` が同じ address 妥当性を通る。lease mutex は control mutex と入れ子にしない。通知は mutex 解放後 | `ffi::tests::default_eligibility_declares_input_only_under_lease`(リース無し 0/0/0、acquire 後 input だけ 1、release 後 0)/ `..._rejects_global_scope_and_elements`(HasProperty=false、Size/Get=UNKNOWN、IsSettable=false)/ `lease_acquire_busy_renew_release_expiry`(別 nonce busy、同 nonce 冪等、失効後 renew は `nmlx`、release 冪等)/ `lease_expiry_is_lazy_and_not_extended_by_client`(TTL 定数、client 指定値を無視)/ harness `client-lifecycle.c` 新 mode `lease`(CFData で Set → input scope の Get を readback) | 無条件 `1` / scope 無視 / expiry 無視 / 他 nonce の renew 許可 / 通知抑止 の 5 変異で各 1 件以上 RED |
| B2 | **volume / mute control を撤去**。`DEVICE_OBJECTS` 8→4(stream×2, pitch, clock)。`IO_STATE.volume` を消し Read Input の gain 引数を撤去。mute epoch 機構は据え置き(常に非 mute) | `ffi::tests::control_list_has_no_volume_or_mute`(input/output の CONTROL_LIST に vlme/mute が無い、object 5/6/8/9 は BAD_OBJECT)/ `read_input_is_unity_gain`(0.5 を書いて 0.5 が読める)。**削除**: 旧 volume/mute の単体テスト(dB 変換・clamp・NaN)は意味を失うので消す | control を 1 個でも残す変異で RED |
| B3 | **診断カウンタ `nmdc`**(read-only、128 B、custom property #5)。admit 失敗理由別 / ring write 失敗理由別 / region overflow / reader 非公開理由別(token・frame・seq・mute)/ callback 同時数の最大(device・context) | `ffi::tests::diagnostic_counters_count_every_rejection_path`(各拒否経路を 1 回ずつ踏み、該当カウンタだけが +1)/ harness `client-lifecycle.c` に `nmdc` の decode | 任意の 1 経路の増分を消すと RED |
| B4 | **リングを context 別領域へ**(`RingRegionsV4`: 4 領域 × 16,384 × 128 B)。**device admission を排他から計数へ**(`admit_mix` の CAS を「phase OPEN なら +1」に)。領域の解放は `RemoveDeviceClient` の retire 後 | `ring::tests::regions_sum_independent_writers`(A→B→A / A→B→B / 3 context)/ `..._overflow_counts_fifth_context` / `..._region_is_reused_only_after_remove` / `..._torn_frame_reads_silent` / `ffi::tests::concurrent_write_mix_from_two_contexts_never_rejects`(2 スレッド × 1,000 cycle、`nmby`=0、読み手の合算に書き手 0.5 が残る)/ harness 新 mode `concurrent`(`.local-diagnostics/vmic-20260918/probes-20260919/twoctx.c` を昇格: 逐次と並行の両方で「参加後も欠落 0、拒否 0」) | 排他 CAS を戻す / 領域を共有に戻す 変異で `concurrent` が RED |
| B5 | **0.1.6 / build 7 へ上げる**: `Cargo.toml`、`Info.plist`、`check-install-target.sh`(2〜6 からの更新を許す。7 からは拒否)、`test-install-policy.py`、`SOFTWARE-SPECIFICATION.md`(§4・§4.1・§6・§8.3・§8.5・§8.6 削除・§8.8 に nmil/nmdc・§9.4)、`DESIGN.md`、`VERIFICATION.md`(§2 に B1〜B4 のテスト、§7 に全二重読み手)、`CHANGELOG.md`。`run-rt-verification.sh` の閉じた引数 `RingFrameSlotV2-65536x128-8MiB` は 0.1.5 時点で既に古いので同時に直す | `python3 mac/harness/test-install-policy.py`(7/0.1.6 が target、6/0.1.5 が旧版側へ)/ `bash mac/scripts/build.sh` / `bash mac/harness/run-client-lifecycle.sh`(全 mode 0)| 版だけ上げて policy を上げ忘れると `test-install-policy` が RED |

B1 と B4 は別ファイル(property 経路 / `ring.rs`+RT 経路)で独立。**B3 を B4 より先に**置く(領域リングのテストがカウンタを検査に使う)。

## 3. C 段 — engine(fake で完成。実機を触らない)

リポジトリ `engine/`。各コミットで `npx vitest run tests/audioRouteGhost.test.ts tests/audioRouteModel.test.ts tests/helperProcesses.test.ts` と `npm run -s typecheck`。

| # | コミット | RED→GREEN になるテスト | 変異 |
|---|---|---|---|
| C1 | **`audio-setup hold <restoreUID>`**(Swift): acquire → readback → `held` / busy → `busy` / `nmil` 不在 → `unsupported`(exit 2)。2 s renew。stdin `release` → release → `released`。stdin EOF → 既定入力が NinjaMic なら restoreUID へ set → 観測 → release → `restored`/`restore-skipped`(5 s 上限)。renew 失敗 → `lost`(exit 3)。あわせて `status` に `canBeDefaultInput` を足す(読み取り専用) | `npx tsx scripts/e2e/audio-hold-outdated.ts`: **いまの実機(0.1.5)で `unsupported` を返して 2 秒以内に終わる**(RA-26 の driver 側。導入前に GREEN にできる唯一の実機テスト)。EOF / release / lost の分岐は driver 0.1.6 導入後の E3 で実機確認(それまで未検証と明記) | `unsupported` 判定を外すと outdated が `busy` になり RED |
| C2 | **model: `Effect.set-input(enter)` に `restoreUID`** を足す(`derive` 手順 13 の `target.uid`)。`audioRouteModel.test.ts` に RA-13b「enter の restoreUID = journal.restoreUID」 | `tests/audioRouteModel.test.ts`(BFS 全到達状態で RA-13b)| journal と別の UID を渡す変異で RED |
| C3 | **port: 保持者ハンドル**。`set-input(enter)`: 保持者が無ければ `spawn`(`stdio: pipe×3`、`detached` なし)→ `held` を待つ(残り期限内)→ 従来の短命 set。`busy`/`unsupported`/期限 → `failed-terminal`(`audio_route_lease_busy` / `audio_route_driver_outdated`)。`set-input(restore)`: 従来の set → 終端後に `release\n` + stdin close。`observe`: 保持者が `release` 前に close していたら `failed-terminal('audio_route_lease_lost')`。**ghost に足す**: `lease`(nonce/expires)、`holders[]`(fake spawn: stdin/stdout/close)、`set-default-input NinjaMic` は資格 0 なら **`ok:true` で no-op**、`eligibilityInput` | `tests/audioRouteGhost.test.ts` **T40〜T47**(先に書いて RED を確認してから port を実装する): T40 リース無しの set は no-op で ON は 3 回で `enter_exhausted`(現行 port で RED)/ T41 保持者 held 後の ON が成立 / T42 正常 OFF は Route の set 1 回だけで保持者は復元しない(**ghost の set 履歴に保持者由来が無い** = RA-23)/ T43 main クラッシュ(`crashMain` + 保持者へ EOF)→ 保持者が restoreUID へ戻し release する(RA-24)/ T44 restoreUID が消えていたら保持者は何もせず journal が残り次回起動が回収 / T45 保持者が active 中に死ぬ → 2 s 観測で `fault(lease_lost)`、OFF で復元、journal 保持(RA-25)/ T46 旧保持者のリースが残っていて busy → enter 3 回で fault、旧保持者 exit 後の再 ON は成立 / T47 `unsupported` → `audio_route_driver_outdated`、set は 1 回も出ない(RA-26)/ T37 既定出力不変は全シナリオで維持 | 保持者の EOF 復元を消す → T43 RED。`release` 後も復元する → T42 RED。`observe` の lost 検出を消す → T45 RED。`held` を待たずに set → T40/T41 RED |
| C4 | **DEPLOY-2: stdin 書込み端が継承されない**(設計 §7)。`helperProcesses.test.ts` に「`spawn(` は `audioRoute/port.ts` の保持者だけ、`stdio` は明示 pipe、`detached`/`inherit` を使わない」の走査。宣言表 `HELPER_PROCESS_DECLARATIONS` の `main/audioRoute/port.ts` 行を「短命 set + 長寿命 hold」に更新 | `tests/helperProcesses.test.ts` | `detached: true` を足すと RED |
| C5 | **表示と文書**: `routeFaultMessage` に `audio_route_lease_busy` / `audio_route_lease_lost` / `audio_route_driver_outdated` の文言。`SPECS.md` S6-8 を v8(リース・保持者・音量)、S6-15 v3(保持者の期限)、新 S6-16(既定資格の契約)。`ANTIPATTERNS.md` AP-101(OS 共有状態への資格を無条件に宣言し、音量まで巻き込んだ)/ AP-102(device 全体の排他 admission が実 HAL で書き手を捨てた。in-process 逐次テストは緑だった)。`docs/README.md` の索引 | `npm run check:docs` / 既存の Speak テスト(`speakRecovery.test.ts` 等は routeMock 経由で不変) | — |
| C6 | **driver 0.1.6 / build 7 を期待値に**: `ninjaMicRelease.json`、`ninjaMicIdentity.ts`(6/0.1.5 を `update` 側へ)、`tests/ninjaMicIdentity.test.ts`、`tests/ninjaMicUpdate.test.ts`(`future()` を 8/0.1.7 に)。**`packaging.test.ts` はここでは直さない**(D1 で pkg を再生成するまで正しく RED) | `tests/ninjaMicIdentity.test.ts` / `tests/ninjaMicUpdate.test.ts` | 6 を `none` のままにすると RED |
| C7 | **実機 e2e の拡張** `scripts/e2e/audio-route-real.ts`: 資格 readback(ON 前 0 → ON 中 1 → OFF 後 0)、全二重読み手(`audio-record`)への到達 15 回、保持者 SIGKILL → fault、main 相当 dispose + 保持者 EOF → 復元。`--expect-driver 0.1.6` で旧版なら開始前に停止 | 導入前は「driver 版不一致」で停止(RED ではなく skip 扱いにしない: **明示的に FAIL** させる) | — |

C1 を最初に置く理由: 導入前に実機で GREEN にできる唯一のテスト(旧 driver の検出)であり、C3 の fake が模す stdout 契約をここで固定する。

## 4. D 段 — 配布物と導入(実機 1 回)

| # | 手順 | 誰が | 期待結果 / 失敗時 |
|---|---|---|---|
| D1 | drivers を **コミット**(B1〜B5)。engine で `node scripts/materialize-ninjamic-pkg.mjs` → `vendor/drivers/NinjaMic.pkg` 再生成 | オーナーがコミットを指示 → 実行 | `tests/packaging.test.ts` 2 件が GREEN。engine 全体 3,0xx passed / 0 failed |
| D2 | engine をビルドし `/Applications` へ入れ替え(既存の `build:personal` 手順)。**起動時の `ensureDrivers` が build 6 を `update` と判定して pkg installer を出す** = これが 1 回の管理者パスワード。(代替: `sudo bash drivers/mac/scripts/install.sh`) | オーナー | `/Library/.../Info.plist` が 7 / 0.1.6、`mac/build` と sha 一致 |
| D3 | **導入直後 1 分の確定手順**(順序固定。1 つでも外れたら成功扱いにしない): ① `candefault`(`.local-diagnostics/vmic-20260918/probes-20260919/`)で input 0 / output 0 / system 0 ② `audio-setup hold BuiltInMicrophoneDevice` を手で起動 → input 1 を読む → kill -9 → 10 s 後に 0(HAL-2 の「再評価する」を確定)③ リース無しで `set-default-input NinjaMic16ch_UID` → `ok:true` かつ既定入力は変わらない(HAL の門を確定)④ `npx tsx scripts/e2e/audio-route-real.ts` PASS(資格・ON/OFF・全二重 15 回・保持者 kill・EOF 復元)⑤ `product-loop.sh 15` 15/15 が 20/20、`nmdc` の拒否カウンタ全 0 ⑥ アプリ終了 → Shokz を既定入出力に → 切断 → 既定入力・既定出力・system 既定の 3 つを**別々に**読み NinjaMic でない ⑦ `VolumeScalar` の HasProperty が false | 私(オーナー同席) | ①②③のどれかが外れたら **HAL-2 否定**: 0.1.7 は「入力資格 静的 1 + 保持者だけ」に落とす(設計 §0 の限界 4)。⑤が外れたら `nmdc` の値から次の driver 変更を決める(推測で触らない) |

D3 ⑥は macOS の挙動の有限回観測で、将来の OS 版の保証ではない(Astra answer-5 §5 と同じ立場)。

## 5. E 段 — 契約と後始末

| # | 内容 |
|---|---|
| E1 | root `docs/contracts/COMPATIBILITY.md` に「NinjaMic 既定資格」「NinjaMic 入力リース nmil」「NinjaMic 診断 nmdc」「NinjaMic volume control 撤去」の 4 行。`product-release.json` の driver 契約文字列に `nmil/24` `nmdc/128`。`compatibility.json` の crossComponentContracts に fixture(`drivers/mac/ninjamic/tools/generate-*.swift` の様式で golden を生成) |
| E2 | `engine/docs/design/AUDIO-DEFAULT-ELIGIBILITY-LEASE` の §8 を `drivers/docs/SOFTWARE-SPECIFICATION.md` へ移し、設計書は結論 1 行 + リンクにする(1 事実 1 オーナー)。`status: draft → active`。design-check の WARN(RA-20〜29 のテスト実在)が 0 になっていること |
| E3 | 次の driver 版(0.1.7)の候補として据え置いたもの: writer 所有権 `nmws/nmwd/nmwr` の撤去(D7。Aqua Voice Helper に固着している実例あり)/ `destroy-aggregate` の掃除コード撤去 |

## 6. オーナーの手を要するもの(催促しない)

1. B5 完了後の **drivers コミット**(D1 の前提。`materialize-ninjamic-pkg.mjs` は clean を要求する)。
2. **D2 の管理者パスワード 1 回**(非会議時間)。
3. 任意の切り分け: `sudo killall coreaudiod` の後に `product-loop.sh 15` を回すと、今日の 100% 無音が「coreaudiod 再起動で消える状態依存」かどうかが分かる(私は規則 4 で実行しない)。結果は runlog へ。

## 7. 進捗

| 段 | 状態 |
|---|---|
| A(実測・設計・作業書) | 済(2026-09-19)。design-check 0 errors / 13 warnings(draft の期待どおり) |
| B1〜B5 | 済(Codex gpt-5.6-sol、2026-09-19)。cargo 52/52、harness 8 mode、install policy 緑。`mac/build` sha `0fa2cf91…` |
| C1〜C7 | C1〜C6 済(C1〜C4 Codex、C5〜C6 PM)。C7(e2e 拡張)は未着手。追加: 保持者を main の寿命から外し(`unref`)、`dispose` で release(T48) |
| D1〜D3 | D2 済(`install.sh`、7/0.1.6 → 同日 8/0.1.7 を再導入)。D3 ①②③④⑤⑦ 済。**⑥(BT 切断)未実施**。D1 済(drivers `c126233` → pkg 再生成 → packaging 24/24)。配布 build 作成・`/Applications` 導入済(16:10) |
| E1〜E3 | E1 は COMPATIBILITY.md の 4 行のみ(compatibility.json / product-release.json の契約登録は未)。E2/E3 未着手 |
| **後参加の読み手** | 0.1.7(計数 v2 + floor + frame 8,192)導入後は helper・製品経路とも再現せず(runlog §7)。E2E ハーネス中の `AudioDeviceStart` 40 秒ブロックだけ未解明。計数で監視可能にして引き渡し |
