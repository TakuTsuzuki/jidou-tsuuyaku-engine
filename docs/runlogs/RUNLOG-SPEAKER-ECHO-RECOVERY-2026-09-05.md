---
id: engine/runlog-speaker-echo-recovery-2026-09-05
type: review
status: active
tags: [audio, stt, release]
updated: 2026-09-08
---

# RUNLOG — Macスピーカー回り込みの再発調査とAEC復旧

> **役割**: 2026-09-05に実Personalで再発した「相手発話が自分発話になる」事象について、
> 実行artifact・履歴・音声経路を照合した根因、S64実装、内容非表示の再生計測、配布・実機gateを保存する。
> 現行規則の正は[S64](../SPECS.md#s64-スピーカー利用時のマイク音響エコー抑制2026-09-05実地再発)と
> [CORE-2](../PRINCIPLES.md#core-2)。本書は調査・計測証拠だけを所有する。

## 結論

再発時のアプリには音響エコー抑制が入っていなかった。前日に実装・再生検証したWebRTC AEC3は
`codex/release-quality-audit`の`bcd0410`と`43f1a2d`だけに存在し、2026-09-05時点の主軸
`20b4c43`にも、起動中Personal artifactにも統合されていなかった。

旧経路はsystem tapをremote STTへ、実マイクを16kHz化・6倍gainしてme STTへ直接送った。
したがってMacスピーカーから空間を経由した相手音声が実マイクへ入ると、remoteとmeの両方が認識した。
Apple SpeechAnalyzerは原因ではないが、volatileをすぐ表示するため症状を早く見せる。再発セッションの
実効providerはID系譜上、Appleではなく両laneともlocal Whisperだった。

修正は後段の文字列閾値調整ではなく、system tapをfar-end参照にするAECをApple/Whisper共通の
me STT手前へ置く。本人無言の保存音声179.05秒を現行helperへ再生すると、3,581/3,581 frameを処理し、
旧経路で7件あった誤me発話窓は0、raw fallbackは0だった。同時発話38.35秒も767/767 frameを処理し、
本人発話3窓を維持した。AEC batch処理は音声実時間の約1.3%だった。

現行Personal単一appでも本人無言+実スピーカーを306.65秒流し、remote 6,136 frame / mic 6,133 frame /
processed 6,133 frame、raw fallback 0、不正・遅着0を確認した。raw mic平均RMS 226はAEC後27へ低下した。
remote final 29に対しme provider final候補7は全て後段防壁で除かれ、durable segment総数はremoteと同じ29、
永続採用meは0だった。最終packageはlane別`acceptedSegments`を本文なしで公開する。

## 凍結した調査対象

- 再発報告: 2026-09-05 00:33 JST開始のPersonal会議。
- 再発時source: `20b4c43e806bc4c685065128f1b80874e4d2acfb`、branch=`master`。
- 再発時artifact: `dist/personal/mac-arm64/自動通訳くん.app`、`app.asar` mtime
  2026-09-05 00:25:39 JST、SHA-256
  `5b4abb95e727a41e8c34cdea057ff6180856940e819cf79172246169d156fd1c`。
- 再発時process: PID 71325。調査後、旧artifactで誤記録を増やさないため停止した。
- 過去AEC source: `bcd041048f58222bda6e42c146cd72b831c20b92`、timeline追補
  `43f1a2d6b628a834988ccbb7610d5efd242a2c86`。
- `git merge-base --is-ancestor bcd0410 HEAD`はfalse。AECコミットを含むbranchは
  `codex/release-quality-audit`だけだった。

## 実行時観測

会議本文を出力せず、イベント種別・lane・ID系譜・時間・類似件数だけを集計した。

- 一意な確定segmentは22件(remote 12 / me 10)。全IDが`u#`で、local Whisper系譜だった。
- 時間が重なり、本文containment 0.55以上のremote/me組は9件。remove eventは0件。
- meは約25秒、remoteは短いVAD turnへ分かれ、一方向`containment(me, remote)`では逆向きだけ
  0.695〜0.85になる組を音響検査前に除外していた。
- 過去の本人無言179.05秒では室内反射後のraw PCM相関が最大0.336 / p95 0.253。
  S58-2閾値0.75へ届かず、digital同一signal向けの後段防壁だけでは物理回り込みを除去できない。

## S64の信号経路

```text
system tap raw16 ─┬→ remote STT / raw recording（従来どおり）
                  └→ AEC far-end reference

physical mic raw16 ─┬→ raw recording / acoustic evidence
                    └→ AEC near-end → 6x gain → Apple/Whisper me STT
```

- system tapとmic captureの所有者が、pipe到着時刻ではなくsample cadence由来のaudio time、
  stream generation、sequenceを50ms frameごとに付ける。
- far-endはnear-endへ1対1で消費する。参照の遅れは25msだけ待ち、250ms超のskewやcapture再起動は
  discontinuityとしてprocessor timelineをresetする。
- raw mic 1 frameにつきprocessedまたは200ms後raw fallbackをexact 1回返す。起動無応答、crash、
  stall、不正magic/世代でもcapture ownerは止めず、AEC helperだけをTERM→KILL→再起動する。
- liveは専用VoiceAgentだけが実マイクを所有し、通常MicSessionとの二重captureを止める。
- raw録音の同意判定はcapture callbackでAEC待機前に確定する。録音ON前に取得したraw frameを、
  最大200ms遅れるprocessed/fallback callbackから遡及録音しない。

## 内容非表示replay

入力は同意済みローカル診断WAV。旧WAVのmicは旧経路で6倍gain後に保存されていたため、SHAを記録した
うえで6分の1へ戻し、現行と同じraw mic→AEC→6倍gain→製品VADの順で判定した。processed PCMと本文は
保存・表示していない。

| 条件 | 音声長 | frame | processed | raw fallback | me発話窓 | AEC処理時間 | 実時間比 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 本人無言+Macスピーカー | 179.05s | 3,581 | 3,581 | 0 | 0 | 2,406.4ms | 0.0134 |
| Macスピーカー+本人同時発話 | 38.35s | 767 | 767 | 0 | 3 | 507.3ms | 0.0132 |

本人無言入力のremote SHAは`65897fc2…99e5`、captured mic SHAは`d312b8aa…a907`。
同時発話入力のremote SHAは`84df32d8…aa6c`、captured mic SHAは`a36e6671…075d`。
再実行入口は`scripts/experiments/audio-aec-wav-replay.ts`。

## 配布境界

- `webrtc-audio-processing=2.1.0`、Cargo source/lock、BSD-3、第三者通知、Abseil source/patchを固定。
- arm64 prebuilt SHA-256は
  `08570ad05c9b4c81e51dfccf694d9f128c4cdce21408648d6272e298973312db`。
- source SHA `e8bc42fbd452b26755fcd2a9aae28c2065d5539fc0d0c339bc117736f70a572f`を
  Mach-Oへ埋め、offline build receiptと全入力SHAをcheckerが照合する。
- 通常buildはnetwork、Cargo、Mesonを要求せず、11 Swift helperとAECの全12実行helperを署名前に
  materializeする。AEC本体、第三者通知、Abseil licenseをappへ同梱する。

## 検証記録

- focused AEC/時系列/録音/取込/配布/管理/起動境界: 14 files / 160 tests PASS。
- typecheck: PASS。
- native lineage/minOS checker: PASS。`audio-aec`はarm64、minOS 11.0、source/binary/receipt一致。
- replay 2条件: 上表のとおりPASS。
- 最終sourceのpackage回帰: 4 files / 39 tests PASS。deep/strict署名、audio-input entitlement、AEC本体・3 license、
  Personal bundle分離を確認した。
- full suite+ローカルsocket権限付き再実行: 223 files中222 PASS相当、2,064 tests PASS /
  1 FAIL / 2 skipped。sandboxでEPERM/timeoutになった`artifactFactory`/`serverPool`の27件は
  権限付きで27/27 PASS。唯一のFAILは作業開始前から削除状態の
  `test-results/language-v2/phase8-evidence.json`を要求する既存evidence gateで、AEC/起動差分ではない。

### Personal Keychain起動閉塞と最終再起動

最終packageの初回起動では、Personal main threadが保存済みAPI keyの同期`safeStorage.decryptString`へ入り、
797/797および765/765 sampleでKeychain待ちに固定した。これはAECとは別のS55再発だが、window、debug、
AEC/STT helperを全て後段で止めるため同じreleaseで修正した。

- 全main-thread設定readをcredential-deferred化し、最初のwindow表示後にPersonal credential workerを起動。
- workerはexact parent/path、bounded pipe、5秒deadline、Abort+SIGKILL、revision fenceを持つ。
- workerはstdout排水完了後だけ終了し、親はstdio close後に応答を採用する。16,384文字の境界応答も
  exit先行反証で欠落しない。
- 復号だけでなく明示API key保存も隔離worker化し、main-thread `safeStorage` read/writeを0にした。
  設定patchは全体を直列化し、worker完了後に最新snapshotへmergeする。quit開始時にactive/queued
  workerの入口を閉じる。legacy keyはno-replace publishし、workerは一般設定を書き戻さない。
- 最終package(`app.asar` SHA-256 `ea232457…8bb93`)を`JIDO_DEBUG=1`で起動し、main PID 64079、
  renderer/network/GPU成立、8299 `/state`応答、5秒deadline後のcredential worker残留0を確認。
  Keychain応答を待たずUI/debugが利用可能になった。

## 残る実機gate

現行sourceからPersonal packageを作り、旧processを完全停止した単一appで次を確認する。

1. ✅ 本人無言+Macスピーカー再生: remote final 29、durable me 0。
2. ⏳ Macスピーカー再生+本人発話: remoteと本人meを両方保持し、重複だけ0。
3. ✅ content-free AEC counter: `processed == micInput`、`rawFallback == 0`、`lateOrInvalid == 0`。
4. ✅ package内`vendor/bin/audio-aec`、3 license、deep/strict署名、起動processのhelper lineage一致。

同時発話の現物を確認するまで「全環境で絶対に誤採用しない」とは表明しない。AEC故障時は真正発話を
失わないためrawへ縮退する設計であり、その区間は通知とS58-2を補助防壁として使う。


## 2026-09-08 長時間利用での再発

稼働Personal PID 64079の内容非依存カウンターを観測した。開始側の累計processedActive=241、
rawFallback=0、accepted me=1に対し、再発後はprocessedActive=7,703、rawFallback=23、accepted me=78。
remote/mic累計差は約35 frameで一定。故障時刻の内部参照時刻は既存buildが記録しておらず、
実行中の失敗がどのclock遷移で始まったかは未確定である。

コード上は二つの欠陥を再現した。

- 30分相当のclock経過後、1秒分の連続PCMをtap側20 frame、mic側6+14 frameに分割配送すると、
  旧timelineはmicだけを700ms先へ再anchorする。修正はpipe到着遅延による再anchorを撤去し、
  capture再起動だけを世代境界にする。旧コードで回帰testが失敗、修正でPASS。
- AECは到着済みの過去の参照を即消費していた。実録音ではmicに入ったechoが同じindexのfar-endより
  約31〜34ms早く、native filterへ非因果な組を渡していた。参照を50ms先行目標として最大100ms待ち、
  新しい参照を選んだ後は古い参照へ逆行させない。

OWNERの継続ローカル保存許可後、実スピーカーと同じ内蔵micを30秒診断captureした。
診断は稼働中アプリと並行した別captureであり、既存プロセス内部のAEC出力を取得したものではない。
remote 591 frame / mic 590 frame、errors=0。生micは48kを製品関数で16kへ変換、gain=1。
remote PCM SHA-256=`c67f87ef630d90ecbfb5b6031b5e1aa079b7d4e245d37178ccf139adf2202eb4`、
mic PCM SHA-256=`c3688d7beb57abe2ba0af3cbdfeddb3a4721b8b3c8e56f957094c593daa86d8a`。

| 同一音声の条件 | 処理frame | 平均processed RMS | RMS≥80 frame | raw fallback |
|---|---:|---:|---:|---:|
| 旧参照タイミングによるfresh capture | 590 | 138 | 230 | 0 |
| native batchで参照を1 frame先行 | 590 | 4.5 | 0 | 0 |
| 修正した製品sessionへ実測到着時刻でreplay | 590 | 5 | 1 | 0 |

修正sessionのreferenceMatched=589、referenceMissing=1（capture末尾）、timelineResets=0、
helperStarts=1。PCMは590/590を返した。合成入力を使う実native回帰もPASS。
これは当該音声の音響抑制の検証であり、今回の本人同時発話・実STT・30分の実デバイスsoakの合格を意味しない。
参照一致/欠落、timeline reset、helper起動数を内容なしの診断counterへ追加した。

関連8 file / 59 test、typecheckはPASS。稼働中アプリの置換はまだ行っていない。
両editionのpackage更新には既存S63 OWNER-local corpus gateが残る。
