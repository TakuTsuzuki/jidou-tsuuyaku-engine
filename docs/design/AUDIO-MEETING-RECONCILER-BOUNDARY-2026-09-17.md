---
id: engine/audio-meeting-reconciler-boundary
type: design
status: draft
tags: [audio, simul, consecutive, e2e]
updated: 2026-09-17
---

# 音声経路(speak/live/audioRoute)と会議ライフサイクルを調停器形へ切るための境界分析

> **役割**: Boost で実装した「事実 → 純関数で導出 → 調停ループが差分効果を発行」([BOOST-RECONCILER](BOOST-RECONCILER-2026-09-17.md))と、その網羅探索器 `scripts/lib/boostExplorer.ts` を、**逐次/同時通訳の音声経路**と**会議ライフサイクル(開始・停止・ノート再開・idle 判定)**にも当てるための前段分析。
> 現状の状態と遷移をコードから棚卸しし、command / fact / effect の境界を切り、不変条件の候補と移行段階を出す。**src/ は変えていない**(分析のみ)。
> **更新条件**: 対象コードの状態・遷移・timer・port が変わったとき、または移行の段が進んだとき。
> **読み方**: §0 の一文と §1 の 2 枚の図で全体、§3〜§4 が所見(「終端を誰も持たない待ち」)、§5 が移行案、§6 が今日足せる検査。行番号は 2026-09-17 時点の master(`cc2aaaf`)。読めなかった箇所は「未確認」と書く。

## 0. 一文で

音声経路と会議ライフサイクルは、Boost と違って**5 つの独立した小さな状態機械**(Speak phase・AudioRoute・SpeakPlayback・MeetingRuntimeCoordinator・MeetingIdleGuard)が callback と `void` 呼び出しで縫い合わされており、
状態機械そのものは各々よく守られている(watchdog・desired-state 直列キュー・FIFO・epoch)が、**それらをまたぐ効果の失敗・枯渇が「事実」として戻らない継ぎ目が 8 クラス**ある。調停器形へ切る本質は「機械を作り直す」ことではなく、この継ぎ目を**事実の型**にして一つの導出へ流し込むことである。

## 1. 現状の棚卸し(コードから導出)

### 1.1 speak / live 経路

公開状態は `SpeakState.phase ∈ {idle, recording, translating, speaking, live}`(`src/shared/speakMachine.ts:4`、正本 `src/main/speak.ts:75`)。図には**公開されない隠れ状態**を破線名で足した: `preparing`(`startRequest.preparing`、`speak.ts:96,331`)、`live_reconnecting`(phase は live のまま `rt=null`/`simul=null`、`speak/live.ts:304-305,332`)、`draining_for_swap`(`liveLanguageDrainResolver`、`speak.ts:77,893-900`)。

```mermaid
stateDiagram-v2
  [*] --> idle
  idle --> preparing : PTT/ボタン/手入力(speak.ts:322-326,757-767) / 同時通訳ON(startLive speak.ts:564-575)
  preparing --> idle : 15s期限・取消・拒否・route失敗(speak.ts:363-379,389; consecutive.ts:243-248; speak.ts:650-653)
  preparing --> recording : STT起動 or RTセッション生成(consecutive.ts:240 / 368)
  preparing --> live : 経路確立+session生成(speak.ts:645-659)
  recording --> translating : 確定タップ・ローカルlane(consecutive.ts:438-444)
  recording --> speaking : 確定タップ・realtime lane(consecutive.ts:375-378)
  recording --> idle : barge-in/STTエラー/watchdog 120s(speak.ts:846; consecutive.ts:232; speak.ts:1151-1155)
  translating --> speaking : 訳文確定→TTS(consecutive.ts:592-604)
  translating --> idle : 空原文/翻訳失敗/watchdog 30s(consecutive.ts:480,536; speak.ts:1149)
  speaking --> idle : 再生排水 onPlaybackDone(speak.ts:782-798) / 空WAV(consecutive.ts:612) / TTS例外(:639) / 送出0(:428) / barge-in / watchdog(尺+5s or 30s)
  live --> live : outputTranscriptで text 更新(live.ts:203,286) / simul→realtime片道縮退(live.ts:240-246)
  live --> live_reconnecting : WS/simul fatal → rt=null, VoiceAgent停止, 2s timer(live.ts:302-309,229-236,332)
  live_reconnecting --> live : createSession成功(live.ts:334-336)
  live_reconnecting --> idle : 3連続失敗(live.ts:313-318)
  live --> draining_for_swap : 言語切替(speak.ts:877-900; languageSwitch.ts:75-82)
  draining_for_swap --> idle : 排水完了(speak.ts:792-797) / 他経路のidle遷移(AP-94 speak.ts:1085-1089)
  live --> idle : 明示OFF stopLive(speak.ts:684-714) / cancel / 会議停止 stopForMeetingEnd(speak.ts:527) / Local化 stopForLocalMode(speak.ts:722) / quit(index.ts:155)
```

図に描けない事実(=設計の沈黙)を先に書く:

- **`preparing` は状態機械の外にある**。`phase===idle` のまま relay.setMode → 経路切替 → LLM → デバイス解決 → STT 起動を `await` する(`consecutive.ts:179-200`、`speak.ts:581-645`)。取消は `AbortController` の token 比較(`ownsStart`, `speak.ts:341-343`)で行い、renderer には見えない。逐次側だけ 15 秒期限がある(`speak.ts:135,363-368`)。live 側には期限が無い(§3 の E)。
- **live に watchdog は無い**(`speakMachine.ts:27`)。live の終端は明示 OFF・3 連続失敗・会議停止・Local 化・quit だけ。
- **idle 遷移が 5 つの副作用を持つ**(`speak.ts:1059-1099`): 経路復元(fire-and-forget、`:1091`)、流量監視停止、watchdog 解除、drain resolver 解放、`onPhase` → `listen.setSpeakPhase` / `mic.setPhase` / `applyPendingProcessingMode()`(Boost 調停器 kick)/ `void relay.setMode('listen')`(`AudioRuntime.ts:275-282`)。

