---
id: engine/core-audit-2026-09-24-requirements
type: review
status: active
tags: [audio, stt, translate, consecutive, simul, minutes]
updated: 2026-09-24
---
# 付録: コア機能の要件とテスト設計の対応表(2026-09-24 監査)

役割: [コア機能の全体監査](CORE-AUDIT-2026-09-24.md) の「要件の列挙」と「テストの設計」の作業記録。
これは **監査開始時点(HEAD `e9ef7b7`)のスナップショット**で、行番号・判定はその時点の値である。
ここで「現状では失敗する」「欠陥」とした項目の処置(修正 commit・先送り・裁定待ち)は本体の ② と ④ を正とする。
更新条件: 更新しない(履歴)。次の監査は新しい付録を作る。

## 1. 要件の一覧(検証用の言い換え)


### L 会議(聞く)
L1 Start は言語・翻訳能力・課金・仮想マイクで拒否しない。critical gate は権限・AudioJournal 実書込・system tap ready だけ (R10, S11-5)
L2 相手ch: タップの全フレームが journal に入り、STT へ順序どおり1回ずつ。フェーズ・STT死亡中も取込は止まらない (R21, CORE-2, S1-12, S4-2v3)
L3 自分ch: raw マイクは AEC 前で録音(同意時のみ)。AEC は1入力1出力 exact-once。idle かつ Listen 中だけ me STT へ (CORE-2, S64-2/3, S7-1)
L4 STT 失敗: 録音・journal 継続、1/2/4/8/16s の有界再試行→枯渇後60s cadence。復帰時は未確定区間を再投入し欠落を作らない (R10, S1-12)
L5 journal 溢れは欠落量を1回通知 (S1-12)
L6 STT 要求は具体 locale のみ(auto/選択外は拒否)。Apple volatile は表示のみ、accurate final だけが翻訳・保存・議事録へ (CORE-4, R25-5, S62-3)
L7 final: 別IDを連結しない、同一ID訂正は置換(旧訳失効)、撤回は全投影から削除、確定行へ遅延partialを適用しない (R17, S1-13)
L8 表示順: 確定は確定順、未確定は末尾 (S1-13 v2)
L9 翻訳: 訳文のみ。失敗は可視化+同じ lane・言語で一操作再試行 (R3, S66-2)
L10 言語ライブ切替: 旧 epoch 結果を新 selection へ適用しない。capture/journal/meeting ID 継続。切替時の発話を失わない(旧 selection で完走 or 再投入)。既存確定へ新ターゲット訳を新しい順にバックフィル、既存訳は消さない (R26-6, S11-1/2/7)
L11 other=null でも Start 可。相手chは自分言語で認識、翻訳/通訳だけ closed reason で拒否 (R26-5, S1-1)
L12 自分chへの相手音声(bleed)を me として採用しない。真正の自分発話は残す (R17, R27-5, S58)
L13 停止: finalization は有界時間で終端、派生物は停止ごとに1回。保存失敗は未完了として残す。古い生成が新しい結果を上書きしない (R9, S60-7, S72-3)
L14 ノート: 停止→開始は同じノート再開、「新しいノート」で閉じる(境界の発話は旧ノート)、再起動後は新規 (S72)
L15 会議の繰り返しでタイマー・listener・子プロセスが増えない (R10)
L16 処理モード(Local/Boost)切替で認識を止めない(STTは両モードApple)。cloud 効果(議事録)だけ Boost 公開まで保留 (S20-1, root §10)
L17 並走言語: 設定と違う言語の発話も、その言語で書き起こす。どちらの言語でも出さない(消失)を作らない (S62-5)

### C 逐次通訳
C1 PTT 開始で既定入力を仮想マイクへ(区間のみ)。生声は相手へ届かない (R6, CORE-3) [route 失敗時の扱いは owner 裁定事項]
C2 録音中は相手へ音を流さない。確定後に訳音声を順に送出。生声・訳の重なりなし (R7, S8-9)
C3 翻訳の失敗/空/拒否/利用不能は自動送話しない。原文保持+理由+再試行。再試行は文字だけ (R7, S30-8, S66-2)
C4 通訳中は自分のマイクだけ。相手の声を訳さない・返さない (R8, S4-5)
C5 送出完了で idle、既定入力を復元 (CORE-3, S6-8)
C6 どのフェーズでの失敗・取消・会議停止・言語切替・アプリ終了でも idle へ戻り、既定入力を復元。古い開始は新しい開始の経路を触らない (R10, CORE-3, S6-8, S8-13)
C7 送達確認: 記録は実際に流れた内容。中断・未送出は注記 (S4-6)
C8 再生位置ハイライト (R22-3, S15)
C9 長い訳(>30s)も再生を途中で切らない(既知尺+余裕) (S31-5改, D-10)
C10 再生準備中の終了要求で受け取り済み音声を捨てない (S33-4b)

### S 同時通訳
S1 Boost 選択中だけ。ON で既定入力を仮想マイクへ、翻訳音声だけを送る。経路を確認できなければ開始しない (R19, R25-4)
S2 送出済みの訳を書き換えない。始めた発話は訳し切る (R22-1, S16)
S3 停止・障害で route/セッション/relay を残さない。OFF 後に自動再開しない (R25-4)
S4 成立後に続けられなくなったら(経路喪失・マイク取り込み枯渇・再接続枯渇)意図 OFF → live 停止 → 復元 → 理由表示 (AP-114, S-A3)
S5 一時的な WS 切断は2秒間隔で再接続し、再接続中である旨を1回通知 (S8-10, S52-3)

### R 仮想マイク経路
R1 既定入力を変えるのは通訳区間だけ。既定出力・音量に触れない (CORE-3, R15)
R2 復元はクラッシュ・helper 死・アプリ死でも回収される(write-ahead journal、hold EOF、起動時回収) (S6-8, S6-11, S6-16)
R3 経路ヘルス: 区間開始時に「誰かが仮想マイクを読んでいるか」、live は継続。通知は状態変化時だけ (R11-2, S6-14)
R4 Local 化(Boost OFF)は既定入力の復元を確認できなければ Local を公開しない。重複した復元要求は合流 (R25-4)

### G 言語
G1 選択は8言語(8言語以外・auto を認識器へ渡さない)。言語名で分岐を書かない (R26-1, CORE-5)

### M 議事録
M1 ライブ議事録は確定原文だけを入力。失敗は議題と分離し再試行可 (R9)
M2 停止後の詳細議事録は必ず終端(未完了のまま残らない) (AP-105)

## 2. 要件ごとのテスト設計と既存テストの対応


- 対象: `/Users/taku/自動通訳くん/engine`、branch `audit/core-2026-09-24`、HEAD `e9ef7b7`。調査中に別セッションが 1dde84e・b44f9cb・aa8db02・e9ef7b7 を積んだので、行番号は e9ef7b7 の値で揃えた。
- 入力: `requirements-v2.md`(L1–L17 / C1–C10 / S1–S5 / R1–R4 / G1 / M1–M2)。
- ベースライン: `npx vitest run` は 360 files すべて通過し、3554 passed / 9 skipped。`npm run typecheck` も通過。
  - この端末では darwin と Swift の実 helper 系も実行された。`audioSetupHold`(RA-22〜24)、`audioFeedNative`、`nativeAudioPlayRaw`、`audioMonitor`、`acousticEcho` の実 `audio-aec` がそれにあたる。
  - skip は env で有効化するものだけだった(`appleMt` の実準備、実 Apple transcript、Commercial 専用)。
- 判定の基準
  - テスト名ではなく、本文の assertion が「保証が壊れたら落ちるか」で数えた。
  - ソース文字列の grep は「静的ガード」と明記した。
  - 各テストについて、fake(`routeMock`・`listenSttMock`・`realtimeMock` など)で完結するか、実境界(ghost OS の execFile 層、実 Swift helper、Electron)まで届くかを併記した。
- 作業の分担: 5つのサブエージェントが要件群ごとにテスト本文を読み、主要な主張は私がコードとテストで確かめ直した。
  - サブエージェントが scratchpad の使い捨てテストで再現したものは「プローブで確認」と書いた。
  - コードを読んだだけで再現していないものは「疑い」と書いた。
- repo のファイルは何も変更していない。

### 先に読むべき発見(テストの欠落にとどまらない、製品側の問題)

| # | 要件 | 内容 | 確度 |
|---|---|---|---|
| 1 | L5 | journal 溢れの通知「約N秒分の音声を取りこぼしました」が、`sendStatus` の許可リスト(`publicStatusNotice.ts`)で `system-check-failed` に置き換わる。欠落した事実も秒数も利用者に届かない。`listenGate.test.ts:252` の否定の assertion は空振りしている | `npx tsx` で確認 |
| 2 | C2・C9・C10 | Realtime レーン(Commercial の relay・BYOK の逐次通訳)で、**30秒を超える訳音声が切り詰められる**。`PENDING_MAX_BYTES`=30秒(`speak/playback.ts:31`)と、確定後にまとめて投入する処理(`speak/consecutive.ts:385-388`)が組み合わさるため。切り詰めても発言ログは全文・`playback-completed` になる | プローブで確認、コード経路は私も確認 |
| 3 | C3 | Realtime レーンで翻訳の `error` が来ると、原文ごと捨てられる(記録0件、再試行できない)。空の応答は、原文を訳の欄に入れて失敗理由なしで記録する | プローブで確認 |
| 4 | C7 | 仮想マイクが無い・WAV を解析できない・stream が no-route で終わった場合、どれも `drained` 扱いで決着し、本文に「未送出」の注記が付かない | プローブで確認 |
| 5 | L13 | 会議中に「新しいノート」を押すと、旧ノートの派生物を `{kind:'complete'}` の固定値で保存する(`listen.ts:984`)。境界での終端確定の timeout も、journal の未保存行も捨てられる | コードで確認 |
| 6 | M2 | cloud LLM の経路では、停止後の議事録に全体の期限が無い(`MinutesGenerator.ts:52` は local のときだけ期限を付ける) | コードで確認 |
| 7 | L1・L2 | Boost を選んだ状態で Start すると、`startListen` の中で `meetingStartedForBoost()`=`settled(30_000)` を待ってから `startTap` を呼ぶ(`AudioRuntime.ts:753-764`)。入場確認が長引くと、最大30秒のあいだ相手chを取り込めない | コードで確認、影響の大きさは未測定 |
| 8 | C1 | PTT で経路 ON が失敗(`lease_busy` など)しても録音と STT は続く。画面の文言は「通訳を開始できません」で、実際の挙動と逆になっている(扱いはオーナーの裁定事項) | プローブで確認 |
| 9 | S3 | **OFF の後に自動で再開しうる**。言語切替の `resumeLive`(`AudioRuntime.ts:392`)は意図を確かめず、`clearResumeAuthorization` は空の関数(`:1019`)なので、drain 中の OFF や AP-114 の停止の後に `resume(token)` が live を立て直す | 疑い(コードを読んだだけで、再現していない) |
| 10 | S3 | 障害で停止したとき、relay の同時通訳 lane が格下げされない。`relay.setMode('listen')` は mode を変えずに false を返す(`commercial/relay/coordinator.ts:339-343`) | 疑い |
| 11 | 横断 | 必須の実機 E2E `npm run test:e2e`(`scripts/e2e/run.ts:106`)が、撤去済みの Whisper モデルを preflight で要求する。`setup:models` はこのモデルを取得しないので、新しい端末では V1/V2/V5/V8/V11 が前提の段階で止まる | コードで確認 |

#### L 会議(聞く)

共通の構造上の穴として、`bootCaptureAndSpeak`(`src/main/runtime/AudioRuntime.ts:227〜`)を起動するテストが1本もない。したがって次の3つの配線は、実機 E2E(V9/V11/V14)以外では検証されていない。

- タップ → `listen.pushAudio`
- マイク `onFrame` → 生録音 → AEC → `pushMyAudio`
- `onListeningChange` の中の停止順序

ListenPipeline から下は、`listenSttMock` を使ったテストで厚く守られている。ただしこの mock は locale を検査しないので、本物の認識器が拒否する入力でもテストは通る。

#### L1 Start は言語・翻訳能力・課金・仮想マイクで拒否しない。critical gate は権限・AudioJournal 実書込・tap ready だけ

- **理想のテスト**
  - `startRecordingCore` を単体で動かし、gate の順序と各 gate の結果を確かめる。
  - 本物の `ListenPipeline` で `probeAudioJournalWrite` を失敗させ、`listening:false`・STT 0本・再試行できることを確かめる。
  - 言語設定の読込失敗、翻訳 guard、課金 lane、NinjaMic 未導入のそれぞれで、Start が通ることを確かめる。
  - 実機は V14。
- **既存のテスト**(すべて fake)
  - `startWithoutTranslation.test.ts`
    - :82「production handlerと同じownerでpermission→meeting/journal+STT→tapの順を守る」、:102・:124・:139・:159 は、順序と各 gate(権限拒否、tap の失敗4種での rollback)を確かめる。
    - :174「STT初回起動失敗でもlistening=trueでAudioJournalへ音声を保持する」は、STT が gate でないことを `ingestFrames=1` と `sttReady=false` で確かめる。
    - :340〜:434 は CaptureTapLifecycle の権限拒否・10秒 timeout・reject・stale を確かめる。
    - :304「翻訳guard failureやbilling lane停止は…停止しない」は、guard の計算結果と pipeline がつながっていない。後半は `onCloudLaneStopped` の**ソース文字列検査**である。
    - :448「LISTEN_STARTは引数なし…」は翻訳・言語・課金 gate が無いことの**静的ガード**で、仮想マイクの語は検査していない。
  - `audioJournalDiskSpace.test.ts:8` は、空き容量警告を gate にしないことを純関数で確かめる。
  - `whisperModelDownload.test.ts:319` は3 gate の順序を補助的に確かめる(experimental のモデル管理と組み合わせた形)。
- **判定: 一部カバー**
  - カバー済み: 順序、権限、tap ready、STT を gate にしないこと。
  - 未カバー:
    - pipeline で書込プローブが失敗したら Start を拒否すること
    - 仮想マイク(NinjaMic)を gate にしないこと
    - 言語設定が読めないときの退避(`preferencesToListenOptions`、`AudioRuntime.ts:356`、非 export)で `auto` を作らないこと
  - 補足: 既存ノートを再開する分岐(`listen.ts:1140-1152` 付近)では書込プローブを再実行しない。これは観察であり、要確認。
- **新しく見つかった点(P1 候補・要確認)**
  - `AudioRuntime.ts:753-764` の `startListen` は、`listen.start` の後に `await meetingStartedForBoost()` を待つ。これは `BoostRuntime.ts:514` の `machine().settled(30_000)` で、`reconciler.ts:84` により timeout しても resolve するだけである。
  - `startTap` はこの後に呼ばれる。つまり Boost を選んで開始すると、入場確認・provider 切替・session 確立が収まるまで(最大30秒)system tap が起動せず、その間の相手ch音声は journal に入らない。Start の拒否ではないが CORE-2 と L2 に反する。これを検出するテストは無い。
