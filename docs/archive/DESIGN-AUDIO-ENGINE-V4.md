# 設計書: Audio Engine v4 — マイク/スピーカー系の全面再設計

> 2026-08-07 ユーザー承認済みの再設計方針。REQUIREMENTS.md(唯一の正)の
> R21〜R22・V11 と、SPECS.md の S1-9〜S1-12 / S4-2v3 / S7-17 / S14-5 / S15〜S16 系は
> 本設計書を根拠とする。実装は docs/archive/briefs/(旧docs/codex/)の指示書単位で Codex が行い、
> Claude(PM)が受け入れ判定する。

## 1. 背景(なぜ全面再設計か)

実地報告「自分が話していると相手の発話が文字起こしされない/そもそも相手の内容が
出ないことがある」に対する調査で、現行実装には音声を**構造的に取りこぼす箇所**が
複数確認された:

| # | 欠陥 | 現場 |
|---|---|---|
| D1 | whisper-server単一プロセスの`/inference`グローバルmutexで相手ch/自分ch/Speakの推論が直列化。自分chのpartialが400msごとに**バッファ全体を再送**(O(n²))して占有し、相手のfinalが数秒〜十数秒遅延 | `vendor/whisper.cpp/examples/server/server.cpp:818` + 旧`localWhisper.ts` |
| D2 | `speaking`フェーズ中は相手ch音声を**バッファもせず完全破棄**(最長35秒)。TTSが仮想マイク直結になった今、存在理由が消滅 | `listen.ts pushAudio` + `micRouting.remoteIngestPaused` |
| D3 | タップchは無増幅+固定VAD閾値(RMS 500)。閾値未満はバッファにすら積まれず、無音警告も自分ch専用 | `localWhisper.ts` VAD + `config.speechRmsThreshold` |
| D4 | 推論ビジー中のfinalで発話バッファがクリアされず、次発話と**連結**されfinal潰れ+startMs破壊+話者ラベル誤り | `localWhisper.ts pendingFinal` |
| D5 | STTセッションnull/再起動中のフレームは無警告全損。リトライ枯渇(3回/60s)後は相手ch永久死 | `listen.ts` optional chaining+リトライ |
| D6 | recorderの`writeSync`がSTT投入より前で同期I/O | `recorder.ts` |
| D7 | 逐次/同時が単一状態機械・単一世代カウンタ・単一プレイヤーを時分割共有。`exitInterpreterRoute`のfire-and-forgetと`enterInterpreterRoute`のレースで**既定入力が仮想マイク固着**(マイク死亡) | `speak.ts` |
| D8 | 再生位置の概念が存在せず(worklet通知は`drained`の二値のみ)、要求済みの「再生位置ハイライト」「動的ダッキング」が載らない | `pcm-stream-player.js` |

対症療法ではなく、「要求を満たすためのベストかつロバストな設計」(ユーザー指示)として
音声系を層構造で再設計する。**全面書き直し容認。ただしプラットフォーム資産
(whisper.cpp arm64+Metal、仮想マイク、Swiftヘルパー)と開発規約(純ロジック+vitest、
IPC定数、config集約、E2E V群)は維持する。**

## 2. 設計原則

### 2.1 キャプチャ層は神聖(ARCHITECTURE §12a 第5原則)

音声フレームはキャプチャ地点から無条件でジャーナル(リングバッファ)へ記録される。
**フェーズ・セッション状態・過負荷を理由に、キャプチャ〜STT投入間でフレームを破棄する
経路を置かない。**「出す/出さない」の判定はすべてテキスト意味層(`gateSttEvent`系純関数)で行う。

### 2.2 通訳エンジンの不変条件(INV)

ユーザー要求(2026-08-07 原文)の形式化。テストの根。

| ID | 不変条件 |
|---|---|
| INV-1 | **ソース単調性**: コミット済みソーステキストは以後絶対に変化しない(伸長のみ) |
| INV-2 | **訳の単調性**: コミット済み訳(=送出済み音声に対応するテキスト)は絶対に書き換えない。頭からの書き換えは、既に流れた音声と矛盾する支離滅裂な出力になるため構造的に排除する |
| INV-3 | **完走保証**: 一度話し始めた発話は、ソース確定後に必ず末尾まで訳しTTSへ送る(エラー時のみ文境界打ち切り) |
| INV-4 | **ダッキング**: AI訳音声が実際に鳴っている区間のみ原声ゲインを下げ、無音区間はランプ付きで復帰する |

### 2.3 エンジン戦略(ユーザー指示 2026-08-07)

gpt-realtime-translate は**性能が十分なら継続使用してよい**。同時通訳性(遅延・カバー率・
用語追従)が犠牲になる場合の対策として自前エンジン(SimulEngine)を同一interfaceに実装し、
**ベンチ計測で既定エンジンを決める**。どちらのエンジンも INV-1〜3 を満たす
(realtime=構造上append-only / simul=コミットポリシーで機械保証)。