speak 経路の下にある 2 つの独立機械(図にせず表で):

| 機械 | 状態 | 遷移の所有 | 上限 |
|---|---|---|---|
| `AudioRouteManager`(`speak/audioRoute.ts`) | `desired ∈ {real,vmic}` × `current ∈ {real,vmic,unknown}` × drift timer(`:26-28,39`) | `enter/exit/releaseAll` が desired を宣言し、単一 Promise チェーン `apply` が差分だけ実行(`:82-155`)。失敗・timeout は `unknown` → 次回 `isVmicNow` で再同期(`:157-164`)。timeout した ON の遅延完了は OFF で補償(`:130-135`) | 1 操作 5s(`:52`)。drift 監視 2s × 最大 5 回(`:53-54,179-195`) |
| `SpeakPlayback`(`speak/playback.ts`) | stream lane: `streamActive/resolving/stream/pending/notifyOnDrained/endAfterFlush/retryTimer`(`:94-103`)。TTS lane: `tts/ttsGeneration/ttsCompleted`(`:121-123`) | `pushStreamChunk`(`:131`)/`endStream(abort)`(`:170`)/`playTts`(`:221`)/`abortAll`(`:214`)。完了は helper の `onDrained`/`onExit` → `publishTerminal` → `onStreamDrained`/`onTtsDone`(`:453-487,530-549,563-624`) | sink 再解決 1s 周期・上限なし(`:489-495`)。保留 30s 分(`:31`) |

これはすでに desired-state 方式で、**Boost 調停器の「効果 port」としてそのまま使える**(§5)。

### 1.2 会議ライフサイクル

正本は `MeetingRuntimeCoordinator.MeetingState`(`src/main/runtime/MeetingRuntimeCoordinator.ts:5-14`)。開始の段階(権限→準備→Listen→tap)は `startRecordingCore`(`src/main/audio/startRecordingCore.ts:25-43`)が順序を持ち、idle 判定は `MeetingIdleGuard`(`src/shared/meetingIdle.ts:8-13`)が `Active` の上に重なる。

```mermaid
stateDiagram-v2
  [*] --> Stopped
  Stopped --> Starting : LISTEN_START(AudioRuntime.ts:614-618) / 開始失敗はrollback(:706-711)
  Starting --> Stopped : 権限拒否(:626-632) / listen.start失敗(:688-692) / tap失敗 rollback(:699-711; runtimeAudioGate.ts:41-80)
  Starting --> Active : prepareMeeting→activate(:633-684; MeetingRuntimeCoordinator.ts:190-210)→listen.start(:687)→tap ok
  Active --> Sealing : LISTEN_STOP(:750-757) / idle自動停止(:813-818) / quit(index.ts:162) / reset(MeetingRuntimeCoordinator.ts:161-171)
  Sealing --> Draining : abortNonessential=speak.stopForMeetingEnd 5s(:643; speak.ts:527) → quiesceSources=tap.stop(:644)
  Draining --> Finalizing : drainData=listen.stop+relay.stopMeeting(:645-681; listen.ts:1162-1271)
  Finalizing --> Invalidating : finalizeArtifacts(:682; MeetingRuntimeCoordinator.ts:246-251)
  Invalidating --> Releasing : epochs.invalidate(:251)
  Releasing --> Stopped : release ok → active=null(:253-263)
  Releasing --> Failed : abort/quiesce/drain/release のいずれか失敗 → generation保持=hasPendingCleanup(:34,88-90,261)
  Failed --> Sealing : 停止の再試行(LISTEN_STOP / 開始ボタン→停止再試行 AP-94)(:141-159; listen.ts:1290-1300)
  Failed --> Stopped : 再試行で cleanup 全段成功(:259-263)
  state Active {
    [*] --> monitoring
    monitoring --> warning : 入力RMS無音が quietMs=5分(meetingIdle.ts:44-47; config.ts:31-33)
    warning --> monitoring : 音声/継続/復帰/speak busy(meetingIdle.ts:38-42; MeetingIdleController.ts:37-41)
    warning --> stopping : warningMs=3分経過 or 今すぐ終了(meetingIdle.ts:74-78,87-89)
    stopping --> idle_failed : stopListening後に meetingInputStopped()=false(AudioRuntime.ts:813-818; MeetingIdleController.ts:68-71)
    idle_failed --> stopping : 利用者の再試行(meetingIdle.ts:74-78)
    stopping --> [*] : 停止完了(meetingIdle.ts:91-94)
  }
```

補助的な状態(図に載せない):

- **Listen の run/ノート**(S72): `status.listening`(`listen.ts:1138-1142` → true、`:1170` → false)、`hasOpenNote()`(`:748`)。開始は「開いているノートがあれば再開」(`:1061-1063`)、停止は `suspendMeetingLog`(閉じない、`:1238`)、単独発話が開いたノートだけ停止で閉じる(`:1223,1234-1236`)。閉じるのは「新しいノート」(`:940-982`)と quit(`:753`; `index.ts:169`)。
- **standalone speech**(会議なしの逐次通訳): `listen.standaloneSpeech`(`:996-1010`)と `AudioRuntime.standaloneSpeechStop/Transition`(`:581-612`)。開始・reset は先に `stopStandaloneSpeech()` を待つ(`:622,630,782`)。
- **provider close の保留** `pendingProviderCloses`(`listen.ts:1182-1183`)は停止の再試行で `retryProviderCloses`(`:1290-1300`)。
- **tap の内側**: `CaptureTapLifecycle`(handle/generation、`runtimeAudioGate.ts:25-93`)と、helper 自身の再起動(6 回/分、超えると 30s backoff の storm、`pipeline/capture/systemTap.ts:199-220`)、相手 ch 無音 3 窓 × 60s ごとの張り替え最大 2 回(`listen.ts:1698-1718`; `AudioRuntime.ts:175-184`)。
- **mic 取込**: `MicSessionController` の desired = `myMicCaptureActive(listening, phase)`(`shared/micRouting.ts:177-179`)、`sync()`(`audio/micSession.ts:150-166`)。live 中は取込しない(VoiceAgent が直取込)。