- **追加テスト案**
  1. `tests/startCriticalGate.test.ts`(新規)
     - モック: `listenSttMock`・`llmMock`・`settingsMock` に加え、`vi.mock('../src/main/sessionLog', async o => ({ ...(await o()), probeAudioJournalWrite: probe }))`。
     - `probe.mockImplementationOnce(() => { throw new Error('EROFS') })` の状態で `start` し、次を確かめる:
       - `expect(s.listening).toBe(false)`
       - `expect(listenSessions).toHaveLength(0)`
       - `expect(s.notice?.messageId).toBe('meeting-log-create-failed')`
     - 2回目の `start` で `listening===true` になること(再試行できる)。
  2. `preferencesToListenOptions` を export して純関数テストにする。hydration が `loading` / `read_error`、自分言語が選択外、other が null の各場合で、結果が `{en,en}` または `{self,self}` になり、`'auto'` を返さないこと。
  3. Boost の待ちについて。`startRecordingCore` に「tap 起動後」フックを設け、Boost の kick をそこへ移す(設計変更)。そのうえで、決して settle しない Boost fake を与えても `startTap` が呼ばれ、Start が resolve することを確かめる。設計変更までの暫定策は、`readCompositionRoot()` の `startListen:` から `startTap:` までに `await meetingStartedForBoost` が無いことを確かめる静的ガード。
- **優先度: P1**(相手ch音声の取りこぼしに直結する)

#### L2 相手ch: タップの全フレームが journal に入り、STT へ順序どおり1回ずつ。フェーズ中・STT 死亡中も取込は止まらない

- **理想のテスト**: ListenPipeline と fake STT に、中身の違う PCM フレームを流す。平常時・死亡中・交換中のどの経路でも、`sendAudio` の列が入力列と byte 単位で一致し、重複も欠落もないことを確かめる。実タップからの流入は V14/V11 で確かめる。
- **既存のテスト**
  - `audioJournal.test.ts:7`・:19 は純関数のテスト。
  - `listenGate.test.ts:60`・:71 は、speaking・recording・translating・live・idle の各フェーズ中も相手chを取り込むことを件数で確かめる。
  - `listenGate.test.ts:237` は死亡中に journal へ溜まることを確かめるが、`>=5` の判定なので重複や順序違いは検出できない。
  - `listenGate.test.ts:255` は、最後の final 以降の100フレームを byte 単位で再送することを確かめる。死亡経路の順序と1回性の証拠になる。
  - `listenSttSwap.test.ts:115`「交換中に届いた音声は失わず、再投入分の後に新セッションへ届く」は、5フレームが byte 一致・順序どおり・過不足なしであることを確かめる。交換経路の順序と1回性の最良の証拠である。
  - `listenSttSwap.test.ts:224` と `listenThread.test.ts:535` は、Boost の保留中も STT への投入を止めないことを確かめる。
  - `systemTap.test.ts:9-53` は reframe の境界を確かめる。helper は node のフィクスチャである。
- **判定: 一部カバー**
  - 未カバー: 平常経路での byte 列の完全一致、「死亡中に届いた分+未確定の末尾」を合わせた順序、タップからの配線(AudioRuntime)、上の L1 で挙げた Boost 開始時に tap を待たせる問題。
  - 実機では次で確かめる:
    - `npm run test:e2e` の V11(`journalDropped==0`。PCM は debug server から注入するのでタップは経由しない)
    - `npm run test:e2e:start-real`(V14。実タップで ingest>0・consumed>0・dropped==0)
    - `scripts/e2e/recorded-meeting-performance.ts`(ingest==consumed。OWNER の録音が要る)
- **追加テスト案**(`listenGate.test.ts` の S1-12 describe)
  - `pcm(i)`(1600B、中身は i ごとに違う)を 0..9 まで `pushAudio` する。
  - `emit({isFinal:true,endMs:200})` を送る。
  - `listenSessions[0].fail()` → `setSpeakPhase('speaking')` → `pcm(10..14)` を push → `advanceTimersByTimeAsync(1_000)` と進める。
  - 期待値:
    - 復帰した remote session の `sendAudio` の各呼び出しの先頭 byte が、ちょうど `[5..15)` の11個であること
    - `listenFlow().remote` が `{ingestFrames:15, journalDropped:0}` であること
- **優先度: P1**

#### L3 自分ch: raw マイクは AEC 前で録音(同意時のみ)。AEC は1入力1出力 exact-once。idle かつ Listen 中だけ me STT へ

- **理想のテスト**
  - AEC は fake child でテストし、各 mic フレームがちょうど1回だけ `onFrame` に出ることを確かめる(期限切れの raw 返却・crash・停止を含む)。
  - 録音は ListenPipeline で、実 WAV に AEC 前の PCM が入ること、同意前には書かないことを確かめる。
  - 合成の順序は AudioRuntime のレベルで確かめる。
- **既存のテスト**
  - AEC の exact-once は `acousticEcho.test.ts`(fake child)が確かめる:
    - :50・:78、:115(200ms 期限で raw を1回返す)、:149(crash)、:267(停止時に pending を1回返す)、:326・:356、:410(Listen 中でなければ素通し)、:553・:597・:637(不正な seq・世代や重複 seq)
    - :675・:749 は実バイナリ `vendor/bin/audio-aec` を使う(オフライン DSP、機器は不要)
  - 録音と同意は `recordingOptIn.test.ts` が、ListenPipeline と一時ディレクトリへの実 WAV 書込で確かめる:
    - :185「S64: mic録音はAEC前raw、me STTはAEC後processedを受け取る」
    - :206「同意前captureの遅着AEC callbackを同意後WAVへ書かない」
    - :113・:128(同意が無ければ WAV は0件)
  - 信号の分岐は `listenMicSignal.test.ts:12`・:34・:46(純関数)。
  - idle の間だけ流すことは次が確かめる:
    - `micRouting.test.ts:38-100`
    - `listenGate.test.ts:110`・:121・:153(recording・speaking 中は me に流さない)
    - `micSession.test.ts:102`・:161・:169
- **判定: 一部カバー**
  - 部品のレベルは厚い。
  - 合成の順序はテストが0件である(生録音が AEC より先、AEC 出力に gain をかけて me へ、停止時はマイク停止の後に AEC を排出)。
  - 実機では `npm run test:e2e:mic`(V9)と start-real(AEC processed>0)で確かめる。
- **追加テスト案**: `listenMicSignal.test.ts` に**静的ガード**を足す。
  - `readCompositionRoot()` の `onFrame:` の区間で、`listen.pushMyRawAudio(frames.aecInput16)` が `acousticEcho.pushMic(` より前にあること。
  - 同じ区間に `listen.pushMyAudio(gainListenSttAfterAec(processed))` があること。
  - `onListeningChange` の中で `mic?.setListening(false)` が `acousticEcho?.setActive(listening)` より前にあること。
  - 振る舞いとしての検証は、AudioRuntime の boot を fake で起動できる harness ができてからになる。
- **優先度: P1**

#### L4 STT 失敗: 録音・journal 継続、1/2/4/8/16s の有界再試行→枯渇後60s cadence。復帰時は未確定区間を再投入

- **理想のテスト**: fake timers で ListenPipeline を動かし、start の失敗・死亡を注入する。試行時刻の境界(999/1ms)、枯渇後の60秒間隔、成功したら予算を 0 に戻すこと、復帰時の byte 単位の末尾再送を確かめる。
- **既存のテスト**
  - `startWithoutTranslation.test.ts:189`「1/2/4/8/16秒の高速再試行後は60秒cadenceへ移り、自動再試行を止めない」は、999ms/1ms の境界まで試行回数を確かめる。
  - `startWithoutTranslation.test.ts:174` は journal が続くことを確かめる。
  - `startWithoutTranslation.test.ts:220` は gap の snapshot と手動再試行を確かめる。
  - `startWithoutTranslation.test.ts:234`・:267 は、古い開始が新しい session を壊さないことを確かめる。
  - `listenGate.test.ts:185` は、成功したら連続失敗予算を持ち越さないことを確かめる(zh/ko)。
  - `listenGate.test.ts:213` は、31秒で6回・59999ms/1ms の境界・成功で通常状態へ戻ることを確かめる。
  - `listenGate.test.ts:255` は未確定の末尾を byte 単位で再送し、旧世代の遅れて来た final を拒否することを確かめる。
  - `listenGate.test.ts:314` は、gate で落とした final も ack として進めることを確かめる。
  - `listenSttSwap.test.ts:95` は交換時の再投入を確かめる。
- **判定: 一部カバー**(remote はほぼ網羅している)
  - 未カバー:
    - me 側の未確定末尾の再投入。me 側は再試行の方式が別で、2秒ごとの health と 1→30秒の backoff である。
    - STT 障害の最中も WAV 録音が続くこと
    - gap が segments.jsonl に書かれること(snapshot しか見ていない)
  - STT 障害を注入する E2E は無い。
- **追加テスト案**
  - `listenGate.test.ts`:
    - 手順: `pushMyAudio(pcm(0..9))` → `listenSessions[1].emit({isFinal:true,endMs:200})` → `fail()` → `pushMyAudio(pcm(10))` → `advanceTimersByTimeAsync(2_100)`
    - 期待値: 復帰した my session が受け取るのが `pcm(4..10)` を byte 一致で7個だけであること
  - `recordingOptIn.test.ts`:
    - 手順: `setListenSttStartError(err)` → start → authorize → `pushAudio` と `pushCapturedMyAudio` → stop
    - 期待値: `listenSessions` が0本で、`remote*.wav` と `mic*.wav` ができていること
- **優先度: P1**

#### L5 journal 溢れは欠落量を1回通知

- **理想のテスト**: STT が死んでいる間に容量(120s = 2400フレーム)を超えて push し、復帰したら次を確かめる。
  - 公開される status の notice が「音声欠落」の種別と秒数を持つこと
  - それがちょうど1回であること
  - 2回目に溢れても再通知しないこと
- **既存のテスト**
  - `audioJournal.test.ts:32`「容量超過の欠落はdroppedで明示され…」(純関数)だけ。
  - `listenGate.test.ts:252` の `includes('取りこぼしました') === false` は**空振り**である(下の製品欠陥のため、どんな場合でも成立する)。
  - E2E は `journalDropped==0` を要求するだけである。
- **製品の欠陥(確認済み)**
  - `listen.ts:1743-1748` の `notifyJournalDrop` は「⚠ 復帰が長引いたため約N秒分の音声を取りこぼしました」を `announceMessage` に渡す。
  - ところが `sendStatus`(`listen.ts:2937-2941`)は `message` を消して `toPublicStatusNotice` の許可リストへ写す。この文言はどの分岐にも当たらず、`system-check-failed`(「一部の処理を確認できませんでした」)になる。`npx tsx` で実行して確認した。
  - 結果として、欠落した事実も秒数も利用者に届かない。
- **判定: カバーなし**(正しく書いたテストは現状では失敗する)
- **追加テスト案**(`listenGate.test.ts`)
  - 手順: `setListenSttStartError(err)` → start → 2500フレームを push → `setListenSttStartError(null)` → `advanceTimersByTimeAsync(1_000)`
  - 期待値:
    - `listenFlow().remote.journalDropped === 100`
    - 復帰した session の `sendAudio` がちょうど2400回
    - STATUS の notice が欠落専用の messageId(新設)を持ち、かつ1回だけ
  - 再び死亡させて溢れさせても、2回目の notice は出ないこと。
  - 修正には notice DTO の拡張(欠落の種別と秒数)が要る。
- **優先度: P2**(欠落そのものは溢れた後の事象だが、黙って失う点は R21 の趣旨に反する)

#### L6 STT 要求は具体 locale のみ(auto・選択外は拒否)。Apple の volatile は表示だけ、accurate final だけが翻訳・保存・議事録へ

- **理想のテスト**
  - locale については、pipeline の全経路(初回・言語切替・障害からの復帰・新しいノート)で `provider.start` に渡る `language` と `secondaryLanguage` が、常に選択可能8言語の wire ID であること。
  - volatile については、partial を何度出しても、segments.jsonl・ContextStore・LiveMinutes・翻訳要求に入るのは final だけであること。
- **既存のテスト**
  - locale の拒否:
    - `appleOnlyPolicy.test.ts:15`「rejects %s before starting a recognizer」(vi・id・hi・ar・auto)は factory 境界で拒否することを確かめる。helper はモック。
    - `sttFailOpen.test.ts:60`・:69
    - `listenThread.test.ts:550`・:567(me の言語と並走言語を常に渡す)
  - volatile:
    - `appleSpeech.test.ts:77`「shows fast revisions immediately but only accurate results become final」
    - `appleSpeechStreaming.test.ts:10`・:38(spawn を mock した実 `AppleSpeechStt`)
    - `appleSpeechProjection.test.ts` 全体
    - `translationStateResend.test.ts:227`「Appleのvolatileは表示だけ更新し、翻訳はfinalの1回だけ実行する」
    - `translationStateResend.test.ts:82`(store に残るのは final だけ)
- **判定: 一部カバー**
  - カバー済み: factory での拒否、翻訳するのが final だけであること。
  - 未カバー: pipeline 境界で `'auto'` を渡す経路(`listen.ts:1836`)。しかも**逆向きのテストがある**(下記)。partial が segments.jsonl・ContextStore・LiveMinutes に入らないことも未検証で、構造上そうなっているだけである。
- **逆向きのテスト**
  - `listenThread.test.ts:637-638` の `expect(listenSessions[2].opts.language).toBe('auto')` は、相手 STT へ `auto` を渡す旧挙動を固定している。
  - このテストの本来の目的は「provider ID の再利用で旧イベントを無視する」ことなので、入力を `zh` などに替えれば目的を保ったまま直せる。
- **追加テスト案**
  - `listenSttMock.start` に、本物と同じ locale 契約を入れる(`SELECTABLE_LANGUAGE_IDS.map(toWireV1)` に含まれなければ reject)。こうすると、`auto` を使う既存10件(`listenThread`・`startWithoutTranslation`・`languageController`・`debugServer` など)が表面化する。
  - 永続化については `listenSessionBoundary.test.ts` の journal ヘルパーを使う。partial 2件と final 1件を emit して stop したとき、segments.jsonl の `upsert` がすべて `isFinal===true` で、final の本文1件だけであることを確かめる。
- **優先度: P2**

#### L7 final: 別IDを連結しない、同一ID訂正は置換(旧訳失効)、撤回は全投影から削除、確定行へ遅延partialを適用しない

- **理想のテスト**: ListenPipeline と fake を使い、送った IPC を本物の renderer reducer で再生する(`translationStateResend` の `replayRenderer` 方式)。あわせて segments.jsonl を fold し、画面・文脈・保存の3つの投影を同時に確かめる。
- **既存のテスト**(すべて fake 層)
  - 連結しないこと:
    - `listenThread.test.ts:693`「先行finalとは別IDのpartialを同じIDのfinalへ置換する」
    - `translationStateResend.test.ts:105`(画面上で2行、それぞれに訳が付く)
  - `reviewFinalReplacement.test.ts:24` は `join('')` に含まれるかどうかしか見ていないので、**証拠にならない**。名前の "merged into its predecessor" も、撤去済みの final 結合を前提にしている。
  - 同一IDの置換:
    - `listenThread.test.ts:1317`
    - `reviewFinalReplacement.test.ts:13`
    - `translationStateResend.test.ts:395`「S42-1 a source correction clears the obsolete translation…」(画面上で旧訳が消える)
  - 撤回:
    - `listenThread.test.ts:1301`「a rejected replacement removes the accepted source…」は store と transcript だけを見ていて、`TRANSCRIPT_REMOVE` は見ていない。
    - S19 系(:816・:845・:914・:947・:986・:1208)は `TRANSCRIPT_REMOVE` と store を確かめる。
    - 派生物の単体テストとして `liveMinutesCoverage:121`・`meetingState:230`・`meetingLog:55`・`sessionLog:160` がある。
  - 遅れて来た partial:
    - `transcriptTimeline.test.ts:24`(renderer)
    - `translationStateResend.test.ts:437`(main。ただし見ているのは訳だけ)
