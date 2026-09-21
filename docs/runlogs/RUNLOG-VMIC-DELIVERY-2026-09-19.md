---
id: engine/runlog-vmic-delivery-2026-09-19
type: review
status: active
tags: [audio, driver, e2e]
updated: 2026-09-19
---

# 実測記録 2026-09-19 — 仮想マイクの到達再測(引き継ぎ検証)

> **役割**: 引き継ぎ書(2026-09-18 作業分)の「完了・検証済み」を、翌朝の実機で**測り直した**結果。
> 引き継ぎの数値・断定のうち、実測で覆ったものを先頭に置く。
> 設計は [AUDIO-DEFAULT-ELIGIBILITY-LEASE-2026-09-19](../design/AUDIO-DEFAULT-ELIGIBILITY-LEASE-2026-09-19.md)、
> 作業は [WORKPLAN-VMIC-2026-09-19](../design/WORKPLAN-VMIC-2026-09-19.md)。
> 生データと再現スクリプトはリポジトリ外 `.local-diagnostics/vmic-20260918/FINDING-2-volume-and-cross-process-2026-09-19.md`。
> **更新条件**: 同じ計測を driver 0.1.6 以降で再実施したとき。

## 0. 引き継ぎと違った点(先に)

| 引き継ぎの記述 | 実測(2026-09-19 08:30〜10:00) |
|---|---|
| ①のドライバ修正は完了、実機効果「読み手 1 個 × 30 回 欠落 0」 | **別プロセスの全二重読み手(`audio-record` / IOProc)は 15/15 回が完全無音**。同一プロセス閉ループだけ通る。前日 17:09 直後とは条件が変わっている(coreaudiod が 21:54 に再起動) |
| ①の残件は「概算 1.4%」 | 現状は **100%**。§8-A は残件ではなく本体 |
| 既定出力は `NinjaMic16ch_UID` のまま | 既定出力は `BuiltInSpeakerDevice`(オーナーが戻した)。ただし**その間に NinjaMic の音量が -37.8 dB に下げられていた** |
| driver の `ffi.rs` は実機バイナリと不一致(推測) | **実測で確認**: 実機の NinjaMic は output `canBeDefault=1` / `canBeDefaultSystem=1` を返す(草案は未反映)。`mac/build` と `/Library` は同一 sha、`ffi.rs` の mtime はビルドより後 |
| 実機検証 `audio-route-real.ts` PASS | 未再実行(既定入力を触るため)。前日の PASS は上記「全二重読み手が通っていた時間帯」の結果 |

## 1. 音量の罠(確定、数値一致)

| 観測 | 値 |
|---|---|
| `kAudioDevicePropertyVolumeScalar`(input / output 共通) | **0.4094**(= -37.8 dB。driver は volume を 1 値しか持たず両 scope に同じ値を返す) |
| 同一プロセス閉ループの inputPeak | **0.006444** = 0.5 × 10^(-37.8/20) = 0.00644 |
| 音量を 1.0 へ戻した後の同 inputPeak | **0.5** |
| 製品コードで volume を書く箇所 | 0 件(`scripts/*.swift` / `src/main`) |

driver は **Read Input(会議アプリが受け取る側)に gain を掛ける**(`ring.read(..., volume)`)。既定出力が NinjaMic だった間に
音量キーまたは OS が「出力音量」を下げ、それが入力側の減衰になった。**既定出力の資格(③)の帰結として音量でも通訳音声が死ぬ。**
Zoom 等の「マイク音量の自動調整」も同じ入口(input scope の VolumeScalar)を持つので、③を閉じても残る経路。

音量は本記録の途中で 1.0 に戻した(証拠は上表に保存済み)。

## 2. 別プロセスへの到達(音量 1.0 に戻した後)

| 読み手 | 書き手 | 結果 |
|---|---|---|
| `audio-record`(全二重 IOProc)× 15 回 | `audio-play` | **15/15 が 0/20 bins** |
| `ts in`(全二重 IOProc)先行 | `ts out` | peak 0.0 |
| `ts in` 後から参加(1 s 後、buffer 4096) | `ts out` 4 s | `.#.....`(参加直後の 1 bin だけ届き、以後無音) |
| 同、buffer 512 / 2048、書き手 4096 | | すべて 0.0(cycle 位相を変えても変わらない) |
| **AUHAL 入力専用**(EnableIO output=0。Chromium/Meet と同じ開き方) | `audio-play` | **peak 0.50、`...###.###.####…`(100 ms の穴が 2 個)** |
| 同一プロセス `loop both` | 自分 | peak 0.5 |

**確定**: 読み手 context が自分の(無音の)WriteMix を出すと、その直後から書き手の音が**永続的に**消える。cycle ごとの衝突ではない。
入力専用の読み手には届く(ただし 100 ms 級の欠落が散発する)。