未確認: `UiIpcRegistry` 側の LISTEN_START→停止再試行の振り分け(AP-94 で追加されたと ANTIPATTERNS に記載。本分析では renderer/UiIpcRegistry を読んでいない)。

## 2. 外部から届く事実(fact)とその書き手

「事実」= 状態機械が自分では作れず、外から届いて初めて分かる値。**同期/非同期**と**上限の有無**を書く。上限なしは §3 の候補。

| # | 事実 | 書き手(file:line) | 届き方 | 上限 |
|---|---|---|---|---|
| F1 | 仮想マイク経路の確立(実マイク名つき)/失敗理由 | `AudioRouteManager.enter` → `ops.on()`=`interpreterOn`(`audioRoute.ts:58-66,106-121`; `audioSetup.ts:397-411`; 実行権 `helperProcesses.ts:440-471`) | 非同期(Promise 戻り値) | 5s/操作(`audioRoute.ts:52`)。実デバイス照合 `isVmicNow` で確定(`:111-121`) |
| F2 | 経路の喪失(BT/他アプリが既定入力を奪い返す) | drift timer `verified()`(`audioRoute.ts:179-195`) | 非同期 timer(2s) | 再適用 5 回で**打ち切り→メッセージのみ**(`:183-190`)。§3-B |
| F3 | 経路復元の失敗 | `apply` の off 失敗 → `current='unknown'`、`onDriftMessage`、`throw audio_route_restore_unconfirmed`(`audioRoute.ts:143-152`) | 非同期。呼び手が `await` していれば例外 | idle 遷移の `exitInterpreterRoute` は `void`(`speak.ts:514-518,1091`)。§3-A |
| F4 | AI 音声の再生完了(排水)・異常終了・送出不能 | pcmPlayer `onDrained/onExit` → `SpeakPlayback` → `onStreamDrained/onTtsDone/onTerminalFact`(`playback.ts:453-487,530-549`) → `speak.onPlaybackDone`(`speak.ts:782`) | 非同期 callback | 再生自体に期限なし。**speaking watchdog が唯一の終端**(尺+5s、既定 30s、`config.ts:421-427`; `speak.ts:1146-1156`) |
| F5 | 再生 sink(仮想マイク)の有無 | `deviceStatus()`=`audioDeviceStatus()`(`playback.ts:239,337`) → `audioStatus()`(`audioSetup.ts:67-71`) | 非同期(execFile) | **なし**(`run(HELPER,['status'])` に timeout 無し)。§3-E |
| F6 | tap の開始結果 | `CaptureTapLifecycle.start` → `ok / permission_denied / tap_ready_timeout / tap_start_failed / stale`(`runtimeAudioGate.ts:41-80`) | 非同期(戻り値) | ready 10s(`AudioRuntime.ts:251`)、初回 PCM 10s(`systemTap.ts:106-116`; `config.ts:280`) |
| F7 | tap の死亡・無音継続 | helper exit → 自動再起動(`systemTap.ts:199-220`)、相手 ch 無音窓 → `restartListenTap`(`listen.ts:1698-1718`; `AudioRuntime.ts:175-184`) | 非同期(timer・窓) | 再起動 6 回/分、超えると 30s backoff で**無限**。張り替え最大 2 回、以後**メッセージのみ**。§3-D |
| F8 | 既定デバイスの変更(ユーザー操作・抜挿) | `MicSessionController` のデバイス監視 2s(`micSession.ts` watch; `config.ts:262`) → `onDeviceStatus` → `listen.setSystemMic/setVirtualMic`(`AudioRuntime.ts:841-850`) | 非同期 timer | 監視は常時。取込の張り替えは 1s 後・6 回/分(`config.ts:263-264`) |
| F9 | マイク権限 | `ensureMicAccess`(OS プロンプト、`AudioRuntime.ts:146-161`)、`hasMicAccess`(同期、`:164-168`)、取込側 `micAuthStatus`→`onCaptureBlocked`(`:885-889`) | 同期/非同期(利用者が答えるまで) | 利用者依存。プロンプト中は `standaloneSpeechTransition=true` で他の開始・reset が拒否される(`:619-620,779`) |
| F10 | speak の phase 遷移 | `SpeakController.setState` → IPC `SPEAK_STATE` + `onPhase`(`speak.ts:1092-1093`) → `listen.setSpeakPhase`(`listen.ts:1450-1473`)、`mic.setPhase`(`micSession.ts:123-128`)、Boost `kick('idle-boundary')`(`BoostRuntime.ts:494`) | 同期 | — |
| F11 | idle 判定の時計と活動 | `tick` 1s(`AudioRuntime.ts:825`)。活動: mic frame RMS(`:874`)、live VoiceAgent RMS(`speak.ts:283` → `:302`)、speak busy(`:812`)、`powerMonitor.resume`(`:827`)、UI の「続ける」(`MeetingIdleController.ts:46-56`) | 非同期 timer + 同期通知 | quiet 5 分・warning 3 分(`config.ts:31-33`)。停止失敗は `failed` として残り再試行可(`meetingIdle.ts:91-94`) |
| F12 | Listen STT の ready/失敗 | `sendStatus({sttReady})`(`listen.ts:1929,1937,1950,1960,2007,2014`) → `onCoreLanesChanged`(`:3040`) | 非同期 | 相手 ch は backoff 付き自動再試行(`:1067-1070`)。Boost 側 settle 20s は BoostRuntime が持つ |
| F13 | 逐次 STT のイベント/エラー | `provider.start({onEvent,onError})`(`consecutive.ts:200-234`) | 非同期 callback | `stt.close()` の上限は未確認(provider 実装を読んでいない)。recording watchdog 120s が後ろ盾 |
| F14 | Realtime / simul セッションの音声・transcript・error | `RealtimeCallbacks.onEvent`(`consecutive.ts:326-363`; `live.ts:259-294`)、`SimulSession` の `onEvent`(`live.ts:170-210`; `pipeline/simul/SimulSession.ts:133-142`) | 非同期 callback | 再接続 2s、3 連続失敗で idle(`live.ts:311-342`)。WS heartbeat は S52-3(RealtimeTranslateSession 内部、未確認) |
| F15 | live 用マイク helper(VoiceAgent)の死亡・無出力 | exit/stall(10s) → 1s 後再起動(`speak/voiceAgent.ts:131-139,171-201`) | 非同期 | 6 回/分で**停止→メッセージのみ**(`:192-195` → `live.ts:90`)。§3-C |
| F16 | 会議停止の各段の結果 | `runStop` の `attemptUntil`(`MeetingRuntimeCoordinator.ts:226-269,331-374`) | 非同期(段ごとの Promise) | 全体 25s(`:230`)。失敗は `MeetingFinalizationIssue` として artifact に残る |
| F17 | relay の lane 切替結果 | `relay.setMode('consecutive'/'simul'/'listen')`(`consecutive.ts:179`; `speak.ts:581`; `AudioRuntime.ts:280`) | 非同期 | 上限は未確認(relay 実装を読んでいない)。idle 時の `'listen'` は `void`。§3-F |
| F18 | ノートの開閉・run 境界 | `hasOpenNote`(`listen.ts:748`)、`publishNote`(`AppStatus.note`)、meta `run_resumed/run_stopped`(`:1103-1110,1227`) | 同期 | — |
| F19 | 逐次開始の可否(pair capability・NinjaMic・quota・Apple Speech) | `prepareFeatureStart`(`AudioRuntime.ts:462-559`)= `audioDeviceStatus`(`:485`)+自己診断+`probeAppleSpeechReadiness`+quota+`cloudReadyTransition`(`:550`) | 非同期 | 逐次は speak 側 15s(`speak.ts:363-368`)。同時通訳側(`meetingProcessingMode.ts:155`)は**この期限を通らない**。`probeAppleSpeechReadiness`・`recheckBeforeFeatureStart` の上限は未確認 |