- **判定: 一部カバー**
  - 未カバー:
    - 訂正の前に走っていた旧原文の訳が、訂正後に届いたときに適用されないこと(言語切替版と会議を跨ぐ版はあるが、同一ID訂正版が無い)
    - pipeline から撤回したとき segments.jsonl に remove が書かれ、撤回後に TRANSLATION が出ないこと
- **追加テスト案**(`translationStateResend.test.ts`)
  - 準備: `setTranslatorStreamFactory` で `'ten thousand dollars'` の訳だけを gate で止める。
  - 手順: 同じ `utteranceId` に `'ten thousand dollars'` → `'one hundred thousand dollars'` の順で final を出し、`release()` する。
  - 期待値:
    - `replayRenderer(send)[0].translations?.ja === 'ja訳:one hundred thousand dollars'`
    - 旧訳の TRANSLATION が1件も送られていないこと
    - store の translations が新しい訳だけであること
  - 撤回は :1301 を拡張する。`sessionsDir` を注入し、`TRANSCRIPT_REMOVE` が出ること、その後に TRANSLATION が0件であること、`foldSegments(...)` の結果が `[]` であることを確かめる。
- **優先度: P2**

#### L8 表示順: 確定は確定順、未確定は末尾

- **理想のテスト**: `upsertTranscriptSegment` の純関数テストで、startMs の順と完了順(endMs)が**食い違う**入力を与え、v2 の比較器でしか通らない期待値にする。
- **既存のテスト**
  - 時計のアンカー(v2 の③)は `transcriptTimeline.test.ts:65`・:74・:83 と `listenThread.test.ts:1256` が確かめる。
  - 未確定行の位置の固定(④)は `listenThread.test.ts:590`「S1-13(v3): 未確定の行は…初めて出た位置に留まる」が確かめる。
  - ①②(確定順・未確定は末尾)の検証として挙がっているのは `transcriptTimeline.test.ts:16`・:51 と `translationStateResend.test.ts:272` である。しかし**比較器を v1(startMs 順)に戻しても全部通る**ことを確認した。どの入力でも startMs の順と endMs の順が一致し、partial は常に最大の startMs を持っているからである。
- **判定: ③④はカバー、①②は実質カバーなし**(SPECS の検証列には挙がっている)
- **オーナーの判断が要る点**
  - `transcriptTimeline.test.ts:51` は、後から確定した行 c(startMs 1000、endMs 1900)が既存の確定行 b(startMs 2000)の**上に入る**こと(`['a','c','b']`)を期待している。
  - これは①の「確定済みの行の上に後から割り込まない」と字義上ぶつかる。レーンごとに STT の遅延が違えば、実際に起きる。
  - 字幕レール(`captionRail.ts:31`)は startMs で並べる。`captionProjection.test.ts` の並びの期待が S1-13(v2) の対象かどうか(S1-13(v2) の文言は「発言ログ」)も確認が要る。
- **追加テスト案**(`transcriptTimeline.test.ts`)
  - 確定は完了順: `remote-long`(startMs 0、endMs 10000)を入れた後に `me-short`(startMs 3000、endMs 4000)を入れると、`['me-short','remote-long']` になること。v1 ならこの逆になる。
  - 未確定は末尾:
    - 確定行 f1(startMs 5000、endMs 6000)の後に partial p(startMs 1000)を入れると `['f1','p']` になること。v1 なら `['p','f1']` になる。
    - p を endMs 7000 で確定しても `['f1','p']` のままであること。
- **優先度: P2**

#### L9 翻訳: 訳文のみ。失敗は可視化+同じ lane・言語で一操作再試行

- **理想のテスト**: pipeline で訳を失敗させ、次を確かめる。
  - 画面の行が failed と理由を表示すること
  - 再試行 IPC 1回で、**同じ翻訳器インスタンス**(`getMtLane('listen')` か `'listen-me'`)・同じ言語に1回だけ再投入されること
  - 状態が failed→queued→running→done と遷移すること
- **既存のテスト**
  - 可視化:
    - `translationRetry.test.ts:96`・:110・:120
    - `transcriptPaneListening.test.tsx:91`・:108(理由文と、ボタン押下で `('seg-zh-1','ja')` を渡すこと)
    - `translationRetryPipeline.test.ts:163`
  - 一操作で同じ言語に再投入:
    - `translationRetryPipeline.test.ts:163`(1回だけ再送し、text・source・target が同じで、状態が failed→queued→running→done)
    - `translationRetryPipeline.test.ts:206`(no-op になる場合)・:228(逐次通訳 lane の me segment)
    - `translationRetry.test.ts:19`・:35・:42・:56・:61・:81
    - `uiIpcRegistry.test.ts:23`
  - 同じ lane: 純関数(`translationRetry:19/35`)は話者から track を導くことだけを確かめる。pipeline で同じ翻訳器インスタンスが使われたかは、spy が prototype 全体に掛かっているため判別できない。
  - 訳文のみ: `appleMt.test.ts:309` は helper の出力をそのまま返すことを確かめるだけである。Listen が Apple MT の lane を使うことを固定するテストは無い(listenThread 系は `getMtLane` を mock している)。
- **判定: 一部カバー**(可視化・一操作・同じ言語はカバー、同じ lane と訳文のみは弱い)
- **追加テスト案**: `translationRetryPipeline.test.ts` は `getMtLane` を mock しない。そこで :163 の手順の後に `expect(create.mock.contexts.at(-1)).toBe(getMtLane('listen'))`、:228 の後に `...toBe(getMtLane('listen-me'))` を足す。
- **優先度: P2**

#### L10 言語のライブ切替: 旧 epoch の結果を新しい selection へ適用しない。capture・journal・meeting ID を継続。切替時の発話を失わない。既存の確定行へ新ターゲットの訳を新しい順にバックフィルし、既存訳は消さない

- **理想のテスト**: 4つの条項を ListenPipeline と fake STT/translator で同時に確かめる。
  - (a) 古い結果を採用しない
  - (b) `currentMeetingId`・stamp・フォルダ・journal の計数が不変
  - (c) 交換の瞬間の発話を失わない
  - (d) バックフィルの順序と既存訳の保持
  - 実機は LE2E-09。
- **既存のテスト**(すべて fake)
  - (a) 古い結果:
    - STT は `listenThread.test.ts:622`・:662 と `listenSttSwap.test.ts:95`(交換後に届いた旧セッションの `late` を受理しない)・:153・:181・:200(停止→再開を跨ぐ古い交換が新しい run を上書きしない)
    - 翻訳は `listenThread.test.ts:144`「連続言語変更で旧revisionの翻訳を送信と保存のどちらにも混ぜない」・:179
    - controller・Speak・relay は `languageController:166`、`languageRuntimePairTransition:87/420`、`speakLanguageSwitch`、`relay:1191/1277`
  - (b) 継続: `listenSttSwap.test.ts:115` は、取り込んだ PCM が新しいセッションへ届くことまでを示す。**meeting ID・stamp・フォルダ・segments.jsonl が続くことを確かめるテストは無い**。`languageController:191` は名前に反して controller の snapshot しか見ていない。
  - (c) 発話を失わない(今日追加された4件):
    - `listenSttSwap.test.ts:75`(flush で返った旧 final を1回だけ残し、その区間は再投入しない)
    - `listenSttSwap.test.ts:95`(未確定の6フレームを byte 単位で再投入し、二重にしない)
    - `listenSttSwap.test.ts:115`
    - `listenSttSwap.test.ts:137`(自分レーンの旧言語の final を新しい gate で捨てない)
    - 未カバー: 自分レーンで旧セッションが確定を返さなかった場合の再投入
  - (d) バックフィル:
    - `listenThread.test.ts:86`(足りない言語の訳だけを追加し、ContextStore の既存訳を残す)
    - `listenThread.test.ts:110`(新しい順、live を優先)
    - 未カバー: 画面上と segments.jsonl で既存訳が残ること、100件の上限
- **実機**
  - `npm run test:e2e` にはライブ切替が無い。
  - LE2E-09 は `scripts/e2e/compose-language-v2-phase8-evidence.ts:171` で status が `'fail'` のまま(計測していない)。
  - LE2E-16(`language-v2-le2e05-16.ts`)は `JIDO_STT_ENGINE=localWhisper` が前提で、**撤去済みの経路**を検証している。
- **判定: 一部カバー**((a)(c) はカバー、(d) は一部、(b) はカバーなし、実機手順なし)
- **追加テスト案**(`listenSttSwap.test.ts`)
  - 手順:
    - start の後に `id = currentMeetingId()`・`stamp`・`dir` を控える。
    - 旧言語の final 'Before switch.' を出し、`pcm(0..2)` を push する。
    - `setLangsLive({meetingLang:'zh'})` の後に `pcm(3)` を push し、新セッションから '切换以后。' を出す。
  - 期待値:
    - `[currentMeetingId(), currentSessionStamp(), currentSessionDir()]` が控えた値と一致すること
    - `listenFlow().remote.ingestFrames === 4`
    - stop の後、`foldSegments(parseEventLines(readFileSync(join(dir,'segments.jsonl'))).events).segments` の本文が `['Before switch.','切换以后。']` であること
  - (d) は :86 に renderer reducer の再生を足し、`rows[0].translations` が `{ja:…, zh:…}` の両方を持つことを確かめる。
- **優先度: P1**(切替のたびに発話を失う・旧ノートへ誤って保存する、という経路で、実機の gate も無い)

#### L11 other=null でも Start できる。相手chは自分言語で認識し、翻訳・通訳だけ closed reason で拒否

- **理想のテスト**
  - 組み立て側: `preferences = {self:'ja', other:null}` で Start し、`listen.start` が `{myLang:'ja', meetingLang:'ja'}` で呼ばれることを確かめる。applyPair でも同じ写像になること。
  - 翻訳・通訳の開始は `other_language_missing` で拒否されること。
- **既存のテスト**
  - closed reason での拒否: `translationFeatureAvailability.test.ts:33`、`translationFeatureStartComposition.test.ts:68`(consecutive × null で拒否し、announce が1回、authorize は呼ばれない)。
  - Start できること:
    - `startWithoutTranslation.test.ts:448` はソース文字列で確かめるだけ。
    - `languageSettingsV2.test.tsx:267` の「開始」ボタンはテストが自前で描いた `<button>` であり、**空振り**である。
  - 相手chを自分言語で認識すること:
    - null を自分言語へ写す処理(`AudioRuntime.ts:356-365`・:433)を振る舞いとして確かめるテストは無い。`translationFeatureStartComposition.test.ts:201` のソース文字列検査だけである。
    - 下流の `listenSessionBoundary.test.ts:343`(ja/ja で両chを受理し、翻訳しない)は ListenPipeline に `{ja,ja}` を直接渡している。
  - 実機: `start-button-real.ts:63` が other=null を使うのは localWhisper の場合だけで、**撤去済みの経路**である。
- **判定: 一部カバー**(拒否側はカバー、写像側はカバーなし)
- **追加テスト案**: `meetingStopBoundary.test.ts` と同じ mock 一式で新しいファイルを作る。
  - `startRecordingCore` の mock は `async (_i, d) => { d.prepareMeeting(); return d.startListen() }`。
  - compositionState に `languagePreferences.snapshot = {hydration:'ready', preferences:{selfLanguage:'ja', otherLanguage:null}}` と `listen.start = vi.fn(async () => ({listening:true}))` を置く。
  - `await startListening()` の後に `expect(listen.start).toHaveBeenCalledExactlyOnceWith({myLang:'ja', meetingLang:'ja'})` を確かめる。
  - L1 の案2(`preferencesToListenOptions` の export)が入れば、純関数テストで足りる。
- **優先度: P2**(初回起動の既定状態なので、P1 へ上げる候補)

#### L12 自分chへの相手音声(bleed)を me として採用しない。真正の自分発話は残す

- **理想のテスト**
  - ListenPipeline に、相関のある PCM(bleed)と独立した PCM(本人)を同じ区間で流す。remote が先に来る場合と遅れて来る場合の両方で、bleed だけが `TRANSCRIPT_REMOVE` され、本人は残り、翻訳要求が重複しないことを確かめる。
  - 実機は V17(`gate:local-corpus`)。
- **既存のテスト**
  - 純関数: `crossLaneEcho.test.ts:26`・:82・:121(除去する)、:47・:63・:76(本人は残す)、`crossLanePcm.test.ts:27`・:35・:44。
  - pipeline(fake STT と合成 PCM):
    - 除去は `listenThread.test.ts:914`・:947・:986・:1208
    - 本人を残すのは `listenThread.test.ts:1049`・:1087・:1125・:1163
  - `localCorpusReplay.test.ts:254` の `classifyFinals`(`scripts/local-corpus-replay-lib.ts:990`)は、製品の判定を**組み立て直した再実装**である。remote を先に全部処理するので、me が先に来る場合の到着順依存を通らない。OWNER 実機の gate も同じ関数を使う。
- **判定: 一部カバー**
  - カバー済み: 最終状態。
  - 未カバー:
    - 同じシナリオでの double-talk を実 pipeline で確かめるテスト。
    - me が先に来たときの途中状態。`listenThread.test.ts:947` は、remote が来る前に bleed が me として store に**入っていること**を期待している。S58-2 はこの途中状態を許しているが、R27-5 の「accepted me 0件」を途中状態まで含めて読むなら、逆向きの期待になる。オーナー確認が要る。
- **追加テスト案**(`listenThread.test.ts`。既存の `acousticFrame` と `independentAcousticFrame` を使う)
  - 入力: remote に i<40 を push する。mic は i<20 を `acousticFrame(i,0.2)`(bleed)、i≥20 を `independentAcousticFrame(i)`(本人)にする。
  - emit: remote final(0–1000ms、英文)、me の bleed(同じ区間・同じ文)、me の本人発話(1000–2000ms、ja)。
  - 期待値:
    - `TRANSCRIPT_REMOVE` が bleed だけに出ること
    - store が remote と本人の発話の2件であること
    - 英文の翻訳要求が1回だけであること
- **優先度: P2**

#### L13 停止: finalization は有界時間で終端、派生物は停止ごとに1回。保存失敗は未完了として残す。古い生成が新しい結果を上書きしない

- **理想のテスト**: ListenPipeline に fake と偽の時計を組み合わせ、次の4点を確かめる。
  - (a) provider・翻訳・close が返らなくても、上限時間の後に `lastMeetingOutcome` が incomplete か failed になる。
  - (b) 停止1回につき `saveAutomaticArtifacts` がちょうど1回呼ばれる。close の再試行でも、停止中の「新しいノート」でも再生成しない。
  - (c) journal への保存に失敗したら complete にならず、履歴と議事録にも反映される。
  - (d) 古い生成が遅れて終わっても、新しい結果を上書きしない。
- **既存のテスト**
  - (a) 有界時間での終端
    - `listenThread.test.ts:456`「provider terminal timeout is canonical incomplete, never complete」
    - `listenThread.test.ts:302`(close の timeout と、次の開始の拒否)
    - `redesign/meetingStopRetry.test.ts:63`(coordinator 全体の期限)
    - 翻訳の排水(5秒)の timeout を確かめるテストは無い。
  - (b) 停止ごとに1回: `listenThread.test.ts:227` は `log.flush` の回数だけを見ている。派生物の生成回数を確かめるテストは無い。
  - (c) 保存失敗は未完了
    - `listenSessionBoundary.test.ts:416`(今日追加の L-A5。実ファイルでフォルダを削除する)
    - `sessionLog.test.ts:218`・:226・:237(L-A5)
    - `recordingOptIn.test.ts:333`「failed stop is folded into history and prepended to generated minutes」
  - (d) 古い生成: `historyArtifactOwnership.test.ts:189`(今日追加の L-A3)。private の `saveAutomaticMinutes` を直接2回呼ぶ形で、stop を経由せず、構造化議事録・題名・カレンダーは見ていない。