## 3. in-process 再生(driver バイナリを HAL と同じ順で呼ぶ)

`.local-diagnostics/vmic-20260918/probes-20260919/twoctx.c`(`mac/harness/client-lifecycle.c` と同じ inert host)。context A がトーンを書き続け、
cycle 100 で読み手 context B が参加し無音 WriteMix + ReadInput を出す。

| 方式 | A の読み出し | A の WriteMix 拒否 |
|---|---|---|
| 逐次(1 スレッドで A→B を交互) | 397/397 有音、欠落 0 | 0 |
| 並行(B を別スレッド、200µs 周期) | **373 有音 / 24 無音** | **23 回 `nmby`**(`NINJAMIC_WRITER_BUSY` = device 全体の `admit_mix` 排他に負けた) |

→ device 全体の排他(`admit_mix` の CAS `OPEN→OPEN+1`)は並行 WriteMix で**書き手の PCM を捨てる**(設計書 図6 が
「context 別領域へ移行後は削除」とした機構)。ただし実 HAL の「参加直後から 100% 無音」は in-process では再現していない。
**駆動している interleaving は未特定。確定には driver 内の計数が要る**(設計 §B)。

## 4. その他の観測

- `nmws`: phase=Owned / client 625 / gen 155 / pid 973(**Aqua Voice Helper**、他社の音声入力アプリ)/ committed 12,250,680(不変)。
  IO は running=false。writer 所有権が外部プロセスに固着する P8 と同じクラス(D7 で撤去予定。PCM 経路には影響しない設計)。
- coreaudiod のログは private で 0 行(`log show --info --debug`)。
- `kAudioDevicePropertyDeviceCanBeDefaultSystemDevice` は **input scope では HAL が全デバイスで非公開**(HasProperty=false)。
  driver 側で input scope に返しても届かない。

## 5. 判断への影響

1. ③(既定資格)の設計は変えない。ただし「音量」が同じ罠の第 2 経路として加わった → driver の volume/mute control を撤去する決定(設計 D14)。
2. ①は閉じていない。driver 0.1.6 には**計数**と、書き手同士の結合点を無くすリング(図8 の本命=context 別領域)を入れる(設計 D15)。
3. 製品の自己診断 S6-7(送信=`audio-play`、受信=`audio-feed`=入力専用)は**全二重読み手の無音を検出できない**。
   `scripts/e2e/audio-route-real.ts` の受信は `audio-record`(全二重)で、今日はこちらが正しく赤になる。両方を残す。

## 6. driver 0.1.6 導入後の再測(同日 13:45〜14:50)

| 項目 | 結果 |
|---|---|
| 資格(リース無し) | input 0 / output 0 / system 0。`hold` で input 1、SIGKILL 後 10 s 以内に 0(HAL-2: 動的資格を再評価する) |
| リース無しの `set-default-input NinjaMic` | `ok:true` だが既定入力は変わらない(HAL の門を確認) |
| volume/mute control | HasProperty=false(D14) |
| 全二重読み手が先行する閉ループ(`product-loop`) | 15/15、12/12、2/2 すべて 21/20 bins。読み手 24 s 常駐に 3 回再生も全部届く |
| `scripts/e2e/audio-route-real.ts`(保持者込み) | 10/10 PASS |
| 逐次通訳 E2E(V3、ja→en / en→ja / zh→ja) | 3/3 ✅。ja→en の出力を別プロセスの全二重録音 → Whisper(-l en): "We will review the budget next Friday." |
| **後から参加した読み手** | **peak 0.000(100% 再現)**。書き手 IO 中に参加した読み手は全二重でも入力専用でも無音で、書き手が再開しても無音のまま。読み手が先なら正常 |
| `nmdc` | 後参加の無音では reader 非公開カウンタが増えない → カウンタの無い早期 return(`validate_host_sample_time` / `frames > 2048`)が疑い |

判断: ①のうち「読み手先行」は閉じた。「読み手が後から参加」は**未解決の P0**(同時通訳中に会議アプリがマイクを開き直す経路に相当)。次の driver 版で ReadInput の全 return 経路に計数を足してから直す(推測で触らない)。

## 7. driver 0.1.7(計数 v2)導入後(同日 15:20〜15:45)

0.1.7 = `nmdc` v2(352 B: DoIOOperation 全 early return・Add/Start/Stop/Remove・`io_running`/`mix_epoch`/admission/領域所有者)+ 小数 sample time の floor + frame 上限 8,192。