## 3. 効果(effect)と「完了が事実として戻らない」箱

効果 = 状態機械が外へ出す操作。表の右列が AP-93/94/97 の型(発行した側が終端を持たず、失敗・枯渇が事実にならない)。

| 効果 | 発行箇所 | 完了の戻り方 | 型 |
|---|---|---|---|
| 経路→仮想マイク(`route.enter`) | `speak.ts:494-506`(consecutive/live 共通) | 戻り値 `{ok, realMicName, reason}` を `await` | 事実として戻る |
| 経路→実マイク(`route.exit`) | idle 遷移 `speak.ts:1091` → `exitInterpreterRoute`(`:514-518`) | **`void` + catch でメッセージのみ** | **A** |
| 同上(停止 barrier 経由) | `stopForMeetingEnd`(`speak.ts:531-536`)、`stopLive`(`:700-709`)、`stopForLocalMode`(`:726-733`)、quit `releaseAudioRoute`(`index.ts:178`) | `await`。失敗は throw → 会議 stop の `abort` 段失敗 → `hasPendingCleanup` | 事実として戻る |
| drift 再適用 | `audioRoute.ts:179-195` | 5 回超で `stopDriftWatch` + メッセージ。**`current` は `vmic` のまま**(`:192` の再同期は上限内のみ) | **B** |
| live マイク取込(VoiceAgent) | `live.ts:214,299` | 死亡→再起動。6 回/分超で `onError` のみ(`voiceAgent.ts:192-195`)。phase は live のまま | **C** |
| system tap 起動/張り替え | `AudioRuntime.ts:699-701,175-184`; `systemTap.ts:199-220` | 開始時は F6 で戻る。会議中の死亡は再起動(storm で無限)、張り替え 2 回超は `announceMessage` のみ。`listening=true` のまま | **D** |
| 再生 sink の解決・TTS 再生開始 | `playback.ts:239,337`; `speak.ts:626`(live 開始の実マイク解決); `AudioRuntime.ts:485`; `speak.ts:1116`(経路ヘルス) | `audioStatus()` に timeout 無し(`audioSetup.ts:67-71`; 5s があるのは `AudioStatusReader` `:101` だけ) | **E**(1 クラス 5 箇所) |
| relay lane を Listen へ戻す | idle 遷移 `AudioRuntime.ts:280` | **`void`**(結果を読まない) | **F** |
| stream 再生 sink の再試行 | `playback.ts:489-495` | 1s 周期・上限なし。`warnSinkOnce` 以外に終端事実なし | **G**(軽) |
| 逐次発話の phrase 境界待ち(言語切替) | `SpeakLanguageSwitchBoundary.waitForBoundary` → `speak.waitUntilIdle()`(`languageSwitch.ts:83`; `speak.ts:871-874`) | 期限なし。Boost 側の同名待ちは 10s/15s(`BoostRuntime.ts:95-103`) | **H**(watchdog 120s が間接上限) |
| 同時通訳 ON の開始 | `coordinateSimultaneousIntent` → `publishState('starting')` → `await startLive()`(`meetingProcessingMode.ts:143,182`) | `startLive` が E/F17 で止まると `starting` が残る。終端は利用者の OFF(`:220-256`)だけ | **E の帰結** |
| 会議停止の各段 | `MeetingRuntimeCoordinator.runStop` | 25s 総期限、失敗は artifact + `hasPendingCleanup`、再試行可 | 事実として戻る(良い形) |
| speak の停止 barrier | `speak.stopForMeetingEnd`(5s) | `speak-stop-timeout` を throw → 上と同じ | 事実として戻る |
| 言語切替の drain 待ち | `liveLanguageDrainResolver` | AP-94 で全 idle 遷移が解く(`speak.ts:1085-1089`) | 直っている |
| 逐次開始の準備 | `prepareConsecutiveStart` | 15s で `terminal: failed`(`speak.ts:363-373`) | 事実として戻る |

**件数**: 終端を誰も持たない箱は **8 クラス**(A〜H)。うち「効果の失敗・枯渇が事実に戻らない」= A・B・C・D・F の 5、「上限の無い待ち」= E・G・H の 3。代表 2 件:

- **A** `speak.ts:514-518` — idle 復帰の既定入力復元が `void`。失敗すると `AudioRouteManager.current='unknown'`(`audioRoute.ts:147`)になるが、phase 機械は idle を公開済みで、次の enter/exit/quit まで既定入力が仮想マイクのまま(CORE-3 違反の窓)。停止 barrier 経由(`stopForMeetingEnd`)だけは事実として戻る。**同じ効果に 2 つの戻り方がある**のが AP-94 の型そのもの。
- **E** `speak.ts:626` + `audioSetup.ts:67-71` — `startLive` の実マイク解決が期限なしの `execFile`。この間 `startRequest.preparing=true`、simultaneous は `starting` を公開したまま。coreaudiod 再起動中などに helper が返らないと、利用者の OFF 以外に解けない。

未確認(判定に必要だが読んでいない): relay `setMode` の上限(F17)、`getLlm('live')`(`speak.ts:598`)の上限、`aiAudio.closeLive()` の上限、STT provider `close()` の上限、`probeAppleSpeechReadiness` の上限。

## 4. 不変条件の候補(R-ID)と現状の検査

ID は Boost の R1〜R15・REQUIREMENTS の R 番号と衝突しないよう **RA-**(音声経路)/**RM-**(会議)を使う。「機械で言える形」に書けないものは候補に入れない。

| ID | 利用者から見える形 | 機械で言える形 | 現状の検査 |
|---|---|---|---|
| RA-1 | 通訳していないとき、会議アプリには自分の生声が届いている(既定入力=実マイク) | `phase=idle ∧ ¬preparing ⇒ route.observed=real`(CORE-3) | `audioRoute.test.ts`(機械単体)。統合は `speakRecovery.test.ts`「idle復帰時の既定入力復元失敗をユーザーへ通知する」=**通知の検査であり復元の検査ではない**。A が残る |
| RA-2 | 同時通訳 ON と表示されている間、生声は漏れていない | `phase=live ⇒ route.observed=vmic`。確立できなければ live を公開しない | `speakRecovery.test.ts`「仮想マイクへ切り替えられない時はliveを公開せずrelayをListenへ戻す」。**B(drift 枯渇後の `current` 乖離)は未検査** |
| RA-3 | OFF にした後、AI 音声が相手へ流れ続けない | `stopLive` は `endStream(true)` → 経路復元 → idle 公開の順(`speak.ts:699-707`)。idle 後の遅延 chunk は 500ms guard で破棄(`playback.ts:134`) | `speakRecovery.test.ts`「残音を即時停止し、実マイク復元後だけidleを公開する」、`speakSession.test.ts`「close後に遅延到着した音声イベントを…流さない」 |
| RA-4 | 通訳が「発話中」のまま固まらない | 非 idle・非 live の phase は有限時間で idle(R10)。speaking は尺+5s | `watchdog.test.ts`、`speakPlayback.test.ts`(R10 系 4 件)、`speakRecovery.test.ts`「空WAVなら即idleへ復帰する」 |
| RA-5 | 自分のマイク音声は一箇所にだけ流れる | `routeMicFrame(phase, listening)`: recording→Speak のみ、live→どこにも、idle∧listening→me のみ(S7-4) | `micRouting.test.ts`、`micSession.test.ts`「S7-4…ダッキング」「live中は…二重captureを避けて」 |
| RA-6 | 同時通訳 ON なのに自分の声が拾われない状態が続かない | `phase=live ⇒ voiceInput ∈ {running, restarting(上限内)}`。枯渇したら live を終端するか可視縮退にする | **なし**。`voiceAgent.test.ts` は再起動までで、枯渇後の phase を検査しない。C |
| RA-7 | 開始操作は有限時間で「始まった/始まらなかった」のどちらかになる | `preparing` は期限つき。逐次 15s。live 側も同等 | 逐次: `speakRecovery.test.ts`「開始準備がsettleしなくても15秒で可視失敗し」。**live: なし**。E |
| RA-8 | 前の発話の遅い結果が次の発話を汚さない | 同時に 1 つの `UtteranceScope`、1 つの rt slot(`speak.ts:93`)。stale は `commitStage` が拒否 | `speakRecovery.test.ts` A-16 系 5 件、「録音開始のawait中にliveが確定したら…上書きしない」 |
| RA-9 | 録音 OFF/停止/新しいノートで AI 音声の書き込みも止まる | RECORDING_SET(false)/THREAD_RESET/停止は `disableRecordingPersistence` を必ず通す(S52-6) | `recordingOptIn.test.ts`、`aiAudio.test.ts`(名前のみ確認、内容は未確認) |
| RM-1 | 会議を止めたら取込プロセスが残らない | `lifecycle=Stopped ⇒ tap.handle=null ∧ mic.running=false ∧ voiceAgent.child=null` | 停止時: **なし**(`meetingStopBoundary.test.ts` は順序と finalization のみ)。quit 時は `stopTrackedSessions`(`index.ts:174`) |
| RM-2 | 「会議中」と表示されている間、会議音声は取れているか、取れていないことが分かる | `listening=true ⇒ tap ∈ {ready, repairing(上限内)}`。枯渇は事実として lifecycle か status に載る | **なし**。`systemTapResilience.test.ts` は helper 自身の再起動まで。D |
| RM-3 | 停止の後始末に失敗しても、再試行で必ず完了できる | cleanup 段の失敗は `hasPendingCleanup`、次の Start は `meeting-cleanup-pending`、再 Stop で完了 | `meetingStopBoundary.test.ts`「a terminal close issue requires retry」「the next meeting waits for the previous Stop mode cleanup」、`redesign/meetingStopRetry.test.ts`、`meetingProcessingMode.test.ts`「ヘッダーの開始/再開は停止cleanup保留中なら停止の再試行へ振る」 |
| RM-4 | 停止→開始で発言ログが消えず、「新しいノート」と終了だけが区切る | `hasOpenNote` の遷移(S72-1) | `listenSessionBoundary.test.ts`(S72 6 件) |
| RM-5 | 無音が続いたら予告のうえ止まり、話していれば止まらない | guard の遷移(`meetingIdle.ts`)。speak busy は活動 | `meetingIdle.test.ts`、`meetingIdleController.test.ts`(9 件) |
| RM-6 | 会議停止後は通訳も cloud も止まっている | `meetingInputStopped()`(`AudioRuntime.ts:765-766`)= ¬standalone ∧ ¬pendingCleanup ∧ ¬listening ∧ phase=idle ∧ ¬boostCloudActive | idle 経路のみ `meetingIdleController.test.ts`「keeps normal Stop cleanup failure retryable」。手動停止経路の検査は未確認 |
| RM-7 | 単独の逐次通訳と会議が同時に二重の記録を持たない | admission は FIFO で排他(`speakAdmission.test.ts`) | `speakAdmission.test.ts`、`meetingStopBoundary.test.ts`「meeting start awaits old standalone speech」 |
| RM-8 | マイク権限が無いなら tap も STT も始めない | `ensurePermission=false ⇒ prepareMeeting 未実行`(`startRecordingCore.ts:29`) | `runtimeAudioGate.test.ts` は gate のみ。`startRecordingCore` の権限枝の検査は未確認 |

## 5. 調停器形へ切る移行案

### 5.1 意図・事実・効果の型(草案。名前は実装時に SPECS と揃える)

```ts
// 利用者の意図 = command だけが変える
type SpeakIntent =
  | { kind: 'idle' }
  | { kind: 'consecutive'; utteranceId: string; stage: 'capture' | 'committed' }  // PTT 開始 / 確定
  | { kind: 'direct_text'; utteranceId: string; text: string }
  | { kind: 'live'; sessionId: string }
type MeetingIntent =
  | { kind: 'stopped' }
  | { kind: 'running'; generation: number }
  | { kind: 'new_note' }

// 外から届く事実 = port が所有し、reconciler は最新値を持つだけ(§2 の F1〜F19 を型にしたもの)
interface AudioFacts {
  route: { desired: 'real' | 'vmic'; observed: 'real' | 'vmic' | 'unknown'; realMicName: string | null; driftExhausted: boolean }  // F1-F3
  playback: { stream: 'absent' | 'resolving' | 'playing' | 'draining' | 'failed'; tts: 'absent' | 'playing' | 'failed'; routed: boolean | null }  // F4-F5
  session: { kind: 'absent' | 'connecting' | 'ready' | 'reconnecting' | 'failed'; failures: number }  // F14
  voiceInput: 'absent' | 'running' | 'restarting' | 'exhausted'  // F15
  speakStt: 'absent' | 'starting' | 'ready' | 'closed' | 'error'  // F13
  admission: 'none' | 'admitted' | 'stale'  // UtteranceScope
  gate: 'unknown' | 'ready' | 'blocked' | 'timeout'  // F19
  routeHealth: 'unknown' | 'read' | 'unread'  // S6-14
  speakIdleDeadline: 'none' | 'armed' | 'expired'  // watchdog を timer でなく事実にする
  processing: { providerMode: 'local' | 'cloud'; boost: MeetingProcessingState['kind'] }  // Boost 調停器の publish を読む
}
interface MeetingFacts {
  lifecycle: MeetingState  // 既存 MeetingRuntimeCoordinator の状態をそのまま
  listening: boolean; sttReady: boolean  // F12
  tap: 'absent' | 'starting' | 'ready' | 'repairing' | 'dead'  // F6-F7
  mic: 'absent' | 'running' | 'restarting' | 'blocked'  // F8-F9
  permission: 'granted' | 'denied' | 'undetermined'  // F9
  note: { open: boolean; stamp: string | null; runs: number }  // F18
  standaloneSpeech: boolean
  pendingCleanup: readonly ('abort' | 'quiesce' | 'drain' | 'release')[]  // F16
  idle: MeetingIdleState  // F11(guard は既に純関数)
  speakPhase: SpeakState['phase']  // F10
}

// 差分から発行する効果 = 冪等、完了は事実の更新としてだけ戻る
type AudioEffect =
  | { kind: 'route'; target: 'real' | 'vmic' }
  | { kind: 'start_speak_stt' } | { kind: 'close_speak_stt' }
  | { kind: 'open_session'; engine: 'realtime' | 'simul' } | { kind: 'close_session' }
  | { kind: 'start_voice_input'; device: string } | { kind: 'stop_voice_input' }
  | { kind: 'play_tts'; wav: ArrayBuffer } | { kind: 'end_stream'; abort: boolean } | { kind: 'abort_playback' }
  | { kind: 'resolve_gate'; feature: 'consecutive' | 'simultaneous' }
type MeetingEffect =
  | { kind: 'ensure_permission' }
  | { kind: 'start_listen' } | { kind: 'stop_listen' }
  | { kind: 'start_tap' } | { kind: 'stop_tap' } | { kind: 'restart_tap' }
  | { kind: 'stop_speak' }
  | { kind: 'release_relay' }
  | { kind: 'suspend_note' } | { kind: 'close_note' }
  | { kind: 'finalize_artifacts' }
```

導出の出力契約は**既存のまま**にする: `SpeakState`(IPC `SPEAK_STATE`)と `AppStatus`/`MeetingIdleState`。renderer を変えない(CORE-7)。`preparing`・`live_reconnecting` は隠れ状態でなく `SpeakState` の投影に載せるかを別途決める(利用者に見せる価値があるのは `preparing` だけ。[OPEN])。

### 5.2 どこが port になるか(既存コードの再利用)

| port | 既存の実体 | 変更の大きさ |
|---|---|---|
| route | `AudioRouteManager`(desired-state。`enter/exit` は既に「望ましい経路の宣言」) | 小: `observed()` snapshot と `onChange(fact)`、drift 枯渇を `driftExhausted=true` の事実に(§3-B) |
| playback | `SpeakPlayback`(callback 5 種) | 小: callback を 1 本の `onFact(playback)` に束ねる |
| session | `LiveInterpreter`+`ConsecutiveInterpreter` の RT/simul 生成部 | 中: 再接続 timer(`live.ts:332`)を reconciler の効果に移す |
| voiceInput | `VoiceAgent` | 小: 枯渇 callback を足す(§3-C) |
| speakStt | `ConsecutiveInterpreter` の `provider.start` 部 | 中: `stopAndTranslate` の flush 待ちを事実に |
| gate | `prepareFeatureStart` | 小: 戻り値を `gate` 事実へ写す。同時通訳側にも期限を付ける(§3 の E の帰結) |
| tap | `CaptureTapLifecycle`+`systemTap` | 小: storm/張り替え枯渇を `tap='dead'` に(§3-D) |
| mic | `MicSessionController`(desired 関数は純関数 `myMicCaptureActive`) | ほぼ 0 |
| lifecycle | `MeetingRuntimeCoordinator`(command FIFO + 段ごとの効果 + 失敗の保持) | ほぼ 0: 既に「効果の失敗を事実(`hasPendingCleanup`)として持つ」形 |
| idle | `MeetingIdleGuard`(純関数) | 0 |
| note | `ListenPipeline` の `hasOpenNote/suspend/close/open` | 小 |

### 5.3 段階(小さく 5 段)と見積り

見積りは実装+検査+文書で、一周目の実績で更新する(PRINCIPLES「見積りは一周の実績で更新」)。

| 段 | 内容 | 挙動 | 見積り |
|---|---|---|---|
| 1 | **継ぎ目を事実にする**(§3 A〜G): `audioStatus()` に timeout、`exitInterpreterRoute` の失敗と drift 枯渇を route 事実に、VoiceAgent/tap の枯渇 callback、`relay.setMode('listen')` の結果を読む、同時通訳側 `prepareFeatureStart` に期限。§6 の静的検査を同時に入れて「継ぎ目の数」を固定 | 不変(失敗が見えるようになるだけ) | 1〜1.5 日 |
| 2 | **導出の純関数を投影として追加**: `deriveSpeakState(intent, facts)` を書き、現行 `setState` の出力と**差分テスト**(既存 `speakRecovery/speakSession/watchdog` の操作列を両方に流し state 列を比較。Boost の `boostDifferential.test.ts` と同じ形) | 不変(導出は読むだけ) | 1.5〜2 日 |
| 3 | **Speak 調停ループ**: `SpeakReconciler` が §5.1 の効果を差分発行し、`SpeakController` は port の束になる。`startRequest`/`ownsStart`/`liveLanguageDrainResolver`/reconnect timer を削除。`scripts/lib/boostExplorer.ts` を汎用化して当てる(§5.4) | 変わる(隠れ状態が消える) | 3〜4 日 |
| 4 | **Meeting 調停ループ**: `MeetingRuntimeCoordinator` の段を `MeetingFacts` に写し、`deriveMeetingState`+調停。tap 枯渇・note・standalone・idle を同じ事実集合に統合。探索器を当てる | 変わる(RM-1/RM-2 が機械で言える) | 3〜4 日 |
| 5 | **引き算と文書**: `forceResumedFromPhase`(`listen.ts:1448`)・`holdMode` 等の残渣、SPECS(S6-8/S8-10/S60-7/S72)の更新、ANTIPATTERNS に 1 件 | — | 1 日 |

合計 **約 10〜12.5 人日**。段 1 だけでも A〜G の実地事故クラスは可視化される(段 1 が最も複利が利く)。

### 5.4 `boostExplorer.ts` を当てるための最小条件

探索器は今 `BoostReconciler` と `BoostPorts` に直結している(`scripts/lib/boostExplorer.ts:39-40,94-125`)。当てるには対象が次を満たすこと:

1. **効果が port 越しで、完了を保留できる**: 全効果が `Promise` を返す port 経由で、完了は `applyFact` としてだけ戻る(`ControlledPorts.hold` の形、`:97-113`)。timer(watchdog・drift・reconnect・idle tick)は `now` port にして「期限切れ」を fact action として列挙する(乱数でなく枝にする)。
2. **状態が JSON で重複除去できる**: `key = {intent, facts, inflight(効果の kind 集合), port 実態}`(`:255-263` の `keyOf` と同形)。`Date.now()`・`performance.now()` を facts 経路から排除する。
3. **command / fact / effect-outcome の catalog が閉じた集合**: §5.1 の union をそのまま catalog にし、`boost-port-catalog.ts` と同じ静的照合で「実装の書き手が catalog を覆っているか」を検査する。
4. **導出が純関数で `snapshot()` が取れる**、公開は 1 箇所。
5. **oracle を対象ごとに定義**: speak= O1 busy 終端(`preparing`/`speaking`/`live_reconnecting` に飛行中効果か期限がある)、O2 表示=経路(RA-1/RA-2)、O3 生声漏れなし(live ⇒ vmic)、O5 出口(command+効果完了だけで idle)。meeting= RM-1/RM-2/RM-3 と O5(Stopped へ戻れる)。
6. **探索器の汎用化**: `explore()` が `Machine<Intent,Facts,Effect>` インターフェース(`commands(state)`, `facts(state)`, `outcomes(effect)`, `key()`, `check()`)を受けるように抽出する。Boost 側の回帰(`tests/boost/explore.test.ts`)を壊さない。見積り 0.5 日(段 3 に含む)。

## 6. 今の形のままでも今日中に足せる機械検査

src を変えずに、`scripts/` と `tests/` に静的規則を置く(`boost-port-catalog.ts` と同じ行走査方式)。目的は**継ぎ目の数を固定し、増加を fail にする**こと。

| 規則 | 何を列挙するか | 判定 | 今日の期待値 |
|---|---|---|---|
| X1 終端を誰も持たない `void` 効果 | `src/main/speak*.ts`・`runtime/AudioRuntime.ts`・`audio/`・`pipeline/capture/` で `void <expr>(...)` と `.catch(() => {})`/`.catch(() => undefined)` の行(file:line・呼び先) | allowlist(§3 の A〜G の箇所)に無い新規は fail | A(`speak.ts:515`)、F(`AudioRuntime.ts:280`)、`checkVirtualMicHealth`(`speak.ts:1109`)、`restartListenTap`(`:177`)、quit の `.catch(() => {})` 群 |
| X2 期限の無い helper 待ち | `audioDeviceStatus()` / `audioStatus(` / `virtualMicInUse()` / `ninjaMicWriterDiagnostics()` の `await` 行のうち、同じ文が `withTimeout`/`Promise.race` に包まれていないもの | 件数固定(増えたら fail) | E の 5 箇所(`speak.ts:626,1116`; `playback.ts:239,337`; `AudioRuntime.ts:485`)+ `audioSetup.ts:231,417,441` |
| X3 枯渇の終端 | `restartCount >= ` / `driftReapplies > ` / `remoteRepairCount <` の分岐(`voiceAgent.ts:192`、`micSession.ts:310`、`audioRoute.ts:184`、`listen.ts:1710`、`systemTap.ts:208`)に、`onMessage`/`onError` 以外の callback 呼び出しがあるか | 無ければ「枯渇が事実にならない」として一覧化(初回は情報、段 1 後に fail) | 5 箇所全部が message のみ |
| X4 timer の対 | 対象ファイルの `setTimeout/setInterval` ごとに、同一クラス内に対応する `clearTimeout/clearInterval` があり、`dispose/stop/idle` 遷移から到達するか | 対が無い timer は fail | `speak.ts`(watchdog・health・flow)、`live.ts`(reconnect・context)、`audioRoute.ts`(drift)、`playback.ts`(retry)、`voiceAgent.ts`(restart・stall)は対あり。確認していない: `AudioRuntime.ts:825` の idle tick は `before-quit` でのみ clear |
| X5 非 idle 公開と終端の対 | `setState({ phase: '<非idle>'` の各行に対し、その phase の `phaseTimeoutMs` が非 null か、null(live)なら同ファイルに明示終端(`stopLive`/`recordFailure`)があるか | live 以外で watchdog 無しの publish は fail | 現状 0 件(構造上 `setState` が `armPhaseWatchdog` を呼ぶ、`speak.ts:1076`) |
| X6 効果の二重の戻り方 | 同じ port 関数(`route.exit`)が `await` と `void` の両方で呼ばれている箇所 | 一覧化(A の型を機械で出す) | `route.exit`: `await` 3 箇所(`speak.ts:532,595,702` 相当)/ `void` 1 箇所(`:515`) |

X1〜X3・X6 は 1 スクリプト(`scripts/audio-effect-catalog.ts`、出力 `test-results/audio-explorer/catalog.md`)で書ける。fixture snapshot を `tests/` に置いて `npm test` に入れると、段 1 の「継ぎ目を事実にする」修正が 1 箇所ずつ表から消えるのを RED→GREEN で追える。

### 6.1 実装した(2026-09-17)

`scripts/audio-effect-catalog.ts`(`npm run explore:audio`)で X1・X2・X3・X6 を機械化し、
`tests/audioEffectCatalog.test.ts` が件数を固定する(**増えたら落ちる**。減らすときは期待値を下げる)。
初回の実測:

| 規則 | 件数 |
|---|---|
| X1 撃ちっぱなしの効果(`void`) | 34 |
| X1 握り潰す `catch` | 6 |
| X2 期限の無い helper 待ち | 14 → **0**(2026-09-17 に `audioSetup.run()` へ既定 10 秒の期限。S6-15) |
| X3 枯渇の分岐 | 3(うち利用者通知なし **0**) |
| X6 戻り方が二通りの port | 7(`audioDeviceStatus` / `close` / `closeLive` / `ensureMicAccess` / `readWriterDiagnostics` / `schedule` / `setMode`) |

X3 が 0 なのは良い状態(枯渇は必ず利用者へ届いている)。X1/X2 の数が段 1 の作業量そのもの。

## 7. 決定の前提(CORE-0b)

- **「機械を作り直さない」前提**: `AudioRouteManager`・`SpeakPlayback`・`MeetingRuntimeCoordinator`・`MeetingIdleGuard` は既に desired-state / FIFO / 純関数の形で、個別の検査(`audioRoute.test.ts` 17 件、`speakPlayback.test.ts` 25 件、`meetingIdleController.test.ts` 9 件、`redesign/meetingStopRetry.test.ts`)を持つ。調停器化はこれらを port にする「配線替え」であり、内部は触らない。この前提が崩れる(例: playback を renderer へ戻す)なら段 3 を再検討する。
- **「探索器は汎用化できる」前提**: `boostExplorer.ts` の探索本体(`replay`/`keyOf`/BFS/O5 逆探索、`:190-370`)は Boost 固有でない。固有なのは catalog と oracle だけ。汎用化が 0.5 日で済まないなら、speak 用に複製する(複製 420 行 vs 抽象化の保守費で比べる)。
- **「preparing を利用者に見せる」かは未決**([OPEN])。見せないなら導出の出力契約は現行 `SpeakState` のままで済む。

## 関連

- [BOOST-RECONCILER-2026-09-17](BOOST-RECONCILER-2026-09-17.md) — 同じ形の先行実装。§5.4 の探索器・§9 の検査計画を参照する
- [PRINCIPLES CORE-3](../PRINCIPLES.md#core-3)(既定デバイス)、[CORE-2](../PRINCIPLES.md#core-2)(キャプチャ層)、[CORE-1](../PRINCIPLES.md#core-1)(レーン独立)
- [ANTIPATTERNS](../ANTIPATTERNS.md) AP-26(枯渇の打ち切り)、AP-93/94(終端の所有)、AP-95(経路ヘルス判定)、AP-97(snapshot による終端判定)
- [SPECS](../SPECS.md) S6(音声セットアップ)、S7/S8/S16/S17(通訳レーン)、S33(main/renderer 境界)、S60-7(idle 判定)、S64(AEC)、S72(ノート)
- [RUNLOG-BOOST-EXPLORER](../runlogs/RUNLOG-BOOST-EXPLORER-2026-09-17.md) — 探索器の初回結果と AI 読解の形式