- **製品の穴(確認済み)**: 会議中に「新しいノート」を押した場合、`resetThread` は旧ノートの派生物を `{ kind: 'complete', issues: [] }` の固定値で保存する(`listen.ts:984`)。境界での終端確定の timeout(`drainDetachedSttSessions` の issue)も、`closeMeetingLog()` の未保存行数も捨てられるため、旧ノートは常に「完了」と記録される。この扱いを直すか仕様として受け入れるかはオーナーが判断する。
- **判定: 一部カバー**。(a)(c) の主経路と (d) の中核はカバー済み。翻訳排水の timeout、(b)、会議中の新しいノートの未完了は未カバー。
- **追加テスト案**
  - `listenSessionBoundary.test.ts`: `saveAutomaticArtifacts` を spy する。`listenSessions[1].close.mockRejectedValueOnce(...)` を仕込んで `stop()` を2回(2回目は再試行)呼び、続けて停止中に `resetThread(stamp)` を呼ぶ。`expect(save).toHaveBeenCalledTimes(1)` を確かめる。
  - `listenThread.test.ts`: `setTranslatorStreamFactory` で返らない stream を作る。final を1件出して `stop()` し、`advanceTimersByTimeAsync(5_100)` 進めたとき、`lastMeetingOutcome` が `{kind:'incomplete', issues:[{stage:'translation', kind:'timeout'}]}` を含むことを確かめる。
  - 会議中の新しいノート(**現状では失敗する**): `listenSttSwap.test.ts:153` と同じ準備で、旧セッションの `flush` を決して resolve させない。`resetThread` を呼んだとき、旧ノートの `saveAutomaticArtifacts` の第4引数が `kind !== 'complete'` であることを確かめる。
- **優先度: P1**(停止が終わらないと、次の会議を始められなくなる)

#### L14 ノート: 停止→開始は同じノートを再開、「新しいノート」で閉じる(境界の発話は旧ノート)、再起動後は新規

- **理想のテスト**
  - ListenPipeline で、再開したときに同じ stamp・meetingId・journal を使い、seq が続き、run が2つになることを確かめる。
  - 新しいノートでは store が空になり、stamp が変わることを確かめる。
  - 境界の確定は旧ノートの派生物へ入り、新ノートには入らないことを確かめる。
  - 新しいインスタンスはノートを持たないことを確かめる。
- **既存のテスト**
  - 再開: `listenSessionBoundary.test.ts:78`「S72-1/S72-2: 停止→開始は同じノートを再開し…」。実 journal の seq、`run_stopped`×2・`run_resumed`×1、累積 md まで確かめており強い。
  - 閉じる: `listenSessionBoundary.test.ts:125`(停止中)・:152(会議中)。
  - 境界の発話は旧ノート: `listenSttSwap.test.ts:153`(今日追加)。旧セッションが flush で確定を**返す**場合だけを扱う。旧セッションから遅れて来たイベントを無視することも確かめる。
  - 再起動後は新規: `listenSessionBoundary.test.ts:82-83` と :217(closeNote)。
  - renderer: `listenSessionBoundary.test.ts:333`(純関数)。
- **判定: 一部カバー**
  - 旧セッションが確定を返さなかった場合、確定済み位置より後の音声は `replayUnacknowledgedAudio` で**新ノートの新セッション**へ再投入される。`listenSttSwap.test.ts:153` でも 200〜500ms の区間が新セッションへ流れている。「消失させない(L10/CORE-2)」と「境界の発話は旧ノート(S72)」はこの場合に両立せず、どちらを取るかを固定するテストも無い。オーナーの裁定が要る。
  - `listenSessionBoundary.test.ts:171`「S43-3(v2): 停止間際のin-flight翻訳は再開した同じノートには届き…」は名前が過大である。前半(再開したノートに届く)を確かめておらず、`getMtLane` も mock していないので、翻訳の経路が動いたかどうかも分からない。
- **追加テスト案**
  - `listenThread.test.ts`: deferred の翻訳 stream を作り、stop で5.1秒進めて timeout させる。その後 `start()` で再開してから翻訳を解放し、`finalSegments()[0].translations.ja` が入ることを確かめる。
  - 同じ手順で解放の前に `resetThread` を挟む版も作り、TRANSLATION IPC に旧IDが出ないことを確かめる。
  - 境界の音声の扱いは、オーナーの裁定の後に `latest('remote').sendAudio` の呼び出し回数と、どちらのノートの segments.jsonl に入るかで固定する。
- **優先度: P2**

#### L15 会議を繰り返してもタイマー・listener・子プロセスが増えない

- **理想のテスト**
  - ListenPipeline で start と stop を N 回繰り返す。非同期の後始末を流した後の `vi.getTimerCount()` が基準値のままであること、STT セッションがすべて close されていることを確かめる。
  - helper の境界については、`AppleSpeechStt` に偽の `spawn` を与え、1会議あたり spawn が2回で、停止後にすべての child の stdin が閉じていることを確かめる。
  - 実機では、同じプロセスで会議を繰り返し、子プロセス数と RSS を観測する。
- **既存のテスト**: 無い。
  - `helperProcesses.test.ts:207-` は追跡の登録と解除だけを見ている。
  - `scripts/e2e/meeting-performance.ts:271` は1会議の後の終了時残留だけを見ている。
  - `soak.ts` は1会議に注入を続けるもので、繰り返しではない。
- **判定: カバーなし**(実機手順も無い)
- **追加テスト案**(`tests/listenRepeatedMeetings.test.ts` を新設する。サブエージェントが scratchpad で実行し、通ることを確認済み)
  - モック: `listenSessionBoundary` と同じ vi.mock 4本に、electron の mock を加える。
  - 手順: `vi.useFakeTimers()` の下で12回繰り返す。各回で `start` → remote final を emit → `stop` → `advanceTimersByTimeAsync(10_000)` → `advanceTimersByTimeAsync(400_000)`(議事録生成と journal flush を流す)。
  - 期待値:
    - 各回の `vi.getTimerCount()` が 0 であること
    - `listenSessions.filter(s => s.close.mock.calls.length === 0)` が空であること
  - 実測値: 流した後のタイマー数は12回とも0、24セッションはすべて close 済み。流さないと1〜3の間で揺れるが、単調には増えない。
- **付随する発見(要確認)**: `helperProcesses` の `trackedSessions` は、キー `appleSpeech:my` を3者で共有している。Listen の自分レーン、逐次通訳の STT(`speak/consecutive.ts:200`)、同時通訳の `SourceTracker`(`pipeline/simul/SourceTracker.ts:50`)である。このため、終了時の安全網が一方の helper を追跡から外しうる。
- **優先度: P2**(ただし、子プロセスが残ると再起動するまで CPU とマイクを握り続けうる)

#### L16 処理モード(Local/Boost)の切替で認識を止めない(STT は両モードとも Apple)。cloud の効果(議事録)だけ Boost 公開まで保留

- **理想のテスト**
  - (a) 本物の BoostRuntime と ListenPipeline で cloud と local を行き来しても、STT セッションの数が変わらず、close が0回であることを確かめる。切替中の音声と未確定の発話が同じセッションに届くことも確かめる。
  - (b) 保留中は `LiveMinutesGenerator.update` が0回で、解放後に1回呼ばれることを確かめる。
- **既存のテスト**
  - (a)
    - `listenSttSwap.test.ts:224`「Boost への切替と Local 復帰で STT セッション数は変わらず、未確定の発話も切れない」(今日追加)。ただし `applyProcessingModeChange` を直接呼んでおり、`refreshProviders` も BoostRuntime も通らない。
    - `listenThread.test.ts:535`(保留中も STT への投入を止めない)・:550
    - `sttFailOpen.test.ts:60`
    - `appleOnlyPolicy.test.ts:27`(8言語×全ペアで STT は端末内)
    - `boost/exploreRuntime.test.ts:269` は実物の listen・BoostRuntime・調停器を使うが、最新のセッションへ流すので、STT を張り直しても通ってしまう。
  - (b) `scenario/listenProviderHold.test.ts:62`・:74 は、保留フラグと run 境界での解除だけを確かめる。保留中に `update` が呼ばれないことを振る舞いとして確かめるテストは無い。
- **判定: 一部カバー**((a) は pipeline の入口ではカバー、実際の切替経路は未カバー。(b) はカバーなし)
- **追加テスト案**
  - (a) `listenSttSwap.test.ts:224` の保留と解放の間に `await pipeline.refreshProviders()` を足す。`exploreRuntime` の B2・B4 の後に `expect(listenSessions.filter(s => s.close.mock.calls.length > 0)).toEqual([])` を足す(落ちれば、それ自体が発見になる)。
  - (b)(`scenario/listenProviderHold.test.ts`。`LiveMinutesGenerator` の mock を `update: vi.fn()` にする。scratchpad で実行して通ることを確認済み)
    - 手順: `applyProcessingModeChange({deferAudioUntilProcessingCommit:true})` → final → `refreshLiveMinutesNow()` → 10秒進める → `expect(live.update).not.toHaveBeenCalled()` を確認 → `releaseProviderEffectsAfterProcessingCommit()`
    - 期待値: `expect(live.update).toHaveBeenCalledTimes(1)`
- **優先度: P1**(認識が止まる側)。議事録の保留は P2。

#### L17 並走言語: 設定と違う言語の発話も、その言語で書き起こす。どちらの言語でも出さない(消失)を作らない

- **理想のテスト**
  - Apple の実出力の記録を再生し、全文がその言語で、発話の順に、件数どおり出ることを確かめる。
  - session のレベルでは、secondary の確定が secondary の言語として emit されることを確かめる。
  - pipeline のレベルでは、両レーンの別言語の確定が、その言語ラベルで store に残ることを確かめる。
  - close したとき、保留中の区間が出ることを確かめる。
- **既存のテスト**
  - 規則(純関数。Apple の実出力の記録を使う)
    - `dualLocale.test.ts:51` の it.each(4つの fixture。全10文の言語・順序・件数と、当て字が混ざらないこと)。強い。
    - `dualLocale.test.ts:223-`(今日追加の L-A4。カタカナ3件を残し、当て字は英語を採り、確信度の低いカタカナは捨てる)
  - session のレベル(偽の spawn): `appleSpeechDualLocale.test.ts:37`・:53。close 時に dual の保留を flush することは見ていない。
  - pipeline のレベル
    - `listenThread.test.ts:567` は並走言語を渡すことと、切替への追従を確かめる。
    - `translationRetryPipeline.test.ts:254` は付随的に確かめるだけで、ラベルは見ていない。
    - `langs.test.ts:179` は partial だけを確かめる。
- **判定: 一部カバー**(規則は強い。pipeline での別言語の確定と、close 時の flush は未カバー)
- **追加テスト案**
  - `listenSttSwap.test.ts`: `started({meetingLang:'en', myLang:'ja'})` の後、remote に `lang:'ja'` の final、my に `lang:'en'` の final を出す。`finalSegments()` が `[['remote','ja',…],['me','en',…]]` を含むことを確かめる。
  - `appleSpeechDualLocale.test.ts`: secondary-fast の partial と確信度の低い accurate で保留状態を作り、`child.emit('close')` の後に確定が出ることを確かめる。
- **確認事項**: `dualLocale.test.ts:184`(Yesaty)と :257 は「どちらの言語も出さない」を期待している。これは S62-5 が認めた雑音の例外なので逆向きではない。ただし :184 は B が何も言っていないことを前提にしており、B の結果が遅れた実例で消失にならないかはオーナー確認を勧める。
- **優先度: P2**(音声は journal に残る。ただし発話内容は消える)


#### C 逐次通訳

共通の構造上の穴が2つある。

1. SpeakController のテストはすべて `routeMock` を使っている。本物の `createRoute`(ghost OS)と SpeakController をつないだテストは無い。実 CoreAudio まで届くのは `tests/e2e/standaloneSpeech.e2e.ts` だけで、これはローカル TTS レーン専用で、実機で手動で回す。
2. `tests/helpers/speakController.ts:124` の `onPosition` は `playbackPositions.push` しかしない。本番(`speak.ts:219-223`)は `deliveryTracker.notePosition` と `SPEAK_PLAYBACK_POSITION` の送信も行うので、送達補正(C7)と再生位置(C8)の配線はハーネスでは丸ごと抜けている。

以下で「プローブで確認」と書いたものは、サブエージェントが repo の helper を使って scratchpad(repo の外)の使い捨てテストを実行し、再現したものである。コード経路は私も読んで確かめた。

#### C1 PTT を始めたら既定入力を仮想マイクへ切り替える(区間の間だけ)。生声は相手へ届かない

- **理想のテスト**
  - (a) SpeakController と routeMock で、経路 ON が決着するまで STT も Realtime も開かないこと。
  - (b) SpeakController と本物の `createRoute`(ghost OS)で、録音中は `ghost.onVirtualMic()` が真、idle の後は物理入力に戻り、journal=null、既定出力が変わらないこと。
  - (c) Electron の E2E で、録音中に会議アプリの立場(NinjaMic の読み手)から見て、確定前の RMS がほぼ 0 であること。
  - (d) 経路が失敗したときの挙動は、オーナーの裁定どおりに固定する。
- **既存のテスト**
  - `speakRecovery.test.ts:709`「S60-8 releasing a hold during route preparation restores the mic without starting STT」(ON を待つ間は STT を起動しない。fake)
  - `speakTermination.test.ts:106`(`onHotkeyTap` で `routeOn` が呼ばれる。fake)
  - `speakRecovery.test.ts:290`(commitText で routeOn が1回)
  - `micSession.test.ts:188`(既定入力が NinjaMic でも実マイクから取り込む)
  - ghost の T01・T05・T08・T09(経路だけ。ready を返すのは実デバイスが仮想マイクのときだけ)
  - `standaloneSpeech.e2e.ts:51`(`audioStatus().defaultInput === virtualUid`。実機、ローカルレーンのみ)
  - `scripts/e2e/audio-route-real.ts`(経路だけ。package.json に登録されていない手動の手順)
- **経路が失敗したときの現状(オーナー裁定の材料)**
  - プローブで確認した結果、`audio_route_lease_busy` のときも `phase=recording` に入り、STT も起動する。
  - 画面の文言は「通訳を開始できません。(AI音声は相手に届きません)」で、実際の挙動と逆になっている。
  - 続行を固定しているテストは、commitText の `speakRecovery.test.ts:279` だけである。PTT の録音経路で同じ挙動を固定したテストは無い。
- **判定: 一部カバー**
  - カバー済み: ON の要求が取り込みより先に出ること(fake)、ローカルレーンの実機で録音中に既定入力が仮想マイクになること。
  - 未カバー: 確定前に仮想マイクが無音であること(生声が乗らないこと)の実測、Realtime レーンの実機、PTT で経路が失敗したときの挙動。
