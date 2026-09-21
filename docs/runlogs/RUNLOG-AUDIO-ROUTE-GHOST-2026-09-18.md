---
id: engine/runlog-audio-route-ghost-2026-09-18
type: review
status: active
tags: [audio, route, test]
updated: 2026-09-18
---

# 実装前の事故シナリオ実測 — 既定入力経路(ghost OS 試験台)

> **役割**: 設計 [AUDIO-ROUTE-RECONCILER-2026-09-18](../design/AUDIO-ROUTE-RECONCILER-2026-09-18.md) §3 の
> 事故シナリオを**現行実装に当てた実測結果**と、RED を原因クラスへ畳んだ表。
> 目的は「テストを通すこと」ではなく「**どの入力列で、どの誤った確定が起きるか**」を先に確定すること。
> **更新条件**: 原因クラスが 1 つ閉じるたび。件数ではなく**クラス**で数える。

## 0. 結果

`tests/audioRouteGhost.test.ts` — **17 RED / 13 GREEN**(試験台の自己検査 3 件は全 GREEN)。
原因は **7 クラス**。RED 件数と修正件数は一致させない。

## 1. 試験台

fake の境界を `RouteOps` ではなく **execFile / ファイル / 時計**に置いた(`tests/helpers/ghostAudioOs.ts`)。
`interpreterOn` / `interpreterOff` / `planInterpreter*` は**本物が動く**。

これが今回いちばん効いた判断である。現行 `tests/audioRoute.test.ts` は `RouteOps.on/off` を
「正しい ON/OFF」に差し替えていたため、`interpreterOff()` の早期 return と journal の欠陥を
**試験台が肩代わりして直してしまい**、P1〜P3 が 16 件の緑をすり抜けていた。

ghost は `settleAt` 一つではなく次を分離して持つ。これが無いと P2 を作れない。

| 分離した時刻・事実 | これが無いと作れない状況 |
|---|---|
| `appliesAt`(OS が実際に変わる) | 「失敗応答なのに設定済み」 |
| `respondsAt`(helper が応答する) | 「設定済みなのに応答が遅い」 |
| `exitsAt`(helper が終端する) | 「呼出し側 timeout 後も helper 生存」 |
| `reportOk` | 上記との直交 |
| `stealAfterApply` | 切替成立直後の BT 奪取 |

検査するのは **ghost の状態履歴**と**呼出し側が受け取った結果の履歴**だけ。
helper 呼び出し回数・`deviceOps` などの内部カウンタは検査しない。

### 試験台自身の欠陥を 2 件直してから使った

1. **時計を進める前に microtask を流していなかった** — 製品がまだ発行していない helper 操作に
   未来の `issuedAt` が付き、「期限前に出した操作」を作れなかった。最初の実行で 25 件が
   timeout RED になり、製品ではなく試験台を疑って正解だった。
2. **空振りで通る 2 件** — T08 と T29 は、検査したい経路に入る前に別の理由で終わっていた
   (T08 は照合失敗の前に開始成功、T29 は drift 監視が armed される前に開始失敗)。
   両方とも作り直して、実際にその経路を通ることを実測で確認した。

## 2. 原因クラス(7 件)

| # | 誤った確定 | 実体 | RED |
|---|---|---|---|
| C1 | **観測せずキャッシュで合流した** | `AudioRouteManager.current` の初期値が `'real'` 固定。`apply()` は `target === current` で合流し、`current === 'unknown'` のときだけ再同期する | T02 T04 T08 T33/T34 |
| C2 | **journal 欠損を「責務なし」と決めつけた** | `planInterpreterOn` は既定が既に仮想マイクだと `prevInput = null` で journal を作らず、`interpreterOff` は `if (!state) return` で何もせず返る | T03 T10 T18 |
| C3 | **復元先の妥当性を見ていない** | `planInterpreterOff` は保存 UID の**存在**だけを見る(入力デバイスか、利用可能かを見ない)。現在が別の物理入力でも保存 UID で上書きする。仮想判定が `isConfiguredVirtualMicName` だけなので、他の仮想入力(Teams Audio)を実マイク復帰と誤認する | T13 T14 T15 |
| C4 | **timeout を終端と決めつけた** | `Promise.race` は下層 helper を止めない。未終端の ON が残ったまま `exit()` が成功を返す。補償対象は最初の `pendingOn` だけで、再適用と OFF は追跡しない | T20 T22 T24 T35 |
| C5 | **照合失敗をフェイルオープンにした** | `verified()` の catch が `true` を返す | T09 |
| C6 | **枯渇予算を再初期化した** | `startDriftWatch()` が毎回 `driftReapplies = 0` に戻すので、奪い合いが続く限り自動再適用が止まらない | T29 |
| C7 | **回復失敗を握り潰した** | journal の `unlinkSync` を空 catch。`recoverAudioRouteAtStartup` も `.catch(() => {})` | T19 |