| 実験 | 結果 |
|---|---|
| 書き手(ts2 out)IO 中に後から参加: `ts2 in` / `audio-record` / AUHAL 入力専用 | **3 種とも peak 0.5**。計数: `startIoOk` は増えない(HAL は device 単位で最初の client のときだけ StartIO を呼ぶ)。拒否系カウンタ全 0 |
| モニタ先行 → 書き手参加 → 録音・AUHAL 参加 | 全部届く |
| 既定入力を NinjaMic に切替(リース保持)+ 書き手 IO 中 → 録音参加 | 届く(client 登録 15 件が同時に増える = 既定入力追従の system client) |
| nominal sample rate を同値 / 44.1k に変更しながら参加 | 届く。同値 set は driver 内で no-op |
| **製品経路**: dev アプリで通訳 ON → 日本語 fixture 注入 → 確定 → 英語 TTS 再生中に全二重録音と AUHAL を参加 | **2 回とも両方 peak 0.835**(Whisper: 英訳文を確認) |
| 逐次 E2E(V3) | 3/3 ✅ ×2 |

**未解明のまま残る 1 件(E2E ハーネス実行中のみ)**: E2E 開始 40 秒後に起動した `audio-record` の `AudioDeviceStart` が **約 40 秒ブロック**し、E2E のモニタ(AUHAL 入力専用、最初の client)とアプリの書き手が止まった時点で IO が始まった(その後 180 秒の録音は E2E 終了後なので当然無音)。driver 側の計数は拒否 0・`retireTimeouts` 0・`startIoErr` 0 で、driver は何も拒否していない。helper だけ、製品の dev アプリだけ、既定入力切替込み、rate 変更込み、のどれでも再現しない。**E2E ハーネス固有の条件(E2E 側モニタ + 8299 デバッグ経路 + …)と考えられるが未確定。** 再発時は `probes-20260919/nmdc` を 1 秒ごとに読みつつ `audio-record` を起動して `AudioDeviceStart` の戻り時刻と `startIoOk`/`procs` を突き合わせる。

判断: 0.1.6 で見えた「後参加の読み手が無音」は、0.1.7 では helper・製品経路のどちらでも再現せず、拒否カウンタも 0。原因の特定には至っていないため「閉じた」とは言わず、計数を残して監視可能にした状態で引き渡す。

## 8. 配布物(同日 16:10)

- drivers `c126233`(0.1.7 / build 8)、engine `8ee4e1d`、root `81a469b` をコミット。同梱 `vendor/drivers/NinjaMic.pkg` を drivers `c126233` から再生成し、`packaging.test.ts` 24/24 緑(engine 全体の RED 0)。
- Personal 配布 build を `scripts/build-edition.sh` と同じ手順(実コーパス gate は設計上 RED の owner-prototype 扱いで省略)で作成し、Developer ID 署名(未公証)。旧 app は `/Applications/自動通訳くん.app.before-vmic-20260919` へ退避、新 app を `/Applications` へ導入。
- packaged app に対する逐次 E2E は debug API が packaged では起動しないため実行不能(dev build での 3/3 ✅ が同一コードの根拠)。packaged app の通常起動・driver 現行判定(installer prompt 無し)・同梱 `hold` の動作は下記で確認。

## 9. 独立監査 3 件と是正(2026-09-20)

監査の全文は本文に貼らず、記録の所在だけを置く: テスト監査(Claude subagent)= 会話記録 2026-09-19 18:51、
Astra 事故調査 = `.local-diagnostics/vmic-20260918/review/astra-incident.log`、Astra 実装レビュー = 同 `astra-review.log`。

| 監査 | 結論(逐語の要点) | 是正 |
|---|---|---|
| テスト監査 | RA-23/RA-24 は未強制(`audioSetupHold.test.ts` は存在しない。T43/T44/T48 は ghost 自身の再実装を検査)。保持者の renew 無検査。harness `lease` は output/system を読まない。harness はビルドせず旧成果物を叩く。FFI が `RegionOverflow` を noErr で握り潰す。`nmdc` 内容未検証。ghost と Swift の乖離 11 点 | ghost 保持者に stdin EOF 検知・2 s renew(`renewBroken` で壊せる)・`lost`/`restored`/`restore-skipped` を実装し、`crashMain` は `stdin.end()` を通す(T49b)。設計 §9 の RA-23/24 の根拠を訂正。**未解消**: Swift `hold` 実行テスト、harness `lease` の scope、harness のビルド、`RegionOverflow`、`nmdc` レイアウト、`DRIVER_TEST_LOCK` poison |
| Astra 事故調査(AP-103) | 原因は「開始失敗で OFF に戻る一方、押せる表示は変わらず、失敗理由も汎用通知に置き換わる」構造。どのゲートが止めたかは証拠から確定不能(owner 設定は ja/ja=`same_language_pair` が最有力) | S66-10(案 A): ゲート結果の常時公開・スイッチ無効化+理由文+「相手の言語を選ぶ」。**未解消**: 押下後の動的失敗を `recovery_required` 等で残す(提案 2)、文字列分類 `toPublicStatusNotice` の意味喪失(提案 3)、UI→IPC→preflight→Speak→表示を通す反例(提案 4) |
| Astra 実装レビュー(AP-104) | 「現状のまま一般配布する判断には反対」。P0 無し。P1: (1) 成立後の観測が期限切れ予算で発行され fault【再現】(2) OFF/取得失敗で保持者が残る【再現】(3) release 済み保持者の再利用【再現】(4) 復元失敗でも dispose が release【コード確認】(5) SIGKILL 後の set 後着の非直列化 (6) 4 領域超過で音声を黙って捨てる (7) Remove 排水と ring.write の重なり (8) 無上限 CAS。P2: (9) EOF 後 5 s が同期呼び出しを止めない (10)「拒否 0 なら driver 外」は不成立 (11) fake が失敗条件を消す | (1)〜(4)+周期観測の時計+`leaseHeld` を是正(S6-8 v9、T48/T48b/T49〜T53、各変異で RED 確認)。(5)〜(11) は**未解消**(driver 側は再導入を伴うため owner 合図待ち) |