- **追加テスト案**
  - `speakTermination.test.ts`: `routeOn` を deferred にしたまま `onHotkeyTap()` し、20ms 待つ。`sttSessions` が0本で `phaseNow()==='idle'` であることを確かめる。その後 resolve すると `recording` に入ること。
  - 裁定の後: `routeOn.mockResolvedValueOnce({ok:false, reason:'audio_route_lease_busy'})` のときの `getState()` と `sttSessions` を、裁定どおりに固定する。
  - `standaloneSpeech.e2e.ts`: 録音に入ってから確定するまでの区間で、仮想マイクから読んだ RMS の最大値が `< 0.0005` であることを足す。
  - ghost シナリオ `tests/scenario/speakRouteGhost.test.ts` を新設する(C1・C5・C6 で共通の実境界になる)。
    - 準備:
      - `vi.mock('node:child_process', …ghostExecFile/ghostSpawn)` と `node:fs` の ghostFs に、speak 系の mock を足す。
      - `vi.useFakeTimers(); vi.setSystemTime(0)` とする。
      - `makeSpeakController({ route: createRoute({ port: createRoutePort({...}), policy:{maxEnterSets:3, …}, activePollMs:2000, … }) })` を作る。
    - 手順: `onHotkeyTap(); await ghost.advance(200)`
    - 期待値: `ghost.onVirtualMic()`、確定と排水の後に `ghost.defaultInput === PHYSICAL.uid`、`ghost.journalFile === null`。
- **優先度: P1**

#### C2 録音中は相手へ音を流さない。確定後に訳音声を順に送出する。生声と訳は重ならない

- **理想のテスト**: realtimeMock を使い、次を確かめる。
  - 録音中は `playbackPlayers` が0個、`playerChunksOut` が0であること
  - 確定後は受信した順に、全バイトが書かれること(30秒を超える場合も)
  - drained の前は routeOff が0回で、後に1回であること
- **既存のテスト**
  - `micRouting.test.ts:66`(`holdRealtimeAudio`)は純関数のテストで、`consecutive.ts` がこの関数を使わなくなっても通ってしまう。
  - `speakSession.test.ts:80`「S8-5(v2)…drained通知でidleへ戻す」は、drained の前に routeOff が呼ばれないことを確かめる(重ならないことの証拠)。録音中に player が無いこと、順序、全量は見ていない。
  - `speakPlayback.test.ts:146`・:226(SpeakPlayback 単体で受信順を保つ)
  - `speakRecovery.test.ts:723`(確定後のマイクのフレームを STT へ送らない)
  - `micSession.test.ts:169`
- **製品の欠陥(プローブで確認)**: Realtime レーンでは、30秒を超える訳音声が切り詰められる。
  - `SpeakPlayback` の保留の上限 `PENDING_MAX_BYTES`(`speak/playback.ts:31`。24k×2×30 = 30秒)がある。
  - `finishRealtime` は `rtPending` を同期ループでまとめて投入する(`speak/consecutive.ts:385-388`)。
  - 再生先の解決は非同期なので、全量がいったん保留キューへ入り、30秒を超えた分が捨てられる。
  - プローブの結果: 40秒分を受信しても再生器に届いたのは30秒分で、上限の通知が出た。それでも発言ログは全文で、`playback-completed` として公開された。2026-08-07 の「70秒録音→30秒訳」と同じ型の欠陥が、別の場所に残っている。
- **判定: 一部カバー**(しかも30秒を超える場合は現状で要件違反)
- **追加テスト案**(`speakSession.test.ts`)
  - 手順: `drainMaxMs=0`、`onFnHold()` で recording に入り、`audio` を3回 emit する。
  - 期待値: `playbackPlayers` が0個で、`flowCounters().playerChunksOut === 0`。確定の後、`written` の先頭の値が `[11,22,33]` の順であること。
  - 同じ手順で `Buffer.alloc(2400)` を800回(40秒分)emit した場合は、書かれた総バイトが `800*2400` で、上限の通知が出ないこと(**現状では失敗する**)。
- **逆向きのテスト**: `speakPlayback.test.ts:168`「sink解決待ちqueueは有限で、上限超過chunkをeffect0+明示的undeliveredにする」。「未確定のデータを有界に保つ」意図は正しいが、確定済みの訳をまとめて投入する処理と組み合わさると C2・C9 を壊す。直すときは、テストの意図を「未確定は有界、確定済みの訳は捨てない」の両立として定義し直す必要がある。
- **優先度: P1**

#### C3 翻訳の失敗・空・拒否・利用不能では自動送話しない。原文を保持し、理由を示し、再試行できる。再試行は文字だけ

- **理想のテスト**
  - 段階パイプライン: 4種(失敗・空・拒否・利用不能)×(cloud / local の `getMtLane('speak')`)のそれぞれで、synthesize 0回、player 0個、`onSpoken(src,'',…,undelivered,{reason})`、通知、`terminal failed`、routeOff を確かめる。
  - Realtime: error・空・拒否(確定の前と後)で、同じ終わり方になることを確かめる。
  - 再試行: `ListenPipeline.retryTranslation` が文字だけを直し、speechOutcome を変えないことを確かめる。
- **既存のテスト**
  - `speakRecovery.test.ts:342-367`「OWNER 2026-09-10: 翻訳失敗で原文を自動送話しない」×4(exception・empty・refusal・unavailable)。synth 0、player 0、文言、`terminal failed`、`onSpoken(src,'',…,undelivered,{kind:'failed'})` を確かめる。cloud モードのみで、failure の reason と routeOff は見ていない。
  - `speakTermination.test.ts:257`(今日追加の S-A6): Realtime で確定前に拒否したら、書き込み0で、原文と `kind:'failed'` を記録する。確定後の拒否は見ていない。
  - 再試行
    - `translationRetryPipeline.test.ts:228`「逐次通訳laneの訳失敗はme segmentのfailedとして可視化され、同じ再試行で訳が入る」・:254
    - `translationRetry.test.ts:81`・:95
- **製品の欠陥(プローブで確認)**: Realtime レーン(Commercial の relay と、検証済みの BYOK の逐次通訳が通る)に次の2つがある。
  - `error` イベントが来ると `cancel('failed')` になり、**原文ごと捨てる**。`onSpoken` は0回で、再試行もできない。
  - 空の応答は、`finalizeTranscriptPair` が訳の欄に原文を入れて記録し、失敗の理由も通知も出さない。
- **判定: 一部カバー**(段階パイプラインは強い。Realtime の error と空応答はテストが無いうえ、現状が要件違反)
- **追加テスト案**(`speakTermination.test.ts`)
  - Realtime の error(**現状では失敗する**):
    - 手順: `onHotkeyTap()` → `inputTranscript '原文を残す'` → `emit({kind:'error'})`
    - 期待値: `getState()` が `{phase:'idle', terminal:{kind:'failed'}}`、`playbackPlayers` が0個、`onSpoken` の最後の呼び出しが `('原文を残す','',…,{kind:'undelivered'},{kind:'failed'})` であること。
  - 空応答: `drainMaxMs=0` で inputTranscript だけを出して確定したとき、`terminal failed` になり、`onSpoken[2] !== 原文` であること。
  - 既存の :342 に reason の確認を足す(exception→`adapter-failed`、empty/refusal→`invalid-output`、unavailable→`dependency-unavailable`)。
  - local モード版として `getProcessingMode.mockReturnValue('local')` と `setTranslatorError(...)` を使うものを足す。
- **優先度**: 段階パイプラインは P2、Realtime の error で原文と記録が消えるほうは **P1 相当**。

#### C4 通訳中は自分のマイクだけ。相手の声を訳さない・返さない

- **理想のテスト**
  - 録音中に `lang:'en'` と `'ja'` の確定を流し、`translateCalls` が ja だけになることを確かめる。STT が `channel:'my'` で、取り込みが実マイクであることも確かめる。
  - 実機では、V3 に相手言語の割り込みを流す。
- **既存のテスト**
  - `micRouting.test.ts:107`(`acceptInterpreterUtterance`)・:38(`routeMicFrame`)は純関数のテスト。
  - `speakRecovery.test.ts:637`(`opts.channel === 'my'`)
  - `micSession.test.ts:188`
  - 統合のレベルで言語ゲートを確かめるテストは無い(プローブでは現状正しく動いた)。
  - Realtime レーンには言語ゲートが無く、`speak.pushAudio` は AEC を通る前のフレームを受け取る。スピーカーから音が回り込む場合は、実機でしか確かめられない。
  - REQUIREMENTS の V3 は「割り込みの相手言語 WAV」「出力 transcript に相手の言語のみ」と書いているが、`scripts/e2e/consecutive.ts` は仮想マイクの RMS と idle への復帰しか確かめておらず、**記述と実装がずれている**。
- **判定: 一部カバー**
- **追加テスト案**(`speakRecovery.test.ts`。プローブで現状通ることを確認済み)
  - 準備: local モードにし、ttsMock は WAV を返す。
  - 手順: 録音中に `sttSessions[0]` から en の確定('remote english bleed')と ja の確定を出して確定する。
  - 期待値: `translateCalls.map(c => c.text)` が `['自分の発話']` であること。
- **優先度: P2**

#### C5 送出が終わったら idle へ戻り、既定入力を復元する

- **既存のテスト**
  - `speakSession.test.ts:80`(Realtime。drained の前は routeOff 0回、後に1回)・:109(何も送らなければすぐ idle と routeOff)
  - `speakRecovery.test.ts:290`(TTS。drained → idle → routeOff)・:97(terminal が `playback-completed`)・:637(PTT のローカルを通しで流すと routeOff)
  - ghost の T01・T25・T20
  - `standaloneSpeech.e2e.ts`(再生が終わった後に既定入力が元に戻る。実機、ローカルレーン)
- **判定: カバー済み**(fake とローカルレーンの実機)。ただし次の2点は未カバー。
  - TTS レーンで「drained の前は経路を戻さない」ことを確かめていない。
  - `scripts/e2e/consecutive.ts` は既定入力の復元を確かめていない。
- **追加テスト案**: `speakRecovery.test.ts:290` の drained の直前に `expect(routeOff).not.toHaveBeenCalled()` を足す。
- **優先度: P1**

#### C6 どのフェーズで失敗・取消・会議停止・言語切替・アプリ終了が起きても、idle へ戻り既定入力を復元する。古い開始は新しい開始の経路に触らない

凡例: ✓ = idle と経路の復元(またはそもそも ON しないこと)の両方を確かめる。△ = idle や副作用は確かめるが、経路の復元は見ない。✗ = テストが無い。

| フェーズ \ トリガ | 失敗 | 取消 | watchdog | 会議停止 | Local 化 | 言語切替 | アプリ終了 |
|---|---|---|---|---|---|---|---|
| 準備(readiness) | ✓ Rec:669・804・814 | ✓ Rec:669・688・741・774 | ✓ 15秒 Rec:814 | ✗ | ✗ | 対象外 | ✗ |
| 経路の切替中 | 続行(裁定待ち) | ✓ Rec:709 | ✗ | ✗ | ✗ | 対象外 | ✗ |
| recording | △ Rec:537 / ✓ Rec:550・564 / ✗ Realtime の error | ✓ Rec:577 / 実機 standalone | ✗(120秒) | ✗ | ✓ Rec:874 | fake のみ(LS:5) | 実機 standalone の app.close |
| translating | △ Rec:342-367 / ✓ Rec:605 | △ Rec:369・444・723 | ✗(30秒) | ✗ | ✗ | fake のみ | ✗ |
| 確定後の排水(Realtime) | ✗(拒否は Term:257 の確定前だけ) | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| TTS の生成中 | ✓ Rec:328 / △ Rec:86・135 | △ Rec:160 | △ Rec:395 | △ Rec:504 | ✗ | fake のみ | ✗ |
| 再生中 | △ Playback:484・375(単体) | △ Rec:122・Sess:122 | ✗ | ✗ | ✗ | fake のみ | ✗ |
| idle | ― | ― | ― | ✓ Term:67・74 | ✓ Term:61・74 | ― | ghost の T48・T48b だけ |

(Rec = speakRecovery、Sess = speakSession、Term = speakTermination、LS = speakLanguageSwitch、Playback = speakPlayback)

- 古い開始が新しい開始の経路に触らないこと
  - ✓ Term:106(逐次通訳の経路待ちの間に live を ON にする)
  - 経路以外での旧と新の分離は Rec:962・754・786・423・1119 で確かめている。
  - 経路だけなら ghost の T22・T54・T25 で確かめている。
  - ✗ **逐次から逐次**の場合(A の経路待ち → 取消 → B を開始 → A の ON の結果が遅れて届く)。
- 言語切替は S11-7 の設計により、強制的に idle にせず `waitUntilIdle` を待つ。この待ちを本物の SpeakController とつないだテストは無い。
- アプリ終了時の `quitRestoreDefaultInput` はテストが無い。`quitGuard.test.ts:74` の静的検査も、その呼び出しの有無までは見ていない。
- **判定: 一部カバー**(準備・recording・TTS の失敗と取消は厚い。会議停止・watchdog・確定後の排水・再生中・アプリ終了の行と列は薄い)
- **追加テスト案**(`speakRecovery.test.ts` に行列テストを足す)
  - `enter = {recording, translating, ttsPending, playing}` と `stop = {cancel, meeting: stopForMeetingEnd, local: stopForLocalMode}` の組み合わせを `it.each` で回す。各組で `phaseNow()==='idle'`、`routeOff` が呼ばれること、`playbackPlayers.every(p => p.aborted || p.ended)` を確かめる。
    - translating は、返らない翻訳 stream で作る。
    - ttsPending は、返らない `synthesize` で作る。
  - watchdog は、`vi.useFakeTimers()` の下で `config.speak.phaseTimeoutMs.recording` と `.translating` の分だけ進める。
  - 逐次から逐次:
    - 手順: 1回目の `routeOn` を deferred にする → `onHotkeyTap` → `cancel` → `onHotkeyTap`(B が recording に入る)→ `routeOff.mockClear()` → A を resolve
    - 期待値: `routeOff` が呼ばれず、phase が `recording` のままであること
  - アプリ終了は静的ガードで確かめる(`quitGuard` のハンドラが `await quitRestoreDefaultInput()` を含むこと)。
- **優先度: P1**

#### C7 送達確認: 記録は実際に流れた内容。中断・未送出は注記する

- **既存のテスト**
  - `speakDelivery.test.ts:23-172`(純関数14件。中断はマーカーで切り詰めて注記、未送出も注記、決着は1回だけ)
  - `meetingLog.test.ts:36` と `sessionLog.test.ts:148`(同じ id は後勝ち)
  - `listenThread.test.ts:496`(speechOutcome を永続化する)
  - `speakRecovery.test.ts:97`・:122・:135(SpeakState の terminal outcome だけを見る)
- **製品の欠陥(プローブで確認)**
  - 仮想マイクが無い場合、WAV を解析できない場合、stream が no-route で終わった場合は、どれも完了通知の経路で決着するため `settle('drained')` 扱いになる。その結果、本文は全文のままで「(⚠未送出)」の注記が付かない。
  - プローブで WAV を解析できない場合を試すと、再公開の内容は `["me-u1","こんにちは","こんにちは",undelivered]` だった。
  - `speechOutcome=undelivered` は付くが、2026-08-30 の裁定で発言ログには表示しない。
  - C2 の30秒での切り詰めも、全文のまま `playback-completed` になる。