C1〜C3 が実地報告②(同時通訳 OFF で普通のマイクに戻らない)の本体。
C4 は「OFF したのに後から無音になる」、C5 は「準備完了と出たのに届かない」、C6 は「ON 表示のまま奪われ続ける」。

## 3. 実測表

予測は設計相談時に Astra が出したもの。**一致 27 / 不一致 3**。

| ID | 事故 | 予測 | 実測 | 原因 |
|---|---|---|---|---|
| T01 | 正常 ON → OFF で生声が戻る | GREEN | GREEN | — |
| T02 | 起動時から既定が仮想マイクでも OFF で戻る | RED | **RED** | C1 |
| T03 | 起動時から仮想マイクのまま ON → OFF で固着しない | RED | **RED** | C2 |
| T04 | 残留 journal があるとき通常 OFF が復元する | RED | **RED** | C1 |
| T05 | 仮想マイク未導入なら開始しない | GREEN | GREEN | — |
| T07 | 設定応答が失敗でも実デバイスが変わっていたら OFF で戻る | GREEN | GREEN | — |
| T08 | 照合が二度外れた後に仮想マイクへ落ち着いても OFF で戻る | RED | **RED** | C1 |
| T09 | 照合できないのに「準備完了」を返さない | RED | **RED** | C5 |
| T10 | journal が外部から消えても no-op を成功と呼ばない | RED | **RED** | C2 |
| T11 | 復元先の BT が消えたら別の物理入力へ | GREEN | GREEN | — |
| T12 | 物理入力が無いなら成功を返さず責務を残す | GREEN | GREEN | — |
| T13 | 利用者が選んだ別マイクを勝手に戻さない | RED | **RED** | C3 |
| T14 | 他の仮想入力を実マイク復帰と誤認しない | RED | **RED** | C3 |
| T15 | 保存 UID が入力でなくなっていたらそこへ戻さない | RED | **RED** | C3 |
| T16 | journal を保存できないなら切り替えない | GREEN | GREEN | — |
| T17 | 復元に失敗しても回復情報を失わない | GREEN | GREEN | — |
| T18 | 壊れた journal を「保存なし」と同じに扱わない | 不明 | **RED** | C2 |
| T19 | journal を消せなかったことを隠さない | RED | **RED** | C7 |
| T20 | 未終端 ON が残る間は「生声へ戻った」と返さない | RED | **RED** | C4 |
| T22 | 遅延 OFF が新しい ON を壊さない | RED | **RED** | C4 |
| T24 | 終わらない helper で復元成功を返さない | RED | **RED** | C4 |
| T25 | 連打後に最後の要求どおり落ち着く | GREEN | GREEN | — |
| T28 | 一度だけ奪われても予算内で開始できる | GREEN | GREEN | — |
| T29 | 奪い合いが続く間、有限予算で再適用を止める | RED | **RED** | C6 |
| T33/34 | クラッシュ後の起動で物理入力へ戻す | GREEN | **RED** | C1 |
| T35 | 旧 helper 生存中は回復成功を早出ししない | RED | **RED** | C4 |
| T37 | どのシナリオでも既定出力を変えない | GREEN | GREEN | — |

不一致 3 件の内訳:

- **T08 / T29**: 初版のシナリオが空振りで GREEN だった(試験台の欠陥)。作り直して予測どおり RED。
- **T33/T34**: Astra は GREEN と予測。実測 RED。原因は startup recovery そのものではなく、
  **新しい `AudioRouteManager` の初期 `current` が `'real'` 固定**で、実デバイスが仮想マイクでも
  `exit()` が合流して 0 回操作になること(C1)。予測が外れたのは
  「回復経路は `interpreterOff` を直接呼ぶ」という前提で見ていたためで、
  実際の `recoverAudioRouteAtStartup` は非排他の `restoreDefaultInput` を通る。
  **回復経路と通常経路で `current` の扱いが違う**ことが実測で出た。

## 4. まだ書いていない検査

- T06 / T21 / T23 / T26 / T27 / T30 / T31 / T32 / T36(Speak・Meeting 配線を通すもの、および
  クラッシュ位置 6 箇所の派生)。C1〜C7 を閉じたあと、配線側の入口ごとに独立 ID で足す。
- 層1(BFS 探索器による全到達状態での不変条件評価)。新実装の純関数ができてから。
- 層3(実機)。HAL-1 は未計測のため**未確定のまま**。

## 5. 実装後(同日)

調停器 `src/main/audioRoute/{model,port,index,runtime}.ts` へ置換した結果:

| | 実測 |
|---|---|
| ghost OS シナリオ | **31 / 31 GREEN**(事故シナリオ 27 + 試験台の自己検査 4) |
| 不変条件(層1) | `audioRouteModel.test.ts` の BFS が到達状態を列挙して RA-10〜16 を全評価。**違反 0** |
| engine 全体 | 3,065 passed / 2 failed(残りは driver 版上げに伴う同梱 pkg 未再生成のみ。経路とは無関係) |
| typecheck / check-docs / design-check | すべて緑(design-check は 7 要件 0 error 0 warn) |
| 行数 | 新規 779 行(model 322 / port 210 / index 179 / runtime 68)、削除 446 行 + 呼び出し側の重複 |