## 3. 全体アーキテクチャ

```
[L1 キャプチャ層 — 絶対に落とさない]
audio-tap(50ms/16k PCM16) → ChannelIngest('remote') ─┬→ AudioJournal(remote, 120sリング, seq採番)
                                                      └→ AsyncRecorder(非同期writeキュー)
renderer mic worklet ─IPC→ ChannelIngest('me') ──────→ AudioJournal(me)
   ※この層にフェーズ判定・破棄コードを置かない(原則2.1)

[L2 STTサービス層 — journalのconsumer(消費位置seqを保持)]
WhisperServerPool: 'remote'専用 :8178 / 'my'(自分ch+Speak) :8179   ← D1根治
InferenceScheduler(セッション毎): final=FIFO絶対保証 / partial=最新1件畳み込み+末尾窓 ← D4根治
StreamingWhisperSession(ch毎): 適応VAD(ノイズフロアEMA+ヒステリシス+プリロール400ms) ← D3根治
   セッション死亡時はjournal消費位置から追い付き+無期限指数バックオフ(1s→30s上限) ← D5根治
   journal溢れ(120s超の障害)は「◯秒分欠落」を明示通知(黙って失わない)

[L3 意味層 — 唯一の破棄地点(単一チョークポイント)]
gateSttEvent(S1-8) → TTSエコーガード(新: 直近30sの自TTS/AI訳文との類似判定) ← D2の代替
   → per-chマージ(R17。lastFinalSegmentのremote/me分離)

[L4 通訳層 — エンジンはinterface越し]
LiveInterpreterSession interface(逐次・同時とも同じ境界)
  ├ RealtimeLaneAdapter: gpt-realtime-translate(現行資産)
  └ SimulEngine: whisper partial → commitPolicy(local agreement) → プレフィックス制約付き
     LLM逐次翻訳(appendOnlyガード+用語集/文脈注入) → 文/フレーズ単位ストリーミングTTS
SpeakCoordinator(アービタ) ─ ConsecutiveInterpreter / LiveInterpreter の2状態機械 ← D7根治

[L5 ルーティング層]
AudioRouteManager: 仮想マイク切替/復元のトランザクションキュー+リーストークン
  exit→enter合流(デバイス操作0回) / audio-state.json v2 / 起動時クラッシュ復帰 ← D7根治

[L6 再生層(renderer)]
PlaybackService(streamId世代管理) + SpeakAudioManager(micミックスdesired-state再調停)
worklet拡張: position{playedSamples,playing} 250ms報告 + activity遷移通知 ← D8根治
  → 文マーカー解決(ハイライト) / duckGainサイドチェーン(INV-4) / 実再生ベースwatchdog
```

マイクキャプチャはrendererに残す(Chromiumのデバイス追従・リサンプリング資産、V9実績)。
main側native captureは将来オプションとしてinterfaceのみ確保する。

## 4. モジュール構成(目標状態)

```
src/shared/                     ← 純ロジック(vitest主対象)
  vad.ts                        適応VAD純関数(ヒステリシス+ノイズフロアEMA+プリロール判定)
  audioJournal.ts               リング演算・seq範囲計算
  echoGuard.ts                  isEchoOfTts(自TTS/AI訳文と相手finalの類似判定)
  speakMachine.ts               2状態機械の遷移表・排他禁止表・SpeakState射影・phaseTimeoutMs
  routeLease.ts                 ルート操作キューの合流・リース状態遷移
  playbackPosition.ts           byte↔ms換算・マーカー解決・位置単調性
  simul/commitPolicy.ts         advanceCommit / reconcileAppend(INV-1)
  simul/appendOnly.ts           guardAppend(INV-2の機械強制)
  simul/sentenceChunk.ts        TTS分割(連結=入力の保存則)
  simul/ducking.ts              activity列→ゲイン目標写像(INV-4)
src/main/audio/
  journal.ts / ingest.ts / asyncRecorder.ts
src/main/pipeline/stt/
  serverPool.ts(済) / whisperClient.ts(済) / scheduler.ts(済) / streamingSession.ts
src/main/speak/
  coordinator.ts / consecutive.ts / live.ts / audioRoute.ts / segmentMap.ts
src/main/pipeline/simul/
  types.ts / SimulSession.ts / SourceTracker.ts / IncrementalTranslator.ts
  TtsScheduler.ts / RealtimeLaneAdapter.ts
src/main/pipeline/tts/
  StreamingTtsProvider.ts / cartesia.ts / openaiStream.ts(縮退用)
src/renderer/src/audio/
  playbackService.ts / speakAudioManager.ts
src/renderer/public/worklets/pcm-stream-player.js   position+activity拡張
```