- **判定: 一部カバー**(純関数はカバー。SpeakController からの配線と位置による切り詰めは、上に書いたハーネスの穴のために確かめられない)
- **追加テスト案**
  - `speakRecovery.test.ts`(**現状では失敗する**): `resetTtsMock(Buffer.from('fake-wav-bytes'))` で `commitText('こんにちは')` を呼び、idle になった後に `onSpoken.mock.calls.at(-1)?.[2] === 'こんにちは' + DELIVERY_NOTE_UNDELIVERED` であることを確かめる。
  - ハーネスの `onPosition` を本番と同じ配線にする(`controller` に `onPlaybackPosition` のような公開の入口を足す)。その上で、`playedFrames:4000` の位置を与えてから `cancel()` し、最後の `onSpoken` が最初と同じ id で、本文が `DELIVERY_NOTE_INTERRUPTED` で終わることを確かめる。
- **誤って緑になるテスト**: `speakRecovery.test.ts:135` は outcome=undelivered を確かめて通るが、利用者に見える注記が無いことは検出できない。
- **優先度: P2**

#### C8 再生位置のハイライト

- **既存のテスト**
  - `playbackPosition.test.ts:9-43`(純関数。文の分割とマーカーの解決)
  - `speakPlayback.test.ts:338`(`playedBytes=frames*2` を転送する)
  - `pcmPlayer.test.ts:314`(helper の stderr から位置を解析する)
  - テストが無いもの: `SPEAK_AUDIO_MARKER` の送出、`App.tsx` での世代とフェーズによるリセット、`SpeakBar` への class の付与。
- **実装の穴**: ローカル TTS レーンは `beginDelivery(...,[])` で空のマーカー列を渡すだけなので、Personal の既定経路ではハイライトが出ない(要件の対象範囲かどうか、オーナー確認が要る)。
- **判定: 一部カバー**
- **追加テスト案**
  - SpeakController(Realtime、`drainMaxMs=0`)で、audio 48000B → `outputTranscript '最初の文。'` → audio 48000B → `'次の文'` → 確定と流す。`SPEAK_AUDIO_MARKER` が `[{id:0, endByteOffset:48000}, {id:1, endByteOffset:96000}]` の順に出ることを確かめる。
  - renderer では、`<SpeakBar speakMarkers={[A,B]} playingMarkerIndex={1}/>` で A が `spoken-done`、B が `spoken-now` になることを確かめる。
- **優先度: P2**

#### C9 長い訳(30秒超)も再生を途中で切らない(既知の尺+余裕)

- **既存のテスト**
  - `watchdog.test.ts:34`「uses known TTS duration plus five seconds (v2: no cap…)」と `speakMachine.test.ts:26`(純関数。40000 → 45000)
  - `listenGate.test.ts:132`(今日追加の D-10)。Listen 側の30秒の保険が、speak の期限(45秒)まで発火しないことを確かめる。ただし期限は `setSpeakWatchdogDeadline` で注入した値である。
  - `tests/e2e/virtualMic.e2e.ts:133`「S33-4b NinjaMic raw 35-second burst drains every frame…」(実 helper、手動)
  - `nativeAudioPlayRaw.test.ts:114`(本番の Swift の ring をコンパイルして動かす。HAL は無い)
- **判定: 一部カバー**
  - TTS レーンは挙動としては正しい。プローブでは期限が45秒で、31秒の時点でも speaking のまま abort されず、46秒で idle になった。ただしこれを確かめるテストは無い。
  - Realtime レーンは C2 の欠陥で30秒で切れる。
  - `listen.setSpeakWatchdogDeadline(() => speak.phaseWatchdogDeadline())`(`AudioRuntime.ts:315`)の配線にはテストが無い。この配線が外れると、Listen 側の30秒の保険が `onForceResume → speak.cancel()` を呼んで再生を切る。
- **追加テスト案**
  - `speakRecovery.test.ts`: `vi.useFakeTimers()` の下で `resetTtsMock(pcm16ToWav(new Int16Array(16_000*40), 16_000))` とし、`commitText('長い訳')` の後に 31秒進める。`phaseNow()==='speaking'` で、`playbackPlayers[0].aborted === false` であることを確かめる。
  - 静的ガード: `AudioRuntime.ts` が `listen.setSpeakWatchdogDeadline(() => speak.phaseWatchdogDeadline())` を含むこと。
  - Realtime 側は C2 の40秒テストと同じもの。
- **優先度: P1**

#### C10 再生の準備中に終了要求が来ても、受け取り済みの音声を捨てない

- **既存のテスト**
  - `speakTermination.test.ts:160`(今日追加の S-A4。書き込み診断を待っている間の graceful end で、PCM を全部書いてから終える)
  - `speakPlayback.test.ts:298`(再生先を解決している間)・:226(背圧)・:264(abort や exit の後に旧世代が混ざらない)
  - `speakSession.test.ts:80`(controller のレベルで、解決中に確定しても書き込まれ、ended になる)
- **判定: カバー済み**(stream レーン、fake の player)。ただし、30秒を超えた分は受け取りそのものを拒否する(C2・C9 の欠陥)。
- **優先度: P1**

#### S 同時通訳

「fake 層」は routeMock / simulMock / realtimeMock などで完結するテスト、「ghost 層」は execFile・ファイル・時計を偽物にした ghost OS 試験台(`tests/audioRouteGhost.test.ts`)を指す。**Speak(fake 層)と Route(ghost 層)をつないで確かめるテストは1本も無い**。これが S と R に共通する構造上の穴である。

#### S1 Boost 選択中だけ。ON で既定入力を仮想マイクへ切り替え、翻訳音声だけを送る。経路を確認できなければ開始しない

- **理想のテスト**
  - (a) Boost を選んでいないときは、handler に `boostSelected=false` を渡しても、`SpeakController.startLive` を処理モード Local で呼んでも、経路とセッションが0であること。
  - (b)(d) SpeakController に本物の `createRoute` と `createRoutePort` を注入し、ghost OS 上で ON を観測する。確かめるのは既定入力の履歴・journal・リースと、呼び出し側への結果。
  - (c) live 中にマイクのフレームが RT(cloud 通訳)へ流れないこと、AI 音声の出力先が仮想マイクだけであること。
- **既存のテスト**
  - (a)
    - `headerPerformanceMode.test.tsx:138`(renderer。local ではスイッチを出さない)
    - `processingState.test.ts:164`(純関数)
    - main 側で Local を拒否することは vitest では確かめておらず、E2E の V8 の local プロファイル(`scripts/e2e/run.ts:288-302`、`npm run test:e2e:local`)だけが確かめる。
    - handler の `boostSelected` は `translationFeatureStartComposition.test.ts:165` の**文字列 grep** だけである。
  - (b)
    - `speakRecovery.test.ts:1005`(デバイスの解決の後に経路を ON にする順序。fake)
    - ghost の T01(:149)・T41(:446)
  - (c)
    - `speakRecovery.test.ts:1005`(live 中はマイクのフレームを RT へ送らない)
    - `micRouting.test.ts:57`
    - `speakPlayback.test.ts:185`(仮想マイクが無ければ player を起動しない)
  - (d)
    - `speakRecovery.test.ts:939`(`routeOn` が ok:false なら idle のまま、セッション0、「同時通訳ON」を出さない。名前の「relayをListenへ戻す」は実際には確かめていない)
    - `meetingProcessingMode.test.ts:250`(startLive が false なら stopLive と prepareListen を呼び、意図を消す)
    - ghost の T05・T07・T08・T09・T16・T40・T46・T47
  - 実機: `scripts/e2e/audio-route-real.ts` の step 2・3(手動)、`tests/e2e/virtualMic.e2e.ts`、`npm run test:e2e` の V8。
- **判定: 一部カバー**((a) の main 側に vitest が無い。(b)(d) は Speak と Route が別々で、つないだテストが無い)
- **追加テスト案**
  - `speakRecovery.test.ts`: `getProcessingMode.mockReturnValue('local')` にして `controller.startLive()` を呼ぶ。`false` が返り、`routeOn` が呼ばれず、`sessions` が0であることを確かめる。
  - `meetingProcessingMode.test.ts`: `createMeetingSimultaneousHandler({... boostSelected: () => false, startLive })(true)` で `startLive` が呼ばれないことを確かめる。
  - 任意で `tests/liveRouteGhost.test.ts` を新設する(Speak と Route をつなぐ)。
    - 準備: `audioRouteGhost.test.ts` と同じ `vi.mock`(`node:child_process` を `ghostExecFile`、`node:fs` を `ghostFs`)に Speak 側の mock を足し、`makeSpeakController({ route: createRoute({ port: createRoutePort({...}), policy: {..., maxDriftSets: 5}, ... }) })` を作る。
    - 期待値: `startLive()===true`、`ghost.onVirtualMic()`、`ghost.journalFile !== null`。続けて `stopLive()` した後に `ghost.defaultInput === PHYSICAL.uid` と `journalFile === null`。
- **優先度: P1**

#### S2 送出済みの訳を書き換えない。始めた発話は訳し切る

- **前提**: 本番の既定エンジンは realtime である(relay では固定、BYOK でも OpenAI キーがあれば realtime。`pipeline/simul/index.ts:32-42`)。S16 のテストが守っているのは、フォールバックの simul エンジンである。realtime 側の R22-1 は provider の性質で、手元では強制できない。
- **理想のテスト**
  - simul エンジンは純関数の性質テストで確かめる。
  - アプリ層は、一時的な切断で受信済みの PCM を abort しないこと、言語切替で「未送出だけ取り消し、確定済みは drain する」ことを SpeakController で確かめる。
- **既存のテスト**
  - 書き換えない
    - `appendOnly.test.ts:58`(100 seed の性質テスト)・:32
    - `simulCommit.test.ts:189`(committed が単調に伸び、差分の連結が committed に一致する)・:122
    - `incrementalTranslator.test.ts:195`
  - 訳し切る
    - `incrementalTranslator.test.ts:155`・:170
    - `simulCommit.test.ts:111`
    - `providerLifetimeAudit.test.ts:63`
    - `liveSimulRecovery.test.ts:49`(非致命のエラーではセッションを破棄しない)
  - `speakLanguageSwitch.test.ts:27` は呼び出しの順序だけを fake の依存で確かめる。`drainCommittedLiveForLanguageSwap` の本体は確かめていない。
- **判定: 一部カバー**(simul の純関数は強い。realtime のアプリ層は未カバー)
- **追加テスト案**(`watchdog.test.ts` の S8-10 describe)
  - 手順: `startLive()` の後に `sessions[0].emit({kind:'audio', pcm: Buffer.alloc(4800)})` を出し、player ができたところで `emit({kind:'error'})` を出す。
  - 期待値: `playbackPlayers[0].aborted === false` で、`phaseNow() === 'live'` であること。
- **優先度: P2**

#### S3 停止・障害で route・セッション・relay を残さない。OFF 後に自動再開しない

- **既存のテスト**
  - route を残さない
    - `speakRecovery.test.ts:1097`(残音をすぐ abort し、`routeOff` が解決してから idle を公開する)
    - `speakRecovery.test.ts:1144`(復元に失敗したら reject する。idle にはするが、成功の文言は出さない)
    - `speakTermination.test.ts:82`
    - ghost の T01・T25・T42
  - セッションを残さない
    - `speakRecovery.test.ts:1144`(`sessions[0].closed`)
    - `watchdog.test.ts:314`(停止で保留中の再接続を破棄する)
    - `speakRecovery.test.ts:1069`
  - relay を残さない
    - `meetingProcessingMode.test.ts:238`(経路の復元に失敗しても Listen へ格下げする)・:250・:285
    - `relay.test.ts:1106`・:1221
    - いずれも**明示 OFF の経路だけ**である。
  - OFF 後に再開しない
    - `meetingProcessingMode.test.ts:162`・:187・:217・:262・:333(意図の世代が失効し、遅れて届いた効果は0になる)
    - `speakLanguageSwitch.test.ts:62`
- **製品の穴の疑い(コードを読んで確認した。再現はしていない)**
  1. **OFF 後の自動再開**
     - 言語切替の再開 `resumeLive: async () => { await speak.startLive() }`(`AudioRuntime.ts:392`)は、同時通訳の意図を確かめない。
     - 本番の `clearResumeAuthorization: () => undefined`(`AudioRuntime.ts:1019`)は何もしないので、`SpeakLanguageSwitchBoundary.degrade()` が呼ばれない。
     - その結果、`swap()` が token を返した後、`resume(token)` までの間に利用者の OFF や AP-114 の停止が起きると、live が再び立ち上がる。
     - `meetingProcessingMode.test.ts` は `clearResumeAuthorization` が呼ばれることを確かめるが、本番の実装が空なので、守っている根拠にならない。
  2. **障害停止で relay の同時通訳 lane が残る**
     - live を失ったときの停止は `prepareListen` を通らない。idle のときの `relay?.setMode('listen')`(`AudioRuntime.ts:280`)は、`commercial/relay/coordinator.ts:339-343` の実装で mode を変えずに `false` を返すだけである。
     - Commercial では課金 lane が残りうる。
- **判定: 一部カバー**(明示 OFF は強い。障害停止での relay と、言語切替を経由した自動再開は未カバーで、穴の疑いがある)
- **追加テスト案**
  - 自動再開: 先に製品を直す必要がある(`resumeLive` で `simultaneousIntent.currentToken()` を確かめる、または `clearResumeAuthorization` から `switchBoundary.degrade('intent_off')` を呼ぶ)。直した後、`SpeakLanguageSwitchBoundary` に意図を問い合わせる口を注入し、「`swap()` が token を返す → `requestOff` → `resume(token)===false` で、`resumeLive` が呼ばれない」を単体で確かめる。
  - relay: live を失ったときの listener を `createLiveLostHandler(deps)` として切り出し(製品の変更)、`prepareListen` が呼ばれることを確かめる。
- **優先度: P1**

#### S4 成立後に続けられなくなったら(経路喪失・マイク取り込み枯渇・再接続枯渇)、意図 OFF → live 停止 → 復元 → 理由表示

原因と効果の対応(○=確かめている、△=一部だけ、×=確かめていない)

| 原因 \ 効果 | 意図 OFF | live 停止 | 経路の復元 | 理由の表示 |
|---|---|---|---|---|
| 経路の喪失(external_drift・lease_lost) | × | ○ `liveRouteFault.test.ts:41`(idle、`simulSessions[0].closed`) | △ `routeOff` の要求だけ(:50、fake)。Route 側は ghost の T57・T45・T50 で別々に確かめている | ○ 通知文(:51-53。成功の文言が出ないことも確かめる) / × スイッチの注釈 |
| マイク取り込みの枯渇 | △ `speakTermination.test.ts:128` はテスト側で用意した listener に `'live-input-lost'` が届くことだけ。発火源の VoiceAgent(1分に6回を超える再起動)は確かめていない | ○ `speakTermination.test.ts:128`・:148 | △ :145 の `routeOff` の要求だけ | × |
| 再接続の枯渇(3回連続) | × | ○ `watchdog.test.ts:290`、`liveReconnectNotice.test.ts:48`(idle だけ。セッションが閉じたことは確かめていない) | × | ○ 「3回連続」 / × 注釈 |