**探索器が最初に見つけたのは述語側の誤りだった**: 「開始に失敗した ON」は設計上
`intent` を書き換えず失敗の事実から復元側へ導出するので、RA-11/12/14 も
導出後の意図(`wantsOn`)で書く必要があった。実装ではなく不変条件の書き方の誤り。

### 仕様として変えたこと(利用者から見える違い)

- **live 中の自動奪い返しを撤去**(旧 S6-8 v5 の 2 秒監視 × 上限 5 回)。
  予算が監視の張り直しごとに 0 へ戻り、奪い合いが続く限り無限に戦っていた(C6)。
  新: 開始区間は有限回(既定 3)まで再適用し、**成立後に奪われたら自動で戦わず
  `external_drift` として未成立を公開**する。active 中は 2 秒周期で観測だけ行う。
- 復元先の選択が「いま物理入力ならそれを尊重」を最優先にした(C3)。
  利用者がシステム設定でマイクを選び直したら、それを勝手に元へ戻さない。

## 6. 実機検証(2026-09-18 夕、driver 0.1.5/build 6 導入後)

### 検証開始時に実機が固着していた

```
defaultInput = NinjaMic16ch_UID   ← 仮想マイクに固着
audio-state.json = なし           ← 旧実装では永久に戻らない(P1 そのもの)
```

**この検証がそのまま固着を解消した**(新 Route の起動回復が物理入力へ戻した)。

### `scripts/e2e/audio-route-real.ts`(本物の CoreAudio・本物の journal)

導入前後とも **PASS**。起動回復 / ON(責務の write-ahead と仮想マイク観測)/ 既定出力不変 /
既定入力の読み手への到達 100% / OFF(物理入力観測と責務解消)/ クラッシュ後の回収。

### 仮想マイクの到達率(製品ヘルパー同士の閉ループ)

| 条件 | 朝(0.1.3) | 導入後(0.1.5) |
|---|---|---|
| 読み手 1 個 × 10 回 | 平均 9.1/20 bins、**10 回中 2 回が完全無音** | 10 回中 **10 回**が 21/20 |
| 読み手 3 個 | **100% 無音** | 3 つとも peak 0.500・連続 |
| 2 writer の混合 | 片方が消える(0.25 だけ / 0.75 のときもある) | **0.704 = 両方生存**(0.25+0.5 の和) |
| 反復(製品構成 30 回 × 2 + 個別 90 回) | — | **欠落 0**(ただし下記の残件 1 件) |

### 残っている 1 件(未解明)

導入直後の 15 回連続試験で **2 回だけ完全無音**(`0/20`)が出た。どちらも直前の区間の IO が
残っている(`running=true`)状態だった。その後の反復 150 回超では再現していない(概算 1.4%)。

外から取れる観測(`AudioDeviceStart` の OSStatus、`nmws`、`IsRunningSomewhere`、
長い読み手との重なり、間隔を空ける/空けない)では**再現条件を特定できなかった**。
疑いは `mix_epoch` が `io_running: 0→1` のときだけ設定され、`admit_mix(0)` が書き込みを
捨てる経路(device 寿命の遷移窓)。**確定にはドライバ内の診断カウンタが要る**
(設計 §B の最小集合: `admit_mix` の失敗理由別件数、`start_io` の `nmrt` 件数、
reader snapshot の失敗理由別件数、`contribution_overflow`)。仮定でコードを触らない。

## 7. 既存テストの処分(実施済み)

- `tests/audioRoute.test.ts`(16 件)= **削除**。事故の主題は ghost 側へ移した。
  呼び出し回数・`deviceOps` カウンタを固定していた分は復活させない。
- `tests/audioSetupRecovery.test.ts` = **削除**。主題(復元失敗で journal を保持し再試行できる)は
  ghost の T12/T17/T19/T33 が持つ。
- `tests/audioPlan.test.ts` = **置換**。`findVirtualMic` の選択規則は残し、復元先選択は
  `selectPhysical` の表駆動へ移した。欠けていた「保存なし + 現在が仮想マイク」(C2)の行を追加。
- `tests/helperProcesses.test.ts` = 実行権(`acquireDeviceOps`)の describe を削除し、
  迂回検出を新しい所有者へ向けた(`set-default-input` は `audioRoute/port.ts` のみ、
  `createRoute(` は `audioRoute/` のみ)。
- `tests/micResolveLive.test.ts` の「同一デバイス表で逐次・live・復元が同じ非物理除外判断をする」は
  主題が生きているので `selectPhysical` へ差し替えて維持。
- speak 側 6 ファイルは `interpreterOn/Off` の mock を `tests/helpers/routeMock.ts` の
  `routeOn/routeOff` へ改名。**主題は「Speak が経路の結果をどう扱うか」で不変**。