## 5. 各層の設計要点

### 5.1 L1-L2: ロスレス取込とSTTサービス(R21)

- **AudioJournal**: ch毎の固定長リング(既定120s)。フレームにseqを採番。書き込みは
  無条件(検閲なし)。consumer(STTセッション・recorder)は自分の消費位置を持つ。
- **ChannelIngest**: タップ/マイクIPCからの唯一の入口。流量カウンタ(S14-5)を持ち、
  fan-out先(journal / recorder / speak)へ配る。
- **StreamingWhisperSession**(旧LocalWhisperSessionの後継):
  - VADは`src/shared/vad.ts`の純関数: ノイズフロアEMA(非発話フレームのみ更新、
    α=0.05)×enterRatio(3.0)/exitRatio(1.5)のヒステリシス、絶対下限250/上限500クランプ。
    発話開始時は**プリロールリング(400ms)を遡って**発話バッファへ含める(語頭欠け防止)。
    VPIOダッキングで会議音声が沈んでもフロアが追従する。
  - final確定時は発話バッファを**InferenceJobへスワップ**して即クリア(D4根治)。
    ジョブが自分のstartMs/endMs/utteranceIdを保持する。
  - partial推論の入力は**末尾partialWindowSec(10s)窓**に限定(O(n²)解消)。
    12s超の長発話は200ms谷で**ソフト分割**final(R17のマージが表示上再結合する)。
  - セッション再起動時はjournalの消費位置から**追い付き**、復帰リトライは
    無期限指数バックオフ(現行の3回/60s打ち切り=永久死を廃止)。
- **相手chにもSilentInputDetector**を配線(S7-17)。タップが無音のまま15秒続いたら通知。

### 5.2 L3: 意味層(D2の代替)

- `remoteIngestPaused`(speaking中の相手ch破棄)を**撤廃**。
- 代替のTTSエコーガード: speak側が送出した訳文(直近30s)を保持し、相手ch finalとの
  正規化類似度が閾値超なら「自TTSの回り込み」として破棄+`TRANSCRIPT_REMOVE`。
  ※TTSは仮想マイク直結でスピーカーに出ないため音響回り込みは原理上ほぼゼロ。ガードは保険。
- `lastFinalSegment`をremote/meで分離(マージ判定の汚染除去)。

### 5.3 L4: 通訳エンジン境界

```ts
interface LiveInterpreterSession {
  sendAudio(frame: ArrayBuffer): void      // 16k PCM16 mono 50ms(正規形)
  setTargetLang(lang: Lang): void
  updateContext(context: string): void     // simul=次リクエスト反映 / realtime=no-op
  commit?(): void                          // 逐次の確定タップ
  close(): void
}
type EngineEvent =
  | { kind: 'audio'; pcm: Buffer; streamId: number }          // 24k PCM16
  | { kind: 'marker'; markerId: string; byteOffset: number; text: string } // 文境界
  | { kind: 'inputTranscript' | 'outputTranscript'; delta: string }        // 単調増分のみ
  | { kind: 'error'; message: string; fatal: boolean }        // fatal=縮退要求
```

**SimulEngine中核**(S16系として実装時に確定):

- `commitPolicy`: partial列のlocal agreement-2+末尾6文字ガード+語句境界スナップ(`Intl.Segmenter`をソース言語で初期化。R23: 言語はパラメータ)+
  maxHold 2.5sで強制コミット。finalとの乖離は「committed絶対視+差分append」
  (`reconcileAppend`)。「数秒ためる」はここが担う(SilenceGateはrealtimeレーン専用へ)。
- `IncrementalTranslator`: 「確定訳+全ソース→**続きだけをappend**」プロンプト
  (system/context先頭固定でprompt caching)。出力は`guardAppend`(echo除去・
  書き換え検出abort)を通し、**文境界単位でのみ**dstCommitted昇格→TTSへ。
  用語集・会議ブリーフ・圧縮文脈をここで注入(S8-6v2でrealtimeに不可能だった文脈対応が解禁)。
- `TtsScheduler`: 文末即emit/読点はminChars 12/maxWait 800ms。TTSは
  `StreamingTtsProvider` interface(第一候補Cartesia Sonic contexts=continuation合成で
  prosody連続、TTFA実測で確定。縮退はOpenAI TTS文単位→macOS say)。
- レイテンシ予算(発話→訳音声開始): whisper partial 300-450ms + agreement +300-450ms +
  LLM 400-800ms + TTS TTFA 100-200ms + preroll 300ms ≒ **1.5〜2.6s**
  (現行realtime実測: 体感2-4s+preroll 1.5s)。
- 縮退: LLM/TTS連続3失敗で同一liveセッション内でrealtimeへ片道切替+通知。