- 本番の配線は `AudioRuntime.ts:304-313` の `speak.setLiveLostListener(...)` である。この listener が意図 OFF → `stopLive` → 注釈 → off の公開を行うが、振る舞い・静的のどちらのテストも無い。単体テストは、テスト側で同じ listener を書いている。
- **判定: 一部カバー**(「live 停止」の列は3原因ともカバー。「意図 OFF」の列はすべて未カバー)
- **追加テスト案**
  1. `listenerを createLiveLostHandler({ intent, speak, publish, remember })` として切り出す(製品の変更)。fake の依存で「requestOff → stopLive({quiet:true}) → finally で remember(reason) と publish('off')」の順序を確かめる。切り出すまでは、`readCompositionRoot()` に対する静的ガードで順序を固定する。
  2. `liveReconnectNotice.test.ts`: `setLiveLostListener(lost)` を張り、音声を1チャンク受けた後にエラーを3回出す。次を確かめる:
     - `lost` が `'live-reconnect-exhausted'` で呼ばれる
     - `playbackPlayers[0].aborted`
     - `routeOff` が呼ばれる
     - `realtimeSessions.every(s => s.closed)`
  3. `speakTermination.test.ts:128` に、マイクの理由の通知文を確かめる1行を足す。
  4. `voiceAgent.test.ts`: fakeChild で `close` を7回起こす。`onInputLost('audio-feed-restart-exhausted')` がちょうど1回呼ばれ、その後は spawn しないことを確かめる。
- **優先度: P1**

#### S5 一時的な WS 切断は2秒間隔で再接続し、再接続中である旨を1回通知する

- **既存のテスト**(fake 層)
  - `watchdog.test.ts:290`(偽の時計で 2000ms 後に2本目・3本目が立ち、live を保つ)・:326(正常なイベントで失敗の計数が戻る)
  - `liveReconnectNotice.test.ts:48`・:71(エピソードの最初に1回だけ通知し、正常なイベントの後は新しいエピソードとして扱う)
  - `realtimeSpeech.test.ts:220`(heartbeat で沈黙した WS を検知する)
- **判定: カバー済み**。ただし「2秒より前には再接続しない」(間隔の下限)を確かめていない。
- **追加テスト案**: `watchdog.test.ts:290` の最初のエラーの後に、`advanceTimersByTimeAsync(1_999)` で `sessions` が1本のまま、さらに `(1)` 進めると2本になることを足す。
- **優先度**: 保証そのものは P1 だが、追加の作業は P2。

#### R 仮想マイク経路

#### R1 既定入力を変えるのは通訳区間だけ。既定出力・音量に触れない

- **既存のテスト**
  - 区間だけ
    - `helperProcesses.test.ts:152` の `it.each(bypassRules)`(**静的ガード**。`'set-default-input'` は `audioRoute/port.ts` だけに書ける)
    - idle で戻すこと: `speakRecovery.test.ts:290`・:329・:550・:564・:577、`speakTermination.test.ts:128`、ghost の T01
  - 既定出力: ghost の **T37(:426)は必ず成立してしまう**。
    - `Ghost.defaultOutput` は readonly である(`ghostAudioOs.ts:76`)。
    - ghost は未知のコマンドを log に残さずエラーで返す(`ghostAudioOs.ts:519` 付近)。
    - したがって `ghost.log` に `set-default-output` が載ることは起こりえない。
    - 本当に確かめているのは、実機の `audio-route-real.ts` の step 2(手動)だけである。
  - 音量: 確かめていない。
- **判定: 一部カバー**(区間は静的ガードと fake でカバー。出力と音量は実効的にカバーなし)
- **追加テスト案**
  - `bypassRules` に `{ pattern: /['"]set-default-output['"]/, allowedIn: [] }` と `{ pattern: /VolumeScalar|set-volume|set-output-volume/, allowedIn: [] }` を足す(現状の src には該当が無い)。
  - T37 を意味のあるテストにするため、`ghostExecFile` の最後の分岐で未知のコマンドを `ghost.log.push({kind:'set-issued', detail: args.join(' ')})` と記録してから拒否するよう変える。
- **優先度**: 入力側は P1、出力・音量は P2(該当するコード経路が今は無いので予防のガード)

#### R2 復元はクラッシュ・helper の死・アプリの死でも回収される(write-ahead journal、hold EOF、起動時の回収)

- **既存のテスト**
  - write-ahead
    - `audioRouteModel.test.ts:104`(BFS で到達できる全状態について RA-13・RA-14 を満たす。純関数)
    - ghost の T16(:294。journal を保存できなければ切り替えない)・T33/T34
  - helper の死: ghost の T45(lease_lost で fault、OFF で復元)
  - アプリの死・quit の失敗: ghost の T43(保持者が restoreUID へ戻す)・T44・T48・**T48b**(復元を確認しないまま dispose したら、保持者の EOF で戻す)・T54
  - 起動時の回収: ghost の T33/T34・T44・T53・T18・T17・T12・T35
  - 実 helper: `audioSetupHold.test.ts:76`・:90・:100・:112(driver のある端末だけで動く。この端末では実行された)。ただし EOF については「既定入力が NinjaMic でなければ戻さない」分岐しか見ていない。
- **判定: カバー済み(ghost 層)**。ただし次の3点は実機が要る。
  - Swift の `hold` が EOF のときに NinjaMic から restoreUID へ戻す本体を自動で動かすテストが無い。
  - `audio-route-real.ts` の step 5 は `route.dispose()` をするので、EOF による復元と、次回起動時の journal の回収を区別できない。
  - 起動時の回収の配線(`audioRoute()` の生成)と、終了時の復元(`index.ts` の `quitRestoreDefaultInput`)には静的ガードも無い。
- **追加テスト案**
  - `audioSetupHold.test.ts` の実 helper の describe に1件足す。前提は NinjaMic を既定入力にできる端末。
    - 手順: `hold` を起動して held を待ち、`audio-setup set-default-input <NinjaMic>` を実行してから、stdin を閉じる(release は送らない)。
    - 期待値: 2秒以内に `status.defaultInput` が restoreUID に戻っていること。
    - 端末の既定入力を変えるので `JIDO_REAL_ROUTE=1` のときだけ動かす。
  - `compositionRoot` の静的ガードとして、`index.ts` の終了処理が `quitRestoreDefaultInput()` を呼び、その中で `route.request({ kind: 'off'` と `disposeAudioRoute()` を呼ぶことを確かめる。
- **優先度: P1**

#### R3 経路ヘルス: 区間の開始時に「誰かが仮想マイクを読んでいるか」を確かめ、live の間は続ける。通知は状態が変わったときだけ

- **既存のテスト**(fake 層)
  - 開始時: `watchdog.test.ts:91`・:110・:121、`speakRecovery.test.ts:314`
  - live の間も続ける: `watchdog.test.ts:209`・:227・:243・:257
  - 変化したときだけ通知する: `watchdog.test.ts:138`・:153、`routeHealth.test.ts:9-37`、`speakTermination.test.ts:224`(今日追加の G-2。経路が一度回復した後、同じ理由で再び壊れたらもう一度知らせる)
  - 読み手の判定: `virtualMicReaders.test.ts:49`・:58・:64(execFile を偽物にして確かめる)
- **判定: カバー済み(fake 層)**。Swift の `input-readers` の実挙動(書き手だけなら0、読み手がいれば1)は実機が要る。REQUIREMENTS の V6 は「実デバイスの開閉による E2E は未実装」と明記している。
- **優先度: P2**

#### R4 Local 化(Boost OFF)は、既定入力の復元を確認できなければ Local を公開しない。重複した復元要求は合流させる

- **既存のテスト**
  - 復元を確認できなければ公開しない
    - `speakTermination.test.ts:61`(`stopForLocalMode` が reject する。fake)
    - `meetingProcessingMode.test.ts:147`(再 throw しつつ、cloud の停止は最後まで行い、成功は出さない)
    - `boost/property.test.ts:216` と `scenario/boostLifecycle.test.ts:259`(後始末が失敗したら retry_required。ただし cause は meeting_ended で、失敗元は provider であって経路ではない)
    - `processingState.test.ts:77`(表示が Local を名乗らない)
  - 合流: `speakTermination.test.ts:82`(stopLive と releaseAudioRoute を重ねても `routeOff` は1回で、どちらも resolve し、成功が superseded で潰れない)
- **判定: 一部カバー**(部品ごとには確かめているが、「Boost OFF(cause=user)× 経路の復元失敗」を通しで確かめるテストが無い)
- **追加テスト案**(`boost/exploreSpeakCore.test.ts`。本物の BoostRuntime と SpeakController に fakeRoute を組み合わせる)
  - 手順: `setMeetingProcessingMode('cloud')` → `startLive()` → `routeOff.mockRejectedValueOnce(new Error('audio_route_restore_unconfirmed'))` の順に進める。
  - 期待値:
    - `setMeetingProcessingMode('local')` が reject すること
    - `processingSnapshot()` が `{kind:'boost_leaving', cleanup:'retry_required', cause:'user'}` であること
    - `phaseNow()==='idle'` であること
  - 再試行すると `processingSnapshot().kind === 'local'` になること。
- **優先度: P1**

#### G 言語・M 議事録

#### M1 ライブ議事録は確定原文だけを入力。失敗は議題と分離し、再試行できる

- **理想のテスト**: fake LLM を与えた生成器で、次を確かめる。
  - 入力 evidence が確定原文だけであること(partial・訳・生成済みの文を含まない)
  - 失敗した chunk が原文のまま「生成できなかった」として議題と分離されること
  - 新着があったとき、失敗した部分だけを再試行すること
- **既存のテスト**(fake LLM)
  - `liveMinutesCoverage.test.ts:75`(生成済みの文を入力に戻さない)・:105(遅れて来た訳を入力にしない)・:182(失敗した chunk を原文で残し、そこだけ再試行する)・:204(原文が訂正されたら結果を捨てる)
  - `liveMinutesUsability.test.ts:33`・:62(失敗を議題と分離する)
  - `minutesPanel.test.tsx:32`
  - `listenMinutesLane.test.ts:136`
- **判定: カバー済み**(生成器の単位)。「partial を除外する」ことは構造で保証されているだけで、明示のテストは無い。
- **追加テスト案**: `liveMinutesCoverage.test.ts` に `isFinal:false` の segment を1件足し、evidence の本文が確定原文だけであることを確かめる。
- **優先度: P2**

#### M2 停止後の詳細議事録は必ず終端する(未完了のまま残らない)

- **理想のテスト**: LLM がまったく応答しない状態で停止後の生成を始め、全体の期限の後に「生成失敗/未完了」として終わり、履歴に未完了の印が残ることを確かめる。端末内・cloud の両方で確かめる。
- **既存のテスト**
  - `minutesDeadline.test.ts:66`・:84・:110(端末内 LLM の経路が300秒で終わり、部分要約を保つ)
  - `minutesRepairSourceLanguage.test.ts:144`・:157(AP-105 の回帰)
  - `minutesRepairSourceLanguage.test.ts:171`(実 NLLanguageRecognizer。darwin で Swift をコンパイルして動かす)
  - `recordingOptIn.test.ts:333`
  - 手動の手順: `scripts/e2e/minutes-finalization-replay.ts`、`JIDO_PERF_WAIT_MINUTES=1 scripts/e2e/meeting-performance.ts`
- **製品の穴(確認済み)**
  - `MinutesGenerator.generateRaw`(`pipeline/minutes/MinutesGenerator.ts:50-52`)は、`!this.llm.local` のとき期限なしで `generateStructured` を呼ぶ。
  - Personal の BYOK は OpenAI SDK の既定(10分の timeout に再試行2回)に依存するので、cloud 経路には全体の期限が無い。
- **判定: 一部カバー**(端末内はカバー、cloud は未カバー)
- **追加テスト案**(**現状では失敗する見込み**。`minutesDeadline.test.ts`)
  - 準備: `llm = {local:false, client:{chat:{completions:{create: () => new Promise(() => {})}}}}` で `new MinutesGenerator(llm).generate(...)` を始める。
  - 期待値: `advanceTimersByTimeAsync(300_001)` の後に完了していること。
- **優先度: P2**(ただし、議事録が「生成中」のまま残る不具合は AP-105 で実際に起きた)

#### G1 言語の選択は8言語(8言語以外・auto を認識器へ渡さない)。言語名で分岐を書かない

- **理想のテスト**
  - 入口: `createListenStt` の入口で、primary が8言語以外・auto なら拒否し、secondary がそれらなら外すことを確かめる。
  - pipeline: どの経路でも provider に渡る値が8言語の wire ID であることを確かめる(L6 と同じ)。
  - 言語名の分岐は静的検査で防ぐ。
- **既存のテスト**
  - `appleOnlyPolicy.test.ts:10`(選択できるのが正確に8言語であること)
  - `appleOnlyPolicy.test.ts:15`(vi・id・hi・ar・auto を認識器の起動前に拒否する。helper は mock で、入口は実物)
  - `coreLanguages.test.ts:26`
  - `languagePreferencesRace.test.ts:78`
  - secondary を外すことを確かめるテストは無い。
  - 「言語名で分岐を書かない」ための静的検査も無い。`src` には `=== 'ja'` などが約25か所ある。例: `pipeline/translate/provisional.ts:72`、`shared/segmentMerge.ts:99`、`pipeline/stt/dualLocale.ts:62`、`pipeline/profile/inject.ts:26`、`shared/minutesLanguage.ts:15`、`shared/boostSttPolicy.ts:6`、`listen.ts:2797`・:3099(`auto` なら `'en'`)。
- **逆向きのテスト**: `listenThread.test.ts:622`(`auto`)と :610(`vi`)は、ListenPipeline から provider へ8言語以外が渡ることを期待値にしている。本番は入口の拒否で守られているが、`listenSttMock` がその拒否を迂回している(L6 を参照)。
- **判定: 一部カバー**(入口はカバー、pipeline 境界と静的規約は未カバー)
- **追加テスト案**
  - `appleOnlyPolicy.test.ts` に `it.each(['vi','auto'])` を足す。`start({language:'ja', secondaryLanguage})` の後、`appleStart.mock.calls[0][0].secondaryLanguage` が undefined であることを確かめる。
  - 新しい静的検査 `tests/languageLiteralLint.test.ts`: `src/**/*.ts(x)` を正規表現 `(===|!==)\s*'(ja|en|zh(-Hans)?|ko|es|fr|de|pt(-BR)?)'` と `case '<lang>':` で走査する。許可一覧(言語表のモジュールと、ファイルごとの現在の件数)との差分があれば落とす。書体・約物の性質のように表へ移すべきものは、移した分だけ許可一覧を減らす。
- **優先度: P1**(認識器の入口)。静的検査は P2。

### 横断の指摘: 要件と逆を固定している・空振りしている・撤去済みの挙動を検査しているテスト

#### A. 要件と逆の期待を固定しているもの

1. **`tests/boost/derive.test.ts:11-14` と `tests/boost/property.test.ts:12-15` の lane 準備判定が、現行の製品と逆になっている**
   - 両テストが注入している判定: `laneReadiness = (lanes) => ({ stt: lanes.remoteStt === 'cloud' && lanes.myStt === 'cloud', … })`
   - 本番の判定: `BoostRuntime.laneReadiness`(`src/main/runtime/BoostRuntime.ts:105-111`)は `boostCoreLanesReady` を使う。選択できる8言語では、STT lane が **local** のときに ready になる(L16)。
   - このため derive.test の行「入場・active・session ready だが lane が local(必須 lane commit 前) → boost_starting」は、本番では起きない前提を固定している。
   - 対策: 本番の `laneReadiness` を export して注入するか、fixture の CLOUD を `{remoteStt:'local', myStt:'local', minutes:'cloud'}` に直す。
2. **`tests/boostSttPolicy.test.ts:6-8,12` と `tests/appleOnlyPolicy.test.ts:39` が、STT の cloud 分岐を期待値にしている**
   - 例: `boostSttLanes({meetingLanguage:'auto'})` → `remoteStt:'cloud'`、`hi` → `cloud`。
   - ソースのコメントによれば、この分岐は選択できない過去の ID でしか通らない。それでも G1・L16 に反する経路を期待値にしている。
   - 対策: 分岐を消すか、「到達しない(throw)」を期待値にする。