engine: 全 vitest / typecheck 緑(§10)。

## 10. 未解消の解消(2026-09-20 午後)

| 項目 | 結果 |
|---|---|
| 実画面確認 | `scripts/e2e/simultaneous-guard.ts`(Electron 実物、Personal、ja/ja): 会議開始 → Boost → スイッチ無効+注釈+「相手の言語を選ぶ」→ フォーカス移動 → en で押せる。screenshots `test-results/simultaneous-guard/` |
| 押下後の失敗表示 | `startFailureGuard()`(retryable)を Speak 経路理由と coordinator `reportStartFailure` から公開。単体+配線テスト。模擬 provider では cloud session 自体が確立しないため実画面は情報のみ |
| Swift `hold` 実物テスト | `tests/audioSetupHold.test.ts` 4/4(導入済み 0.1.7: held/資格 1、renew 12.5 s、EOF not-ninja、busy) |
| SIGKILL 後の set 後着 | port: close 後 1.5 s の猶予(`uncertain`)、model: `killed_unsettled` は観測し直し、runtime: `pgrep` で旧 set helper を確認。ghost `killedSetsMayLand` + T54(猶予 0 で RED) |
| driver 側 | drivers 0.1.8 / build 9(§11) |

## 11. drivers 0.1.8 / build 9(2026-09-20 夕)

監査指摘の driver 側を是正(drivers `b3c8c3f`): 5 本目の書き手は `nmro` で拒否(黙って捨てない)/ `admit_mix`・`update_max` の CAS を 64 回で打ち切り(`admitCasExhausted`)/ `write_in_flight` で Remove が ring.write の完了を待ってから領域を返す(50 ms、超過は `writeInFlightTimeouts` と `nmto`)/ `nmdc` v3(376 B)を名前表で固定し harness と共有 / harness `lease` は output・system scope と別 nonce の busy を検査し、`run-client-lifecycle.sh` は現行ソースをビルドして叩く / `DRIVER_TEST_LOCK` の poison 連鎖を撤去。cargo 57/57、harness 全モード ok、install-policy 4/4。各欠陥は対応テストの 1 行変異で RED(サブエージェント記録)。

engine: 対象を 9/0.1.8 へ(8/0.1.7 は `update`)、`vendor/drivers/NinjaMic.pkg` を drivers `b3c8c3f` から再生成、packaging/identity/update 緑。root COMPATIBILITY を更新。

**導入**: 自動導入(`sudo`)はこのセッションの権限で拒否されたため、配布 app の起動時プロンプト(単一の管理者導入)か、手動
`sudo bash /Users/taku/自動通訳くん/drivers/mac/scripts/install.sh` で入れる。導入後の実機確認(資格 0/1、`audioSetupHold.test.ts`、逐次 E2E)は導入後に行う。
**導入後(同日 17:xx、owner が `sudo install.sh` 実行)**: 導入版 0.1.8/build 9。資格 in/out/system = 0/0/0(リース無し)。
`audioSetupHold.test.ts` 4/4(held→資格 1、renew 12.5 s、EOF not-ninja、busy)。harness を導入バイナリに対して全モード ok。
逐次 E2E(dev build、実音声): ja→en / en→ja / zh→ja 3/3 ✅(VMIC peak 0.222 / 0.068 / 0.036、idle 復帰)。
配布 app(pkg 0.1.8 同梱)は `/Applications` へ導入済み、起動時の更新プロンプト無し(導入済みが現行のため)。