### 5.4 L5: ルーティング(D7根治)

- ルート操作(enter/exit)は**単一トランザクションキュー**で直列化。連続するexit→enterは
  **合流**しデバイス操作0回(逐次⇄同時切替が高速化)。
- 所有はリーストークン1枚のみ。`lease.valid`がawait後の有効性検査(世代カウンタ全廃)。
- `audio-state.json` v2: `{version, prevInput, realMicName, savedAt, owner}`。
  書込/削除はキュー実行内のみ。既にファイルが存在し既定入力=仮想マイクなら上書きせず既存を真とする。
- 起動時`recoverAtStartup()`: 残留state=前回クラッシュとみなし復元。will-quitは`releaseAll()`。

### 5.5 L6: 再生位置・ハイライト・ダッキング(D8根治)

- workletプロトコル: 入力`push{samples,streamId}` / 出力に
  `position{playedSamples,pushedSamples,playing}`(250ms周期)と
  `activity{active}`(遷移時のみ、hangover 150ms)を追加。既存`stats`/`drained`維持。
- エンジンの`marker`イベント(文境界+byteOffset)をmainが対応表化し、rendererは
  position×markerで「いま再生中の文」を解決→**SpeakBarハイライトはrenderer内で閉じて即時**。
  mainへの位置報告(250ms)はウォッチドッグ実データ化・ダッキング状態・
  「実際に相手へ届いた範囲」判定に使う。
- ダッキング: worklet `activity`→原声チェーンに新設する`duckGain`を
  `setTargetAtTime`ランプ(attack 60ms/release 300ms、duckedRatio 0.4=実効0.25→0.10)。
  判定はworklet=実再生位置の唯一の真実源。エンジン非依存(realtimeレーンにも効く)。
- micミックスは`SpeakAudioManager`のdesired-state方式で、プレイヤー再生成のたび
  自動再アタッチ(FlowMonitor切断→恒久ミュートの実地バグ根治)。
- IPC追加: R2M `SPEAK_PLAYBACK_POSITION` / M2R `SPEAK_STREAM_BEGIN`・
  `SPEAK_AUDIO_MARKER`・`SPEAK_DUCKING`。既存CHUNK/DONE/PLAYBACK_DONEに
  streamId付与(500msヒューリスティックガード廃止)。

## 6. 実装フェーズと受け入れゲート

各フェーズで `npm test`+`npm run typecheck`+該当E2E緑を維持。詳細な作業単位は
docs/TASKS.md(T48〜)と docs/archive/briefs/(旧docs/codex/)の指示書。

| フェーズ | 内容 | 状態(2026-08-07) |
|---|---|---|
| **W1 Listenロスレス化** | serverPool/scheduler→セッション組込→適応VAD→journal/ingest/asyncRecorder→ingestPaused撤廃+echoGuard→V11新設 | ✅ V1/V2/V5/V8/V11全緑(V9/V10は本番アプリの仮想マイク占有解消後に再実行) |
| **W2 Speak基盤** | AudioRouteManager→speak 3分割(coordinator/consecutive/live)→position/marker/ハイライト/ダッキング→micミックスdesired-state | ✅ 既存テスト無改修緑+S15仕様化 |
| **W3 SimulEngine** | shared/simul 3本(プロパティテスト)→StreamingTtsProvider→エンジン境界+アダプタ→SimulSession→ベンチ | ✅ ベンチ実測: simul≈4.2s vs realtime≈2-4s → 既定auto=キーありrealtime/なしsimul。streamIdプロトコル化とCartesia実スモークは残課題 |
| **W4 統合** | エンジン配線・fatal片道縮退・エンジン別デバッグAPI・全ドキュメント同期 | ✅(逐次レーンのエンジンinterface統一は将来課題: realtimeセッションを直接使用の現行実装が検証済みのため据え置き) |

## 7. リスクと対策

| リスク | 対策 |
|---|---|
| whisper 2プロセスでメモリ+約1.6GB | M5 Max/128GBで問題なし。プール構成はconfig |
| whisper partialの語頭書き換えでコミット乖離 | reconcileAppend(committed絶対視)+乖離メトリクス、agreementNノブ |
| LLMが「続きだけ」契約を破る | guardAppendで構造防御(プロンプト頼みにしない) |
| 語順が大きく異なる言語対(例: ja→enのSOV→SVO)で文中コミットが不自然 | コミット=語句境界(言語別セグメンタ)、TTS昇格=文境界の2段構え。maxHoldが実質wait-k窓。**言語対はパラメータであり特定ペアを前提にしない(R23)** |
| Cartesia障害/性能不足 | provider差替(config)+realtime片道縮退 |
| 大規模書き換えの回帰 | facade互換+既存テスト無改修緑を各フェーズのゲートに |