3. **`auto` と8言語外の値を、ListenPipeline から provider へ渡すことを期待値にしているテスト**
   - 該当: `tests/listenThread.test.ts:637-638`(`expect(listenSessions[2].opts.language).toBe('auto')`)、:610(`vi`)、:675(`auto` の相手言語)。
   - PRINCIPLES CORE-5 の前提は「`otherLanguage=null` のとき相手chは自分言語で認識し、`auto` は使わない」であり、本物の `createListenStt` は `auto` を拒否する。
   - それでも通るのは、`tests/helpers/listenSttMock.ts` が locale を検査しないからである。
   - 結果として、`listen.ts` に残った `'auto'` 分岐(1836・1887・2242・2685・2724・2797・3099)が生き続けている。
   - `meetingLang:'auto'` を使うテストは全部で10件ある(`startWithoutTranslation.test.ts:180/195/223`、`languageController`、`debugServer`、`settingsStore`、`languageProfile` など)。多くは本来の目的には無関係な入力なので、`en` などに替えれば済む。
4. **`tests/speakPlayback.test.ts:168`「sink解決待ちqueueは有限で、上限超過chunkをeffect0+明示的undeliveredにする」**: 意図(未確定のデータを有界に保つ)は正しい。しかし、Realtime の確定後にまとめて投入する処理と組み合わさると、30秒を超える訳を切る(C2・C9 の欠陥)。
5. **`tests/speakRecovery.test.ts:279`(経路 ON が失敗しても commitText は続行する)と `tests/publicStatusNotice.test.ts:31-32`**: 経路の失敗時の扱いはオーナーの裁定事項である。現在の文言「通訳を開始できません」は、実際の挙動(続行)と逆になっている(C1)。
6. **`tests/transcriptTimeline.test.ts:51`**: 後から確定した行が既存の確定行の**上に**入ること(`['a','c','b']`)を期待している。S1-13(v2)①「確定済みの行の上に後から割り込まない」と字義上ぶつかるので、オーナーの裁定が要る(L8)。
7. **`tests/listenThread.test.ts:947`**: remote が来る前に、bleed が me として store に入っていることを期待している。S58-2 はこの途中状態を許しているが、R27-5 を途中状態まで含めて読むなら逆になる(L12。オーナー確認)。

#### B. 空振り・誤って緑になるもの(保証が壊れても落ちない)

1. **`tests/audioRouteGhost.test.ts:426` T37「どのシナリオでも既定出力を変えない」**: `Ghost.defaultOutput` は readonly で、ghost は未知のコマンドを log に残さずエラーにする。そのため、このテストは必ず成立する(R1)。
2. **`tests/audioRouteGhost.test.ts:390` T29**: コメントには「予算(既定5)」とあるが、`newRoute()` は `maxDriftSets` を渡さないので、予算は0になる。本番の値(`audioRoute/runtime.ts:63` の 5)は検査していない。有限の予算を実際に検査しているのは T57(`newRoute(2)`)である。
3. **`tests/listenGate.test.ts:252` の `includes('取りこぼしました') === false`**: `toPublicStatusNotice` がこの文言を `system-check-failed` に写してしまうので、どんな場合でも成立する(L5)。同じファイルの :91・:118・:180 にある `includes('自動復帰しました(取込停止')` は半角の括弧で探しているが、公開される文は全角なので一致しない。ただしこれらの test では `sendAudio` の検査が本体になっているので、実害は小さい。
4. **`tests/languageSettingsV2.test.tsx:267`**: 「開始」ボタンはテストが自前で描いた `<button>` なので、disabled でないことの検査は空振りしている(L11)。
5. **`tests/reviewFinalReplacement.test.ts:24`**: `join('')` に含まれるかしか見ていないので、連結しても通る。名前の "merged into its predecessor" も、撤去済みの final 結合を前提にしている(L7)。
6. **`tests/speakRecovery.test.ts:135`**: outcome=undelivered を確かめて通るが、利用者に見える「未送出」の注記が無いことは検出できない(C7)。
7. **`tests/speakRecovery.test.ts:939`**: 名前の「relayをListenへ戻す」は確かめていない。本番の `setMode('listen')` は何もしない(S3)。
8. **`tests/meetingProcessingMode.test.ts` の `clearResumeAuthorization` の検査**: 本番の実装は空の関数(`AudioRuntime.ts:1019`)なので、守っている根拠にならない(S3)。
9. **`tests/listenSessionBoundary.test.ts:171`**: 名前「S43-3(v2): …再開した同じノートには届き…」の前半を確かめていない(L14)。

#### C. 撤去済み・製品の経路外の挙動を検査しているもの

1. **`tests/headerPerformanceMode.test.tsx:237`**: `stt_forced_local` の UI(「クラウド文字起こしをこの会議では停止しました」)を検査している。`src/main` にはこの状態を作るコードが無い(cloud STT は撤去済み)。
2. **`tests/scenario/boostLifecycle.test.ts:81-124` の FakeListen**: 処理モードを切り替えると `sttReady=false` になり、例外も投げる。これは STT を張り直す旧モデルである。本物の `applyProcessingModeChange` は例外を投げず、STT にも触れない。R8(:259)と AP-97(:294)、`boostDifferential.test.ts` がこの fake に依存している。
3. **`tests/appleSpeech.test.ts:20`「auto, unsupported, unknown, and supported-but-not-installed all keep Whisper available」**: `decideLocalSttEngine` の Whisper への退避を期待値にしている。この関数を使っているのは `scripts/experiments/lang12-pair-probe.ts` だけである。
4. **`experimental/whisper/**` を対象にしたテスト**: `whisperClient`・`serverPool`・`inferenceScheduler`・`streamingSession`・`localWhisperPreparation`・`futureWhisperLifetime`・`whisperModelDownload`・`whisperReleaseAssets` が通常のスイートに入っている。製品の経路の外にあるコードを検査しているのに S1-5・S32-5 などの仕様IDを持つので、SPECS のテスト欄から「覆われている」と誤読されうる。`tests/transcriptAssembler.test.ts` も同じ構造で、`experimental/cloud-stt` を対象にしている(SPECS の S3-8・S32-1 の検証列に残っている)。
5. **実機 E2E の前提が撤去済みの Whisper に依存している(重要)**
   - `npm run test:e2e` の本体 `scripts/e2e/run.ts:20,106-108` は、`data/models/ggml-large-v3-turbo.bin` が無いと preflight で止まる。
   - ところが `npm run setup:models`(`scripts/download-models.sh`)はこのモデルを取得しない。
   - この端末には過去のファイルが残っているので動くが、新しい端末では、V1/V2/V5/V8/V11 の必須ゲートが前提の段階で失敗する。
   - `consecutive.ts:96`・`mic-real.ts:47`・`soak.ts:45` も同じ前提を持つ。
   - このほか、`language-v2-le2e05-16.ts` は `JIDO_STT_ENGINE=localWhisper` を前提にしている。`start-button-real.ts:63` は other=null を localWhisper のときだけ使う。`vmic-bench.ts` は外部評価に whisper.cpp を使う。
6. **撤去済みモジュールの mock**: `meetingStopBoundary.test.ts:25` と `standaloneSpeechIndependentReview.test.ts:45` の `vi.mock('../src/main/speak/audioRoute')`(このファイルは既に無い)、`helpers/audioSetupMock.ts` の `interpreterOn/Off` が残っている。実害は無い。
7. **`tests/scenario/boostDifferential.test.ts`**: 旧 BillingRuntime(テスト専用の `legacyProcessingTransitions.ts`)と新しい reconciler の状態列の一致を検査している。旧実装の誤りも「一致すべき期待値」になる。

#### D. 並行作業の注意(観測事実)

この調査の間に、別セッションが `speakTermination.test.ts` へ G-2・D-9・S-A6 を追記して commit した(1dde84e・b44f9cb・aa8db02)。S-A6(Boost の逐次通訳で拒否応答を送話しない)は、作業ツリー上で一度赤くなり、その後の修正 commit で緑になった。つまり C3 の Realtime 拒否の穴は実在し、今日塞がれた。本表の行番号は HEAD `e9ef7b7` の値である。

### 総括表

優先度の定義: P1 = 保証が壊れたとき、音声を失う・既定入力が戻らない・通訳が固着する、のいずれかが起きるもの。P2 = それ以外。

| 要件 | 判定 | 実機が要る部分 | 新しいテスト案 | 優先度 |
|---|---|---|---|---|
| L1 Start の gate | 一部カバー(書込プローブ失敗での拒否、仮想マイクを gate にしないこと、言語設定の退避は未カバー。Boost を選んだ Start で tap が待たされる) | V14 start-real | あり(`startCriticalGate`、`preferencesToListenOptions` の純関数、Boost の待ちを外すガード) | P1 |
| L2 相手ch をロスレスで | 一部カバー(交換経路と死亡経路は byte 一致、平常経路の完全一致とタップの配線は未カバー) | タップの配線は V11 / V14 | あり | P1 |
| L3 自分ch / AEC / 録音同意 | 一部カバー(部品は厚い、合成の順序は0) | V9 mic-real | あり(静的ガード) | P1 |
| L4 STT 失敗と再試行 | 一部カバー(remote はほぼ網羅、me の再投入と録音継続は未カバー) | ― | あり | P1 |
| L5 溢れの通知 | **カバーなし(製品の欠陥 #1)** | ― | あり(現状では失敗する) | P2 |
| L6 locale / volatile | 一部カバー(入口はカバー、pipeline 境界に**逆向きのテスト**がある) | ― | あり(mock に locale 契約を入れる) | P2 |
| L7 final の扱い | 一部カバー(訂正前の旧訳の遅着、撤回後の保存を未検査) | ― | あり | P2 |
| L8 表示の順 | ③④はカバー、**①②は実質カバーなし**(v1 の比較器でも通る)。オーナーの裁定が要る | ― | あり | P2 |
| L9 翻訳の失敗と再試行 | 一部カバー(同じ lane と「訳文のみ」が弱い) | ― | あり | P2 |
| L10 言語のライブ切替 | 一部カバー((a)(c) はカバー、(b) meeting ID の継続はカバーなし、LE2E-09 は fail のまま) | LE2E-09(未実装) | あり | P1 |
| L11 other=null | 一部カバー(拒否側はカバー、null→自分言語の写像はカバーなし) | ― | あり | P2(P1 候補) |
| L12 bleed | 一部カバー(最終状態はカバー、double-talk の通しと途中状態は未カバー) | V17 gate:local-corpus | あり | P2 |
| L13 停止の終端 | 一部カバー(翻訳排水の timeout と派生物の回数が未カバー。**新しいノートを完了扱いにする穴 #5**) | ― | あり | P1 |
| L14 ノート | 一部カバー(境界の音声の帰属をオーナーが裁定する必要がある) | ― | あり | P2 |
| L15 繰り返しによるリーク | **カバーなし** | 実機の繰り返し手順も無い | あり(scratch で通ることを確認済み) | P2 |
| L16 処理モードの切替 | 一部カバー(実際の切替経路と、議事録だけを保留することが未カバー) | ― | あり | P1 |
| L17 並走言語 | 一部カバー(規則は強い、pipeline と close 時の flush が未カバー) | ― | あり | P2 |
| C1 PTT の経路 ON | 一部カバー(生声が乗らないことの実測と、経路失敗時の挙動が未カバー。**#8**) | standalone E2E に RMS≈0 を足す | あり | P1 |
| C2 録音中は流さない・順に送出 | 一部カバー(**30秒超で切り詰める欠陥 #2**) | ― | あり(現状では失敗する) | P1 |
| C3 失敗時は自動送話しない | 一部カバー(段階パイプラインは強い、**Realtime の error と空応答は欠陥 #3**) | ― | あり(現状では失敗する) | P1 |
| C4 自分のマイクだけ | 一部カバー(統合での言語ゲートが無い) | V3 の割り込み(記述と実装がずれている) | あり | P2 |
| C5 完了で idle・復元 | カバー済み(TTS の「drained の前は戻さない」だけ未検査) | ― | あり(1行) | P1 |
| C6 どの終端でも idle・復元 | 一部カバー(会議停止・watchdog・確定後の排水・再生中・アプリ終了の行と列が薄い) | アプリ終了は実機 | あり(行列テスト、静的ガード) | P1 |
| C7 送達確認 | 一部カバー(**未送出の注記が付かない欠陥 #4**。ハーネスが onPosition を送達補正につないでいない) | ― | あり(現状では失敗する) | P2 |
| C8 再生位置のハイライト | 一部カバー(ローカル TTS レーンは未実装) | ― | あり | P2 |
| C9 長い訳を切らない | 一部カバー(TTS レーンは正しいがテストが無い、Realtime は欠陥 #2、D-10 の配線は未検査) | virtualMic.e2e の35秒バースト | あり | P1 |
| C10 準備中の終了要求 | カバー済み(stream レーン) | ― | なし(C2 の修正時に上限の境界を足す) | P1 |
| S1 同時通訳の開始条件 | 一部カバー(main 側での Local 拒否と Speak×Route の接続が未カバー) | audio-route-real step 2・3 | あり | P1 |
| S2 送出済みの訳を書き換えない | 一部カバー(simul の純関数は強い、realtime のアプリ層は未カバー) | ― | あり | P2 |
| S3 残さない・自動で再開しない | 一部カバー(明示 OFF は強い。**自動再開 #9 と relay #10 の疑い**) | ― | あり(製品の修正が先) | P1 |
| S4 成立後の喪失 | 一部カバー(「live 停止」の列は3原因ともカバー、「意図 OFF」の列はすべてカバーなし) | ― | あり | P1 |
| S5 WS の再接続 | カバー済み(間隔の下限だけ未検査) | ― | あり(小) | P1 |
| R1 区間だけ・出力と音量に触れない | 一部カバー(入力は静的ガードと fake、**出力の T37 は空振り**、音量は検査なし) | audio-route-real step 2 | あり | P1 |
| R2 クラッシュからの復元 | カバー済み(ghost 層) | Swift の hold の EOF 本体、起動時回収の配線 | あり(実機 helper と静的ガード) | P1 |
| R3 経路ヘルス | カバー済み(fake 層) | `input-readers` の実挙動(V6 は未実装) | なし(実機手順の整備だけ) | P2 |
| R4 Local 化での復元確認・合流 | 一部カバー(cause=user × 経路の復元失敗を通しで確かめるテストが無い) | ― | あり | P1 |
| G1 8言語・言語名で分岐しない | 一部カバー(入口はカバー、pipeline 境界に逆向きのテスト、静的な規約は無い) | ― | あり(secondary の除外、言語リテラルの lint) | P1 |
| M1 ライブ議事録の入力 | カバー済み(生成器の単位) | ― | あり(小) | P2 |
| M2 詳細議事録の終端 | 一部カバー(**cloud 経路に期限が無い #6**) | minutes-finalization-replay(手動) | あり(現状では失敗する見込み) | P2 |

集計(39件): カバー済み 6(C5・C10・S5・R2・R3・M1。R2 と R3 は実機が要る部分を残す)、一部カバー 31、カバーなし 2(L5・L15)。「現状では失敗する」テスト案が付いている(=製品の欠陥を示す)のは L5・L13(新しいノート)・C2・C3・C7・C9(Realtime)・M2。
