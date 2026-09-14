---
id: engine/runlog-kanary-live-stt-gap-2026-09-04
type: review
status: active
tags: [audio, stt, translate, ui]
updated: 2026-09-14
---

# RUNLOG — Kanary型ローカル字幕との性能差と再設計

> **役割**: Kanary Voiceの公開表示・配布artifact・公開再現実装と、現行engineのローカル字幕を
> 同じ観点で比較したfocused監査、再現計測、次の設計判断を保存する。
> 現行挙動の正は[S62](../SPECS.md#s62-macos端末内live-sttのspeechanalyzer化2026-09-04owner指示)と
> [ARCHITECTURE](../ARCHITECTURE.md)。本書は比較証跡、実装判断、適用限界を所有する。

## 結論

**差の主因はUIやElectronそのものではなく、旧来のローカルSTTが真のstreaming modelではないこと**である。
Whisper経路の`whisper-server`は400msごとに最大10秒のWAVを作り、同じ発話を先頭からbatch再推論する。
この方式は短いfixtureで最初のpartialだけは速かったが、途中の誤認識を書き換え続け、発話末尾から
finalまで約0.9〜1.0秒を要し、1 laneだけで約1.76GiB RSSを使った。

KanaryはSpeechAnalyzerを使うだけでなく、captureからanalyzerまでをnative PCM bufferの連続streamとして
構成し、volatile表示、finalized履歴、翻訳queueを別状態にしている。配布binaryにはさらに
「volatileが一定時間安定したらfinalize」「無音finalizeがtimeoutしたら入力再開後にrecover」という専用状態機械がある。

したがってWhisperのpartial間隔を詰めるのではなく、次を実装した。

1. Apple SpeechAnalyzerをmodern local live providerとして再構築した。
2. volatileは画面だけへ即時表示し、翻訳・永続化・議事録はfinalizedだけを受ける。
3. macOS 26+、明示locale、asset/権限導入済みでAppleを自動優先し、不成立はWhisperへ縮退する。
4. 日本語・英語の短い同一PCMで優位を確認したが、日英混在の実会議と60分二レーン評価は別の受入gateとして残す。

判定は **implementation GO / qualified auto-selection GO / 全localeへの一律外挿NO-GO**。
閉じたprobeで条件を満たす端末だけAppleへ進むため、未評価言語の品質でListenを止めない。

## 初回調査時のAuditPlan

> 以下は実装前に固定した監査境界である。後続のユーザ指示によるasset導入・既定選択の
> 変更と再qualificationは「実装と再qualification」に分けて記録する。

- **mode / decision**: focused K0/K2/K5/K6。低遅延local字幕の構造差、重量差、旧Apple撤去判断の
  前提変化を調べ、最小の再実験境界を決める。
- **frozen subject**: root `cd4463f5251eb7ba0605b9c09377f0caad8405e0`、engine
  `20b4c43e806bc4c685065128f1b80874e4d2acfb`、Kanary 3.5.0 build 74、macOS 26.4
  build 25E246、arm64、2026-09-04。
- **public artifact**: `Kanary-3.5.0.zip` 13,182,236 bytes、SHA-256
  `341eb0ee7d3299585e535beccef1f5c7f94c703c51cb12c6f9cd6a99c17b3af1`。
- **scope**: 公式ページ(SRC-52)、Apple一次資料(SRC-51)、Developer ID署名・notarize済み配布binaryの
  import/symbol/string/metadata静的観測、engine source/history、MIT公開再現実装`vo`
  commit `439f4e91058d7b4163208473810d5719300075d1`(SRC-53)、英語合成fixture 3本。
- **forbidden effects**: Kanary.appの実行、private data読取、配布binaryからのsource復元、
  日本語speech assetのsystem install、現行既定providerの変更。
- **hard gate**: 日本語実会議で精度non-inferior、反復幻覚なし、長時間安定、asset/lifecycle回復が
  verifiedになるまでR25-5/S32-3を変更しない。
- **stop condition**: 差の因果をmodel / transport / state / display / translationへ分解し、
  同一音源のlatency・RSSを記録し、段階実装と受入条件を確定する。

## 観測したKanary 3.5.0

公式ページが確認できるのは次の製品表明である(SRC-52)。

- macOS 26 Tahoe以降、Apple Silicon専用。
- system audioとmicrophoneを別channelで扱う。
- SpeechAnalyzerの端末内文字起こしとtimestamp、発話中のlive captions、端末内offline翻訳。
- 音声をcloudへ送らない。

公式Voiceページ自体は静止画であり、動画は埋め込まれていなかった。今回、媒体データを取得して
フレーム計測できた公開動画は、KanaryをApple APIで再現した`vo`の65.17秒demo(SRC-53)である。
動画では英語発話開始の約0.9秒後に
volatile行が現れ、単語断片をin-place更新し、finalized後に別行へ固定してから翻訳待ちへ移る。
これはKanaryそのもののlatency証明ではなく、同じAPI構成で成立する表示挙動の証拠として扱う。

配布binaryはSwift native appで、live字幕のhot pathにElectron、Node、Whisper modelは存在しない。
静的観測から確認できる構成は次のとおり。

- `KanaryRecordingCapture`が`LiveAudioChunk(samples:[Float], sampleRate, channelCount,
  hostTime, sampleTime, hasSignal)`を生成し、Core Audio process tapでsystem audioを取る。
- `LiveAudioChunkStream(bufferingNewest:)`がsubmitted/dropped chunks・frames・audio durationを計測する。
- `LiveCaptionEngine.run(chunks:localeIdentifier:eventHandler:stabilitySleeper:)`が
  `LiveAnalyzerInputConverter`を介してSpeechAnalyzerへ流す。
- `LiveCaptionSegmentStore.applyVolatile`と`applyFinalized`が別APIで、volatileはchannelごとに1本、
  finalized history・translation jobとは分離される。
- `VolatileStabilityFinalizeScheduler`は`thresholdSeconds`、`minimumTextLength`、
  `minimumRangeDurationSeconds`、current/fired signatureを持ち、安定したvolatileからfinalizeを要求する。
- `LiveCaptionFinalizeDiagnostics`はfinalize要求と対応finalのlatency、no-final timeoutを追跡する。
- `SilenceFinalizeTimeoutRecoveryGate`はcaption event観測、stall、timeout後のnon-silent入力秒数を状態に持つ。
- 翻訳は`LiveTranslationEngine` actorと独立queueで、depth、oldest lag、latency、連続失敗、
  session reset、finalized/translation成功数を計測する。

上記は型名・field・log formatからの**静的推論**であり、private thresholdの既定値や実行時の
分岐率までは確定していない。一方、capture→SpeechAnalyzer→volatile/final storeという主経路、
bounded input、finalize/recovery/translationの責務分離は複数の独立symbolで直接確認できた。

## 公開再現実装`vo`から確認できた成立条件

MIT公開source(SRC-53)はKanaryのsourceではないが、同じApple APIで軽いlive字幕を成立させる
再現可能な比較対象である。

- 1 channelごとに`AudioSource → AVAudioConverter → SpeechAnalyzer + SpeechTranscriber`を
  同じSwift process内で直結する。
- `reportingOptions: [.volatileResults, .fastResults]`とaudio time range、transcription confidenceを使う。
- captureを先に開始してからanalyzerをprepareし、約1.5秒のANE compile中の語頭をstreamに保持する。
- volatileはlive regionだけを更新し、JSONL・translation・確定履歴へ流さない。
- translation modelは先にprepareし、finalized chunkだけを最大4並列で訳す。到着順が逆でも
  renderer actorがsource順にcommitする。
- 複数localeが必要なときだけtranscriberを並列起動し、最初のfinalから最大300ms待って
  audio range overlapとconfidenceでwinnerを選ぶ。単一localeはtimerなしのfast pathである。
- mic/system channelは別analyzerで並行し、共有するのはsequence counterとrenderer actorだけである。
- file再解析はcapacity 8のbounded analyzer inputでbackpressureをかける。live captureはwall-clockで
  paceされるが、Kanaryはさらに`bufferingNewest`とdrop metricsを持つ。

## 現行engineとの差

```text
Kanary / vo
CoreAudio Float buffer ─→ native converter ─→ SpeechAnalyzer async input/results
                                              ├─ volatile ─→ live-only store ─→ UI
                                              └─ finalized ─→ history ─→ translation queue

現行local
CoreAudio Float ─→ 手書き16k PCM16変換 ─→ stdout ─→ Node frame/journal/copy
                 ─→ 400ms timer ─→ 最大10秒WAV化 ─→ HTTP ─→ whisper batch再decode
                                                     ├─ partial ─→ UI + 即時速報翻訳
                                                     └─ VAD無音700ms後 ─→ final再decode
```

現行sourceの直接根拠は次のとおり。

- `scripts/audio-tap.swift:109-155`がFloatを手書き線形補間で16k PCM16へ変換し、800 sample単位でstdoutへ書く。
- `src/main/pipeline/capture/systemTap.ts:11-26,110-173`がNodeで50ms frameへ再構成する。
- `src/main/pipeline/stt/streamingSession.ts:27-34,61-63,144-173`が400ms timerごとに最大10秒の
  tailをWAV化し、file inferenceを投げる。
- `src/main/config.ts:145-167`がchannel別Whisper process、400ms partial、10秒窓、700ms hangoverを定める。
- `src/main/listen.ts:1866-1883`と`pipeline/translate/provisional.ts:103-120`により、最初のpartialを
  即UI表示し、その不安定な全文をただちに速報翻訳へ投入する。

50ms PCM frameとNode IPCは追加copyではあるが、今回の測定では最大の遅延源ではない。
支配項は、増え続ける音声窓をbatch modelへ再投入する計算量、VAD 700ms、final用の追加推論である。

## 同一音源ベンチ

英語speech assetだけが導入済みだったため、16kHz mono PCM16の合成fixtureを実時間で供給した。
Appleは撤去前helper(commit `a66c3ba`)をmacOS 26.4で再buildし、
`volatileResults + fastResults`を使用した。Whisperは現行`StreamingWhisperSession`を別portで起動した。
値はprocess/model ready後のaudio投入開始を0とする。`final lag = first final - fixture duration`。

| fixture | duration | engine | ready | first volatile | first final | final lag | final |
|---|---:|---|---:|---:|---:|---:|---|
| `seq-en.wav` | 3,066ms | Apple | 90ms | 1,024ms | 3,185ms | 119ms | exact |
|  |  | Whisper | 626ms | **653ms** | 4,082ms | 1,016ms | exact |
| `en2.wav` | 2,740ms | Apple | 99ms | 1,023ms | 2,879ms | 139ms | exact |
|  |  | Whisper | 618ms | **657ms** | 3,668ms | 928ms | exact |
| `en3.wav` | 2,878ms | Apple | 87ms | 1,022ms | 2,995ms | 117ms | exact |
|  |  | Whisper | 620ms | **641ms** | 3,811ms | 933ms | exact |
| **median** | — | Apple | **90ms** | 1,023ms | — | **119ms** | 3/3 exact |
|  | — | Whisper | 620ms | **653ms** | — | 933ms | 3/3 exact |

反証も含む。Whisperはfirst partialだけなら約370ms早い。Apple採用を「最初の文字が必ず速い」から
正当化してはいけない。差はその後で、Whisperは`a quarter`、`skyrocketed`、`The contrary`などへ
一時的に逸れながら約400msごとに全文を置換した。Appleは約1秒ごとのburst内でprefixを細かく伸ばし、
3本とも末尾から140ms以内にexact finalへ固定した。体感上の「スパスパ」は初出だけでなく、
更新の単調さ、確定の速さ、確定後に表示が動かないことから生じる。

idle時のRSS実測は、Whisper 1 laneが`1,842,192 KiB`、同じrunのNode hostが`127,248 KiB`。
製品はremote/myの2 process設計なので、Whisperだけで概算約3.5GiBになる。Apple側はhelper
`17,904 KiB`、そのrunに対応するlocal speech XPC `59,968 KiB`だった。常駐CoreSpeech daemonを
含めても観測process群は約104MiBで、OS共有serviceを単純加算できない点を差し引いても桁が違う。

### 計測の限界

- 合成英語3本だけで、雑音、遠距離、固有名詞、日英混在、実会議speakerを含まない。
- Apple側は旧helperであり、Kanaryのstability finalize/recoveryやnative capture直結を含まない。
- `ready`はprocess内model準備後。初回asset download、cold boot、2 channel同時負荷は別測定が必要。
- ここまでの初回調査では日本語assetを導入しなかった。下の実装再検証では、明示的な
  実機試験の一環として日本語・英語を導入した。

## 実装と再qualification(2026-09-04〜05)

### 実装した境界

- `stt-apple.swift`を`SpeechTranscriber(.volatileResults,.fastResults)`の常駐streaming helperとして新規実装。
  PCM16/16kHz/monoは50ms chunkでanalyzerへ渡し、入力停止を補う偽無音は生成しない。
- provider capabilityで`volatileTranslation=final-only`と`lowLatencyFinals=true`を宣言。volatileは表示するが
  速報翻訳へ送らず、finalは話者embeddingを待たず`S?`で即時確定する。
- LocalとBoost縮退はexact localeの対応・導入・TCC許可をprobeし、全て成立時のみApple。
  `auto`、不明、未導入、非対応、Apple起動失敗はWhisperへフェイルオープン。
- asset取得とSpeech Recognition許可は既存の明示的な端末内言語準備操作に限定。会議Startから分離した。
- appとhelperの両方へ`NSSpeechRecognitionUsageDescription`を埋め込み、`stt-apple`を
  source SHAとbehavior marker付きの11番目の必須native helperにした。

### 同一PCMの再ベンチ

macOS 26.4 / Apple Siliconで日本語`ja-JP`と英語`en-US`のSpeech assetを導入し、
TCC許可済みのapp bundle文脈で新helperへ16kHz PCMを50msごとに実時間供給した。
Whisperは同じPCMを現行`StreamingWhisperSession`へ供給した。`first partial`は音声供給開始後、
`final lag`は最後の50ms chunk供給後からfinalまでとした。

| fixture | language | duration | Apple ready | Apple first partial | Apple final lag | Whisper ready | Whisper first partial | Whisper final lag | final |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| `seq-ja.wav` | ja | 3,509ms | 101ms | 1,100ms | 189ms | 828ms | 648ms | 1,010ms | 両方exact |
| `ja2.wav` | ja | 3,960ms | 90ms | 1,108ms | 203ms | 619ms | 640ms | 960ms | 両方exact |
| `seq-en.wav` | en | 3,066ms | 121ms | 1,115ms | 224ms | 619ms | 643ms | 1,018ms | 両方exact |
| `en2.wav` | en | 2,740ms | 95ms | 1,109ms | 187ms | 618ms | 653ms | 921ms | 両方exact |
| `en3.wav` | en | 2,878ms | 86ms | 1,115ms | 203ms | 619ms | 633ms | 919ms | 両方exact |
| **median** | — | — | **95ms** | 1,109ms | **203ms** | 619ms | **643ms** | 960ms | **5/5 exact** |

解釈は明確である。Whisperは最初の文字だけは約466ms早い。その代わり、Appleはprocess readyが
524ms早く、発話末からfinalまでの中央値を960msから203msへ**757ms / 79%短縮**した。
Whisper partialは`a quarter`、`skyrocketed`、「来週の記事」、「契約7日」などを途中表示したが、
Appleはprefixに近い更新から早くfinalに固定した。「スパスパ出る」体感の主因は、初出ではなく
この安定性と確定遅延の短さである。

### 長時間・resourceの点検

- Appleは30秒/480,000 frameの実時間入力を2回完走。`inputFrames == analyzerFrames == 480000`でdrop 0、
  helper crash 0。経過は31.4〜31.5秒で、音声timelineを実時間から遅らせていない。
- Whisperも30秒入力を完走した。ただし短い音声の反復fixtureなので、このsoak転写は品質判定に使わない。
- 点観測RSSはApple helper約19MiB、Whisper 1 lane約1.82GiB。AppleはOS共有speech service/ANEの
  専有量をこの値では表せないため、総使用量の厳密な比ではない。Whisperは2 lane設計のため、
  model processだけで概算3.6GiBとなる。

### ビルド・回帰検証

- `npm run typecheck`: PASS。
- S62関連の9 files / 106 tests: PASS。
- 全suiteは作業開始前から削除されていた`phase8-evidence.json`依存testのみ除外し、
  **218 files / 1,996 passed / 2 skipped**。localhost/Unix socketを使うtestも通常macOS権限でPASS。
- `build:native:required`で11 helperを全再生成し、source SHA、behavior marker、minos 26.0を検査済み。
- Personal artifactを生成し、deep strict署名、Hardened Runtime、audio-input entitlement、
  appの`NSSpeechRecognitionUsageDescription`、同梱`stt-apple`/manifest/embedded Info.plistを確認。
- root `check-docs` は上記の既存削除に含まれる
  `test-results/runtime-audio/start-button-real-transcript.png`参照不整合1件で停止。
  今回のSPECS test-column整合は3/3 PASSで、既存削除は復元・変更していない。

### 残る受入gate

- 日英混在、雑音、遠距離、複数話者、固有名詞を含む実会議corpusのblind比較。
- remote/my同時の60分soak、device切替、helper kill、asset欠落からの自動縮退。
- signed Personal/Commercial artifactの初回TCC、asset準備、再起動後の自動選択。

これらは未評価言語への品質主張を禁ずるgateであり、導入済みexact localeだけに閉じた
自動選択を妨げるものではない。

## 旧Apple撤去判断の再評価

2026-08-14の撤去判断は当時は妥当だった。日本語・英語混在でAppleが最下位となり、無音を
250msごとに注入するkeepaliveが反復幻覚を増やし、`auto` localeを持たないことが要件と衝突した。

ただし現在は二つの前提が変わった。

1. remoteは具体的な`meetingLang`、meは具体的な`myLang`からsessionを作る。旧資料の
   「自分channelは常にautoなのでApple不可」は現在のsourceと一致しない。
2. Kanary 3.5.0と`vo`は、locale不明を無理に単一transcriberへ任せず、明示locale fast pathか、
   少数localeの並列transcriber + confidence arbitrationで解いている。

復元してはいけないのは旧実装そのものである。特に、capture停止と時刻gapを同じ扱いにする
ゼロPCM keepalive、16k Node streamの後ろへさらにconverter processを足す構造、AppleだけVAD・
noise gate・restart契約を欠くprovider、asset downloadを会議Start中に始める挙動は再採用しない。

## 初回提案architecture v5(現在はS62としてPhase 0〜1実装済み)

### Phase 0 — shadow providerと計測面

製品挙動を変えず、`JIDO_STT_ENGINE=appleSpeech`だけで起動できるexperimental providerを作る。

- `SpeechTranscriber`は明示BCP-47、`volatileResults + fastResults`、audio time range、confidence。
- speech assetはSettings/起動前prepareで導入状態を示す。会議Startはdownloadを待たない。
- eventへ`capturedAt / analyzerFedAt / providerEmittedAt / renderedAt / finalizedAt`とaudio rangeを付け、
  `first-voice→first-volatile`、`end-of-speech→final`、revision回数、drop、queue lagを記録する。
- provider capabilityを`supportsAuto / ownsEndpointing / emitsVolatile / emitsAudioRange /
  requiresInstalledAsset`として宣言し、Appleだけ前処理装備が欠けても「動く」状態を禁止する。
- remote/myを独立sessionにし、片方のprepare・finalize・翻訳が他方を待たせない。

### Phase 1 — 字幕状態を二層化

`SttEvent.isFinal`だけで全consumerを駆動せず、意味を明示する。

```text
volatile event ─→ VolatileCaptionStore(laneごとに1本、上書き、非永続) ─→ CaptionRail
       │
       └─ stable signature + silence ─→ finalize request / provider final
                                        └─ FinalizedTranscriptStore(append/upsert)
                                             ├─ translation
                                             ├─ minutes
                                             ├─ diarization
                                             └─ meeting log
```

- raw volatileは即表示するが、翻訳へは流さない。最初の2〜3文字や一時的なhallucinationを
  翻訳modelへ増幅させない。
- 同じtext + audio rangeが一定時間変わらず、最低文字数/最低rangeを満たしたときだけfinalizeを要求する。
  threshold値はKanary binaryから推測せず、日本語実会議で決める。
- silence finalizeに対応finalが来ない場合はtimeoutを記録し、次のnon-silent入力でanalyzerを再構築する。
- finalの翻訳はlane別queueで行い、結果順が逆でもsegment identityで正しいsourceへ結び付ける。
- 速報訳が必要ならraw volatileではなくstable prefixだけをlatest-winsで訳し、final訳が同じIDを置換する。

### Phase 2 — native captureとanalyzerの融合

Phase 0でApple優位が確認できてから、system tap/mic captureとSpeechAnalyzerを同じnative runtimeへ寄せる。

- Core Audio callbackではowned buffer化とnonblocking enqueueだけを行い、recognition/UI/IOを実行しない。
- sourceのFloat/native sample rateを`AVAudioConverter`でanalyzer best formatへ1回だけ変換する。
- text eventは専用fdのNDJSONまたはXPC、録音/journal用PCMは別fdにし、textとaudioのbackpressureを分離する。
- analyzer入力は有界latest bufferとし、normal runでdrop 0をgate化する。overflow時は失ったaudio rangeを
  明示し、古いPCMを高速追走してlive表示を何秒も遅らせない。
- AudioJournalと録音は残す。native ASR停止がcapture/recordingを止めないCORE-2を維持する。

### Phase 3 — 選択規則

qualification後の候補規則は次で、現行cloud Boostは変更しない。

| 状態 | live STT |
|---|---|
| Boost active | OpenAI/relayの現行provider |
| Local、macOS 26、明示locale、asset導入済み、qualified pair | Apple SpeechAnalyzer |
| Local、`auto`またはasset/locale未対応 | Whisper fallback |
| Apple runtime stall/crash | journalを保ったままApple再起動、上限後Whisperへ明示縮退 |
| 過去録音の高品質再解析 | liveとは別policy。Whisper/Appleをcorpusで選ぶ |

多言語autoは、UIで候補言語が2〜3個へ絞れている場合だけ`vo`型の並列transcriber + confidenceを
実験する。12言語同時起動のような無制限fan-outは行わない。

## 残るPromotion gate

同じ実会議corpusをcurrent Whisper / Apple Phase 0 / cloudでblind比較し、次をすべて満たすまで
local既定を変えない。数値は設計目標であり、今回の3 fixture実測を品質保証へ外挿しない。

| gate | Apple experimentalの受入条件 |
|---|---|
| latency | first visible p95 ≤1.2s、end-of-speech→final p95 ≤350ms、translation first line p95 ≤1.8s |
| stability | 1 utterance当たりの非prefix大幅revisionを測定し、Whisperより少ない。final後rewrite 0 |
| quality | ja/en各実会議と日英固有名詞corpusで、製品合意CER/WERを満たしWhisperにnon-inferior |
| mixed language | locale切替、短い外来語、日英交互発話で重複/反復hallucination/全損 0 |
| resource | 2 channel + translationのSTT増分RSS p95 ≤400MiB、audio callback overrun/drop 0 |
| endurance | 60分×remote/my同時、device切替、10秒無音、長発話、asset missing、helper killで自動回復 |
| semantics | audio range単調、channel identity、final→translation対応、録音/journal不変をV11/V13で確認 |
| packaging | helper/entitlement/TCC/min OS/asset診断をsigned Personal/Commercial artifactで確認 |

## Adversarial convergence

### 1回目

| axis | 反論 | 判定 |
|---|---|---|
| A: architecture | Electron全廃やnative app全面改修が必要ではないか | 不成立。支配項はWhisper batch再decode。Phase 0はprovider境界だけで測れ、native融合は優位確認後に限定できる |
| B: semantic | raw volatileを翻訳しなければ訳が遅くなる | 一部成立。stable prefix laneを選択肢として残し、raw短断片の誤訳増幅とTTFTを実測で比較する |
| C: wrapper/distribution | Apple asset、locale、TCC、helper crashで配布時に壊れる | 成立。asset preflight、capability契約、signed artifact実機testをpromotion hard gateへ追加した |

### 2回目

- **新しい証拠要求**: 日本語asset導入後の実会議corpus、2 channel同時RSS、Kanary相当の
  stability finalize有無A/B、translation込みTTFT。合成英語の追加反復では新しい判断は増えない。
- **残る重大反例**: Appleの日本語実会議品質が旧ベンチ同様に劣る場合。これは設計で隠さず、
  Whisper fallbackを残し、Apple default promotionを中止する。
- **収束理由**: 上の反例を判定するPhase 0とhard gateが具体化し、同じ証拠なし反論の反復になった。

## 実装状態と次の検証

1. ✅ Phase 0: modern Apple provider、capability contract、エンジン選択、asset/TCC境界、配布helperをTDDで追加。
2. ✅ Phase 1: volatileのUI-only表示、final-only翻訳、低遅延finalの話者embedding非待機を実装。
3. ✅ 日本語/英語assetを明示的に準備し、5 fixtureの同一PCM A/Bと30秒stream integrityを実測。
4. ⬜ 実会議corpusのblind比較と60分×2 lane soak、signed artifact初回許可をリリース受入で実施。
5. ⬜ 上記profileでNode PCM境界がcopy/dropの支配項と判明した場合だけPhase 2のcapture融合へ進む。

## 2026-09-11 実会議中のMac全体の重さの切り分け

OWNER申告は「起動後、画面操作やMac全体が重い」。10:12〜10:17 JSTに、稼働中の
Personal appを停止せず観測した。会話本文・音声は証跡へ保存していない。
比較したsourceはengine `0bfda60`、実行artifactは`/Applications/自動通訳くん.app`、
`app.asar` SHA-256は`9ac52b7d41ce73bad6f88654dafc4eefaede80660ec274d79de9560d0ce9364c`。

- **確認済み**: lifecycle journal上のapp起動は前日22:38:58 JST、window-shownまでは約0.48秒。
  観測時は会議入力がactiveで、Whisper 2 processは当日10:04頃から稼働していた。
  今回の観測をコールド起動の再現とは扱わない。
- **確認済み**: `ps`で相手/自分の`whisper-server`各1本、`large-v3-turbo`、各8 threads、
  RSS各約1.8GiB。Appleの`stt-apple`常駐processは存在しなかった。同梱JSにも
  Apple readinessがinstalledのときだけ優先し、その他はWhisperへ縮退する分岐と、
  partial間隔400ms・入力窓最大10秒の設定が存在した。
- **確認済み**: `ioreg -r -c IOAccelerator -l`のDevice Utilizationは別時点の3観測で
  91%、95%、98%。10:13:12の`top`区間値はWindowServer 117.4%、Teams 103.9%、
  coreaudiod 50.9%、Mac全体のCPU idle 58.28%。processのCPU 100%は1コア相当。
  メモリ圧迫levelは1、同じtopの3秒区間でswap増分0。使用済みswap約25GiBだけを
  現在のメモリ不足の証拠にしない。
- **確認済み**: 3秒の`sample`でapp mainは主にイベント待ち。自分レーンWhisperは
  `whisper_full`→`ggml_metal_synchronize`→`MTLCommandBuffer waitUntilCompleted`を観測。
  相手レーンは別の3秒区間では推論を捕捉しなかった。2本が常時同時にGPUを占有したとはいえない。
  一時証跡は`/tmp/jido-sluggish-{main,gpu,whisper-remote,whisper-my}.sample.txt`。
- **確認済み・文脈限定**: 同梱`stt-apple probe ja-JP en-US`を通常権限の診断processから実行すると
  supported/installedは両言語true、authorizationはnotDeterminedだった。sandbox内の最初の
  denied/unsupportedは通常権限で再現せず、製品の権限状態の証拠から除外した。
  診断processと実appではTCCの責任主体が異なり得るため、appの許可拒否とは断定しない。

**推論**: GPUの高負荷下でWhisperの再推論と会議・画面描画が競合していることが有力な候補。
初期観測ではprocess別内訳を未取得だったが、下記のIORegistry差分でWhisperの寄与を確認した。
会議の停止、権限変更、モデル変更、app更新は行っていない。
**[OPEN]** 会議終了後に同じ画面・周辺app条件で入力ON/OFFのGPU差を測り、実appの子helperが
返すApple readiness/開始失敗を確認する。この比較前にGPU負荷の全量や縮退理由を確定扱いしない。


### 追加の確定根拠と修正（10:24〜10:43 JST）

- installed artifactのsourceは `df734c3d93a40438cdeaef32177ca12ddb43e30f`。
  再実装担当task `01a088ae-cc27-7c81-a4e5-27d530efc77b`のbuild receiptとasar hashを照合した。
- `AGXDeviceUserClient.AppUsage.accumulatedGPUTime`をowner PID別に合計し、10秒差分を2回観測。
  remote Whisperの割合は観測した全clientの正差分合計に対して58.73% / 61.46%。
  GPU全容量に対する利用率ではない。WindowServerは23.02% / 21.98%、my Whisperは両区間で増分なし。
  GPU飽和とWhisperの大きな寄与は確認済みだが、入力OFFとの比較は会議終了後に残す。
- Apple公式の認可説明（root情報源台帳SRC-51）はSFSpeechRecognizerだけを対象とし、
  SpeechAnalyzerには適用しない。installed helperは旧authorization=notDeterminedでも、
  `run --locale ja-JP --input-file /dev/null`がready237ms/exit0だった。
  これに対してJSのprobe parserがunknownを返し、正常なAppleを選択しない仕様バグを再現した。
- large既定はgit `0c2b024`（8/6）から存在。ARCHITECTURE §5aの高性能開発機・短い単発fixtureの
  実測は、一般の会議Macでの常時推論・画面共有との併用を支持しない。
- 担当taskによる履歴照合: 9/4 `f6dc4d2`で既定modeがcloud→local、保存mode尊重から
  Boostの明示稼働以外はlocalへ変わった。以前cloudだった利用者が端末内Whisperへ移る契機にはなるが、
  当時の実mode/導入日は未確認で、今回の発生契機とは断定しない。
  9/10 15:54バックアップと現artifactは同じWhisper設定/Apple認可gateで、Whisper server/cli・
  ggml/whisper全dylib・audio-aecのMach-O sectionは一致。raw署名hash差を演算実装変更と誤認しない。

**OWNER指示の修正**: Whisper既定を多言語baseへ変更。model managerのURL/SHA-256/期待size、
userData/dev/CLI/E2Eのpathと表示を更新し、旧large残存時もbaseだけを取得・選択する。
Apple probe consumer/Swift probe/prepareから旧SFSpeechRecognizer認可を撤去する。
入力のcapture権限、asset未導入/非対応/起動不能時のWhisper縮退は継続する。

**検証**:

- 事前回帰: 未確認/拒否/制限/未知/認可field省略、旧large残存時のbase取得など7件RED。
  修正後Apple/provider/model関連はPASS。型チェック・Personal compile・native source/hash検査PASS。
- 全体 `npm test -- --maxWorkers=1`: 254 files / 2374 tests PASS、6 filesはsandboxのsocket/Swift cache
  制限とworktreeの未配置資産により失敗。資産を揃え、失敗6 filesだけ通常権限で再実行し
  64 PASS / 1既存skip。失敗は残っていない。全体の未実行skipは8件。
- 製品WhisperModelManagerでbaseを公式URLから実取得し、147951465 bytesとSHA-256一致を検証。
  情報源はroot SRC-74。旧largeモデルファイルは削除しない。
- 修正後native `probe`: ja/en installed、zh supportedだがnot installed。
  導入済みjaの`prepare`はTCC要求なしに成功、空入力runはready113ms/exit0。
- 同一の既存合成JA fixture（3.509秒、56148 frames、PCM16/16kHz mono）をfileから入力。
  Appleはready133ms、first partial163ms、final250ms、input/analyzer frames双方56148。
  baseはCPUのみ2 threadsで総処理690.65ms。両者とも「来週の金曜日に予算のレビューを行います」を認識。
  fileの一括入力なのでlive遅延の測定ではない。合成1文の成功を実会議の精度保証へ外挿しない。

**未実施**: 稼働中appの停止・更新、実ボタンのfresh-install LE2E-19、会議I/O E2E、
一般Mac/長時間/2 laneの改善後GPU測定。現在の会議を維持するため、実音声検証はfile入力に限定した。
会議終了後に更新artifactを使い、ja/jaでApple helper 2本とWhisper不稼働、非対応localeでbase利用、
画面操作中のGPU負荷低下を確認する。これを終えるまでは「Mac全体の重さが解消」とは主張しない。

**追加の別修正**: 入力途絶後に同じpartial音声を400msごとに再推論する反例を担当taskが再現。
`streamingSession.ts`と回帰テストの修正は同taskが別worktreeで担当する。本変更には混ぜない。

証跡は `test-results/lightweight-local-stt-20260911/`（content-free計測と合成fixtureだけ）へ保存した。

開発本線には `c4cf20f` として統合済み。root `node scripts/check-docs.mjs`は既存の
`server/docs/v2/BASIC-DESIGN.md`から`DETAILED-DESIGN.md#56-区間確定write_usage_facts_batchmodeclose`
へのリンク切れ1件でFAIL（初期観測時と同一、深さWARN33件）。本修正による新規違反はない。
更新した公式情報源はroot台帳SRC-51/SRC-74。配布アプリへの反映は再実装担当へコミットと
native/model検証証跡を引き継ぎ済みで、稼働中appは未更新。

### Kanary 3.4.0 の静的解析と不要partialの修正（2026-09-11）

OWNERが端末内Kanary.appの静的解析を明示依頼した。対象は
`/Applications/Kanary.app` 3.4.0/build73、bundle ID `download.kanary`。
実行ファイルSHA-256は `dfed290d9fc12367928e4048143876ff67feadbb2558b0ede7c6d9ebcdbfa576`。
アプリ起動、ユーザーの設定・録音の参照、アプリ本体の外部送信は行っていない。

`KanaryRecordingTranscribe.framework`のdyld importsから、SpeechTranscriberの生成/results、
SpeechAnalyzerのstart/finalize/cancel、timeIndexedProgressiveTranscription、
AssetInventoryによる対応言語・導入状態確認・準備を確認した。
UI側も同frameworkのLiveCaptionEngine.runを参照する。29 Mach-Oの限定symbol/marker探索では
Whisper/ggml/WhisperKit/DictationTranscriber/SFSpeechRecognizer参照を検出していない。
CoreML/NeuralEngineの手掛かりは別の話者分離helperと同梱FluidAudioに集中する。
**静的な参照は実行された経路・ANEでの実行率・負荷改善率を証明しない**。
署名のdeep/strict検査はinvalid signatureで、配布原本との同一性も未確認。

設計へ採用する点は、既存SpeechAnalyzerの言語資産確認を正しく行い、音声を逐次投入して
速報と確定の結果を受け取ること。CoreML/ANEの文字列を根拠に別の大型モデルを追加しない。
公開情報の正はroot情報源台帳SRC-51/SRC-52、ローカル証跡は
`/tmp/kanary-static-inspection-20260911.json`と`/tmp/kanary-stt-import-evidence-20260911.txt`。

加えてStreamingWhisperSessionのタイマーは、VADが発話中のまま入力が止まると
同じPCMを再解析していた。500ms合成PCMを一度渡す4秒相当の試験では、修正前10回、
新規音声時刻が進んだときだけpartialを投入する修正後1回。終了時のfinalは別途実行する。
この条件は実会議中に起きたと断定していない。仕様はS1-11、原因と適用範囲はAP-03。

- 修正前: 両レーンの入力途絶、窓上限後の再停止、推論待ち中の重複の4反例RED。
- 修正後: streamingSession/inferenceScheduler/vadの29 tests PASS、型検査PASS、独立レビューでblockerなし。
- 全ユニット試験も実行。初回の7ファイルは未配置native/modelまたはsandboxのsocket/Swift cache権限で失敗。
  既存assetを参照し、同じ7ファイルを通常権限で再実行して83 PASS/1 skip。未解消のtest failureなし。
- root文書検査は既存server `BASIC-DESIGN.md` のanchor不在1件で失敗。この変更によるリンク切れはない。
- 証跡: `/tmp/stt-partial-work-{red,green,full,environment-recheck,types}.log`、
  `/tmp/stt-partial-work-review.txt`、`/tmp/stt-partial-root-docs.log`。
- 実機全体のCPU/GPU、2レーンの字幕遅延、品質と配布appへの反映は別の実機測定と統合artifactで判定する。

## 2026-09-11 低負荷・速報字幕・確定議事録の全体再設計計画

**状態: 独立レビューの修正を反映し、実装へ進む。** OWNERは計画→第三者レビュー反復→実装→テスト→masterコミット・
アプリ更新までを明示許可した。既存の発話機能を保持した統合基点は`codex/shortcut-design`
`2cef8bd`。以下はその構成に適用する計画であり、性能の達成報告ではない。
Teamsは会議アプリの一例で、Teams固有APIや個別連携は導入しない。

### 成果と制約

1. 発話中の原文を目で追えること。字幕を出すために翻訳・話者推定・要約・書込み完了を待たない。
2. 後着の確定・訂正・撤回を反映し、保存した文字起こしと議事録が同じ根拠を参照すること。
3. 会議アプリ、ブラウザ、画面共有のためにCPU/GPUの余力を残すこと。largeモデルは取得経路にも
   インストール後の運用にも残さず、ユーザーが指定した端末内の旧モデル実体も削除する。
4. 効率化のために音声を捨てたり、未処理の発言を要約済みと見せたり、精度低下を隠さない。
5. 既存の録音opt-in、raw音声保存契約、世代境界、レーン独立、通訳中の入出力復旧を保つ。

### 現状DFD（ソース確認済み）

```mermaid
flowchart LR
  OS[OSの会議音声] --> Tap[音声取得 native]
  Mic[実マイク] --> Feed[マイク取得 native]
  Tap --> PCM[Node 音声時計・分配]
  Feed --> PCM
  PCM --> AEC[AEC native]
  AEC --> PCM
  PCM --> STT[SpeechAnalyzer native または Whisper]
  STT --> Listen[ListenPipeline 正規化・採否・結合]
  Listen -->|partialを都度IPC| UI[App全体state・全履歴sort・行再描画]
  Listen -->|final| Maps[複数Map・ContextStore・SessionLog]
  Maps --> Translation[翻訳 queue]
  Maps --> Live[LiveMinutesGenerator]
  Live --> Detailed[DetailedMinutesGenerator と共有cache]
  Live --> Context[別のMeetingStateExtractor]
  Maps --> Save[停止時 MinutesGenerator]
  Save --> Detailed
  Save --> Edit[LocalMinutesFinalizer]
```

- 正しい土台はすでにある: native capture、真のstreaming STT、partial/final区別、
  音声時計、世代識別、確定のみ保存、原文根拠の要約、Live/保存用の共有cache。
- 問題は実行と更新の所有者が揃っていない点。原文一文字で全履歴をsortし、確定済み行も描画する。
  200確定行＋速報1行の実React回帰では、速報1文字の変更で201行分の表示計算が走った。
  同一partial/translation通知でも新しい配列を返す反例もRED。
- Whisperの同一PCM再解析は既修正。Appleの旧API認可gateとlarge既定も既修正で、
  installed artifactへは未反映。これらを「現行設計が完成した」根拠にはしない。
- AECは起動readyの猶予とフレーム返却期限を混同する反例、device状態は2秒ごとのhelper起動を確認中。
- 議事録は毎partialで生成されているわけではない。現configは開始5分後/最短5分間隔。
  ただし同じ確定原文からの追加の会議状態抽出、表示粒度変更と再抽出の境界、訂正によるcache失効範囲を整理する。
- PCMはNode/native間を往復している。回数だけで支配的な負荷と断定せず、コピー量・時間を測る。

### Kanaryとの比較（同一性・不明点を保持）

| 項目 | Kanary 3.4.0/build73の静的確認 | 自動通訳くんの現状 | 採用する方針 |
|---|---|---|---|
| 認識 | LiveCaptionEngine、SpeechAnalyzer/SpeechTranscriber、progressive結果を参照 | 同じApple APIは実装済み。旧認可gateで迂回していた | 既存Apple経路を主経路として正常に通す |
| 音声と表示 | native録音/文字起こしframeworkとUIの参照境界 | 音声はnative、分配/確定/UI更新がNode側で広く連動 | 音声、字幕、確定、背景処理の所有境界を明示する |
| 言語準備 | AssetInventoryと対応/導入localeを参照 | probe/prepareは既存。旧認可gate修正済み | 会議前に準備し、開始時の不要downloadを避ける |
| Whisper | 調査した29 Mach-OにWhisper系参照なし | 軽量baseの縮退を保持 | Apple利用時にWhisperを常駐起動しない |
| ANE | CoreML/NeuralEngineの手掛かりは話者分離helperに集中 | AppleのOS内部実行先は直接指定していない | ANE専用実行やKanaryの利用率を推測しない。OS側の負荷も測る |
| 最終議事録 | 今回の静的解析では確定していない | 原文chunk抽出、Live、最終編集がある | Kanaryの未確認実装を想像してコピーせず、製品要件で設計する |

静的symbolは実行頻度、全処理の順序、実際のCPU/ANE比率を証明しない。
詳細な根拠とartifact同一性の限界は直前節、公式情報はroot台帳SRC-51/SRC-52を参照する。

### 目標DFD: 速報・確定・背景の責務を分離する

```mermaid
flowchart LR
  Input[OS音声とマイク] --> Audio[音声runtime: 取得・時計・AEC]
  Audio --> Recognize[レーン別Streaming認識: Apple優先]
  Audio -. 録音opt-in時だけ .-> Raw[既存のraw録音]
  Recognize -->|暫定結果| Draft[速報の最新状態]
  Draft -->|変化した発話だけ| Caption[字幕表示]
  Recognize -->|確定・訂正| Commit[確定結果の単一更新口]
  Commit --> Ledger[確定原文と改訂番号]
  Commit -->|同じ発話を置換| Caption
  Ledger -->|必要な言語だけ| Translate[翻訳]
  Ledger -->|変更された根拠だけ| Background[低優先度の背景処理]
  Background --> Facts[根拠付き抽出結果とcache]
  Facts --> Live[ライブ議事録と会議文脈]
  Facts --> Final[終了後の最終編集・保存]
  Ledger --> Final
```

**速報経路**は推論結果から表示まで直通とする。重複イベントは無操作、同一描画周期の
暫定更新は最新値へ集約できるが、final/remove/世代変更の順序は保持する。
全原文を再解析することと、画面に出せない中間の暫定描画を省くことを区別する。

**確定経路**は会議ID・lane・発話ID・revisionで一度だけ受理する。
原文の結合・撤回・修正は同じ更新口を通り、表示、保存、翻訳、議事録の失効先を一緒に決める。
現在のMapを単に一つへ寄せるのではなく、正本と音声照合用/再試行用の派生索引を明確にする。

**背景経路**は原文revisionが変わったときだけ必要な根拠chunkを処理する。
字幕の暫定更新・表示粒度変更・同じstatusの再通知でモデルを呼ばない。
Liveと保存版は既存の根拠付き抽出cacheを共有する。会議文脈のdomain/terms/flowは意味が異なるため、
既存MeetingStateExtractorを保持し、同一入力の重複排除と実行中要求の共有を行う。
会議全体を毎回最初から再要約する設計にせず、保存時も未処理/変更部分を処理して最終編集する。
更新の粒度と背景処理の頻度は字幕遅延・CPU予算に従い、変更内容を失わず後回しにできる構造にする。

2026-09-11の録音検証を踏まえ、背景の言語処理は次の責務へ分ける。
Apple FMの生成指示やschema順だけでは英語原文から日本語要約が安定せず、同じ原文を何度も
再要約する修復が負荷と未完成を増やした。生成済み本文の別言語だけを、既存Apple Translationの
議事録専用laneで修復して再検査する。字幕の翻訳laneとは共有せず、速報経路に待ち合わせを加えない。

```mermaid
flowchart LR
  E[確定原文と根拠ID] --> G[要約・最終編集]
  G --> V[構造・根拠・本文言語の検査]
  V -->|適合| C[成功cacheと議事録]
  V -->|別言語の生成本文だけ| T[専用Apple翻訳]
  T -->|各draft一度だけ再検査| V
  V -->|修復後も不適合・期限切れ| F[成功部分を保持して未完成を明示]
```

翻訳対象は要約・見出し・本文等の既知fieldだけで、原文・根拠ID・話者・owner・期限句は変えない。
同じ応答内の同文は一度だけ訳す。localの要約生成は初回と不足根拠の補完の最大2回とし、
言語だけを直すためのFM再要求を置換する。300秒の終了期限、元根拠との検査、成功cacheだけを
再利用する原則は変えない。具体的採否は下記の録音による生成・表示・負荷検証で決める。

### 目標シーケンス: 発話から訂正・保存まで

```mermaid
sequenceDiagram
  participant A as 音声runtime
  participant S as Streaming STT
  participant U as 速報字幕
  participant C as 確定更新口
  participant L as 原文台帳
  participant B as 背景処理
  A->>S: 取得した新規PCMを順番に投入
  loop 発話中
    S-->>U: 暫定結果の変更分
    Note over U: 更新行だけ表示。翻訳・要約を待たない
  end
  S->>C: 確定結果と音声時刻
  C->>L: 発話IDとrevisionで記録
  C-->>U: 同じ行を確定表示
  C-->>B: 変更された根拠を通知
  Note over B: 字幕とは独立。変更をまとめて低優先度で処理
  B->>L: 対象revisionの確定原文を取得
  B-->>U: 根拠付きの議事録更新
  opt 後着の訂正・撤回
    S->>C: 同じ発話の改訂または撤回
    C->>L: revision更新
    C-->>U: 対応する行を更新
    C-->>B: 影響する抽出結果だけ失効
    Note over B: 古いrevisionの生成結果を採用しない
  end
  Note over A,B: 終了時は音声を止め、残る確定を排出。背景処理完了と録音停止を分離
  B->>L: 最新原文と抽出結果を照合
  B-->>U: 最終議事録を保存・状態表示
```

### 再利用・再設計・書き直しの判断

| 境界 | 方針 | 対象・理由 |
|---|---|---|
| OS capture / AEC演算 / SpeechAnalyzer / Whisper base | 再利用 | 動く標準API・既存アルゴリズムを捨てない。生PCM・時計・gain契約を維持する |
| 音声helperの起動・ready・要求期限・デバイス監視 | 所有と状態遷移を再設計 | 起動待ちと送信後timeoutを分離。helperをフレームの期限ごとに作り直さない。状態変化だけを通知する |
| 字幕のstateと描画境界 | 更新方式を書き直す | App全体state→全履歴sort→全行描画をやめ、変更IDと表示範囲に処理を限定する。確定行と議事録を速報更新へ巻き込まない |
| 確定結果の更新・失効管理 | 共通の更新口を設計して置換 | `ListenPipeline`の確定/結合/撤回から派生状態へ出す経路を集約。別名の状態管理を追加しない |
| 背景生成のスケジュールとcache所有 | 共通の調整役へ再構成 | 既存の原文chunk抽出・validator・最終編集は再利用。重複要求、古いrevision、不要な全再生成を入口で防ぐ |
| PCMのNode/native往復 | 計測で移行範囲を決定 | 負荷予算を超える支配項ならcapture→AEC→Apple認識をnativeへ寄せる。Nodeは制御とテキストイベントを受け持つ。録音/時計/通訳境界を守る移行試験を先に用意する |
| Electron / OS音声API / ドライバ / サーバ | 全面置換しない | 全面改築が必要という証拠はない。今回の改善に不要な課金・通信・driver契約変更を含めない |

新しい大きな汎用queue、汎用event bus、独自音声認識、追加の大型モデルは導入しない。
標準機能と既存の境界を再利用して、所有者が二重になる旧経路を移行時に削除する。

### 計測と暫定合格線（達成は未確認）

| 指標 | 計画上の目標 / 測定方法 |
|---|---|
| CPU | macOS同様100%=1コア。本体＋全helperで無音待機平均1%以下、通常の2レーン認識で平均10%程度以下を目標。1分平均とp95/peakを併記し、全CPUコア数で割って小さく見せない |
| GPU / ANE | app関連clientとOS側の認識/LLMサービスも観測し、他app・OSの基準負荷からの増分を分ける。CPUが低いだけで合格にしない。ANE専用という未確認の説明をしない |
| 最初の字幕 | 実時間でPCMを投入し、発話開始→最初の表示p95 1秒以内を暫定目標。STT結果到着→画面更新p95 100ms以内。fileの一括入力速度で代用しない |
| 発話中の更新 | 長い発話・2人同時発話でも、最新の認識結果が画面へ継続的に届く。全履歴を毎回処理しない。中間更新の集約はfinal/removeの逆転や文字消失を起こさない |
| 正確性 | 同一音声で原文の欠落/重複/撤回残存0、重要固有名詞・数値・否定/訂正を確認。機械的な文字一致だけでなく原文と議事録の対応を確認する |
| 後段の整合 | 再送・結合・撤回・言語変更・Stop中の遅延応答で旧内容が復活しない。未処理の根拠数と生成の完了/未完了が一致する |
| 長時間 | 短い比較を先に行い、候補版で60分×2レーン、無音→発話、デバイス切替、起動/終了反復を検証。CPU/RSS/queue/helper数が累積増加しない |
| 縮退 | Apple利用時、Whisperの推論/常駐が0。assetなし/非対応時のbaseを別に測り、縮退の負荷超過を通常時の平均へ隠さない |

数値はOWNERの「非常に低負荷」「CPU10%程度」を測定可能にした暫定目標。
開発機はM5 Max/128GBであり、この機体だけの合格を一般Macでの証明とはしない。
実機が一台しかない条件ではその限界を残し、同じ計測を一般的な対象Macへ持ち出せる形にする。

### 実施順とレビューの収束条件

1. **設計レビュー**: 現状/目標DFD・上のシーケンス・所有者・移行範囲を独立レビューする。
   性能の不明点は小さい測定で決着させる。重大反例を計画へ反映し、変更した境界を再レビューする。
2. **基準計測**: 同じ合成/OWNER許可済みローカルコーパスでidle、capture、Apple2レーン、
   base縮退、字幕履歴増大、背景生成中を分ける。現在の計測runnerはbrowser側performance参照で
   中断しており有効な全体数値はまだない。先に計測器を直し、正例/負例と終了cleanupを確認する。
3. **縦に一本通す実装**: 既存音声処理を使い、認識→速報→確定更新口→原文保存までを新しい所有境界で通す。
   同じ入力で差分を測り、旧経路を残して二重動作させない。
4. **後段を接続**: revisionに従う翻訳/議事録失効と背景処理を接続し、抽出cache/最終編集を再利用する。
   表示粒度の変更と新しい根拠の処理を分離し、モデル呼び出し回数を比較する。
5. **負荷予算の確認**: まだCPU/GPUを支配するPCM往復がある場合はnativeへの集約を実施する。
   これは先のDFD内の音声runtime境界だけの移行とし、字幕/保存側の再設計をやり直さない。
6. **統合受入**: 回帰・実音声・実UI・長時間測定を実行し、残る重大反例へ限定して独立レビューを反復する。
   通った版をmasterと発話機能保持版へ統合し、更新artifactを作る。旧largeを削除し、
   再起動後も取得/選択されないこと、実アプリが新providerと最新コードを使うことを確認する。

終了条件は、速報/後段整合/低負荷の必要な挙動に実測証拠があり、重大な未解決問題がないこと。
レビュー回数やファイル数を達成指標にしない。コードの個別修正を積む前に、各変更がこのDFDの
どの所有境界を直すのかを示す。計画と実装の責務がずれたら計画と図を先に直す。


### 独立レビュー反映（実装着手判断）

設計整合性と性能計測を別の担当がコードまで追跡してレビューした。
下記を反映した方針について、整合性担当は実装可能、性能担当は受入条件補強後に着手可能と判断。
レビュー記録は `/tmp/design-correctness-review-20260911.json`、
`/private/tmp/meeting-performance-plan-review-20260911.md`。重大反例を実装と試験で解決する。

- **書込みのscope**: MeetingStateExtractorの待機中にresetすると旧応答が次会議へ混入する反例、
  local→cloud切替中の旧local応答がpreviousを復活させ、次のcloud要求へ旧状態を載せる反例を
  fake LLMで再現した。meeting/provider scopeをpreviousとContextStoreの書込み直前に検証する。
- **原文の意味的属性**: ID、本文、speaker、lang、音声時刻を原文の改訂対象とする。
  翻訳状態・送達結果・表示粒度は原文の改訂にしない。生成中の新規appendは、処理済みIDの原文が
  有効なら既存結果を採用し、新規分を未処理として残す。訂正/撤回は該当根拠を失効させる。
  すべてのappendで実行中の結果を破棄し、連続会話で永久に生成できなくなる設計にはしない。
- **更新口の範囲**: 通常STTに加え、Speakの同一ID送達補正、gate/arbiter撤回、後着echo除去を含む。
  原文変更と翻訳等の派生更新を区別し、表示だけが消えて保存/背景に残る経路をなくす。
- **音声監視**: AECの起動猶予1000msと、音声を待たせない200msのraw返却期限を分離する。
  audio-setupの2秒timerは復旧再試行と再起動上限の解除も担うため消さない。
  既存helperの読み取り専用常駐status経路でfresh readを返し、繰り返すspawnだけを削除する。
  デバイス切替前・復元後の検証はfresh one-shotを維持する。
- **測定scope**: 注入runnerは実capture/AECを通らない部分ベンチと明記する。
  異なる合成発話を両laneへ投入し、lane別ingest/consumed/finalと実providerを検証する。
  実capture/AECは別試験で測る。最初の成功した部分ベンチはbase縮退でありApple結果ではない。
- **CPUの計測漏れ**: サンプル間に終了するhelper、OSの認識/LLMサービスを別途含める。
  既知のCPU workerを負例として検出できることを確認する。平均値の分母を全コアへ広げない。
- **字幕遅延**: 発話開始、STT結果、該当lane/ID/改訂のDOM更新・paint近似を対応させる。
  末尾行のMutationObserver回数を字幕遅延へ読み替えない。入力pacingの遅延も記録する。
- **実音声と品質**: OWNERコーパスの本文をstdout/ログへ出すJIDO_E2Eの経路へ直接流さない。
  既存content-free corpus gateはWhisper/AEC/Apple翻訳の評価で、Apple STTやUI、議事録を
  評価していない。主経路のAppleと確定訂正→保存版は別に試験する。原音と期待値を変更して
  不一致を隠さない。欠落/重複0は輸送・受理・保存の不変条件とし、認識誤り率とは区別する。
- **測定窓**: 起動直後、停止中idle、会議中無音、発話、5分後の背景生成、Stopの最終排出、
  次会議再開を含む。60分試験では背景生成が複数回動いたことも確認する。

この補強により実装着手を妨げる未決定の設計問題はない。実機数値はまだ未達成/未確認であり、
以後の変更は上記境界に沿って実装・反例確認・差分測定し、重大所見が残る境界だけ再レビューする。


### 原文IDの保持と確定単位の再検討（実装レビュー反映）

同一IDの訂正を既存mergeへ渡すと旧文と訂正文を連結する反例、A+BをAのIDへ結合した後の
B訂正で旧Bが残る反例を独立レビューが再現した。構成元Mapを追加して結合を守る案も比較したが、
構成元ごとのcloud公開scope、provider翻訳との対応、話者/言語変更時の分割へ状態管理が拡がる。
そのため**受理後の異なるIDの原文結合を廃止し、原文・翻訳・文脈・保存イベントを同じ発話IDで保つ**。

意味の通る確定単位は認識側の既存機能で作る。Appleは350msの文字安定タイマーによる強制確定を
廃止しnativeの確定結果を使う（速報は即時表示）。Whisperは既存VADと発話長制限、cloud相手は
既存の確定前TranscriptAssemblerを再利用する。受理済みfinalの全文を、後から別IDのfinalが来るたび
連結して再翻訳する旧経路を削除する。同じIDの再送は無操作、訂正は置換、撤回は削除とする。

独立レビューはこの限定方針で実装可能と判断。Appleの長い連続発話でstdinを閉じなくてもfinalが
届くこと、cloud自分レーンの否定をまたぐ分断で訳意が反転しないことを実装受入で確認する。
必要なら後者は既存の確定前Assemblerを同レーンへ適用し、受理後mergeへ戻さない。

### 速報と確定の認識設定を分ける（2026-09-11実測に基づく改訂）

公開した日英8台本で、fastResultsは初回速報約1.1秒だが日本語の100万円を1000万円とする
誤りを再現した。fastResultsを外すと8件の意味条件を満たす一方、初回速報は4〜7秒になった。
Whisper baseのfinalだけbeam 5へ変える試作は、日本語2件の単語誤りを解消せず撤回した。
大型モデルへ戻さず、Appleの速報用と精度優先用を分ける。

```mermaid
flowchart LR
  PCM[既存capture・AEC後のPCM] --> Convert[レーンごとに1回だけ形式変換]
  Convert --> Fast[Apple速報解析器]
  Convert --> Accurate[Apple精度優先解析器]
  Fast --> Draft[未確定字幕の更新]
  Accurate --> Commit[正確なfinalだけ確定]
  Draft --> Projection[発話IDと音声区間の対応]
  Commit --> Projection
  Projection --> UI[同じ字幕行を確定・残る速報を保持]
  Commit --> Existing[既存の原文保存・翻訳・議事録]
```

同じSpeechAnalyzerへ2つのTranscriberを入れる試作は、後のmodule設定に両方が揃う挙動だった。
別々のSpeechAnalyzerなら同じPCMを共有して設定が独立した。各3回の公開短音声で、速報中央値は
単独1071ms/独立2解析器1071ms、helper自身CPUは1.52%/2.28%、max RSSは18.63/19.39MiB。
OSの共有認識サービスはこのCPUに含まれず、アプリ全体の負荷合格とは扱わない。
39秒の反復ではEOF前にも精度優先finalが3回届いた。実測ファイルは
`/tmp/jido-dual-transcriber-20260911/`。これらは当該OS・合成音声での観測である。

実装境界はnative helper内の解析器2つと、既存AppleSttEventMapperの字幕投影だけとする。
PCM変換は共有し、認識結果は別に受け取る。速報側のfinalも未確定字幕として扱い、保存・翻訳を
起動しない。精度優先側はfinalだけを出力する。Whisperの追加稼働、音声の再投入、全会議の再認識はしない。

両解析器の区間端は120〜180msずれる例があり、同じ区間分割を仮定しない。
確定済みの速報tokenは音声時刻で確定prefixを除き、残るsuffixを次の未確定行へ引き継ぐ。
nativeのvolatileには全文1個の粗い時刻しかない場合があるので、時刻から文字位置を推測しない。
精度優先finalがこの粗い速報区間を横切るときだけ、速報側のtoken時刻が得られるまで確定の公開を待つ。
待つ間も新しい速報を表示する。古い速報が後着して確定prefixを復活させることを禁止する。
EOF/flushは両解析器へ伝え、両方の残る結果を排出してからhelperを終了する。

受入は、金額訂正・複数速報区間をまたぐ確定・粗いvolatileとの交差・遅い旧結果・同文再送の反例、
8台本での速報/意味品質、長時間の両レーン負荷で確認する。この改訂の実装・実測は進行中。


設計レビューの反例を追加し、fast確定済境界がaccurateの最後の音声tokenを覆うまで公開を待つ
条件へ補強した。末尾無音の差で待ち続けないよう、速報のcutとaccurateの公開済endは別に持つ。
終了・異常時は保留した正確な原文を先に公開する。語位置の推測や追加の音声再認識は不要だった。
製品adapter経由の日英8台本は全件の意味条件PASS、初回速報1062〜1069ms、発話終端から正確finalまで
約1.59〜1.66秒だった（各台本に1.5秒無音と明示flushあり。自然確定の遅延を示す値ではない）。
結果は`/tmp/apple-dual-product-quality-20260911.json`、native source SHAは
`8a1918cb525e198e73e30df2c2e99b55d01a5585f80570f2bac54d91adb42088`。

### 長時間試験で見つかった確定滞留（修正中）

9b3e4f2候補の6分・日英2レーン測定は、速報2526イベントの表示欠落0、frame欠落0だったが、
相手原文111件のうち会議中に確定したのは2件だけだった。残り109件がStop時に公開され、
5秒の終了処理では翻訳が終わらず相手103件が未翻訳となった。自分43件は翻訳済み。
したがってfamily CPU 7.526%、会議無音0.475%という値を、通常処理が成功した性能値とは扱わない。
証拠は`/tmp/apple-dual-performance-360s.json`と対応する公開合成音声のjournal。

独立担当がjournal到着時刻と表示IDを照合し、翻訳器より前のApple字幕投影で確定公開が
止まっていたことを特定した。90秒の再現も同様に停止時へ偏り、翻訳25件未完了で終了した。
測定器へ原文ごとの訳文・done状態・translated結果・会議完了状態の検査を追加し、この実不具合で
exit 1になることを確認した（`/tmp/apple-dual-translation-repro-90s.json`）。
連続合成発話の自然確定が30秒以上途切れる場合も失敗とし、EOF時の一括確定で成功を偽装できなくした。
Electron stdout/stderrも公開合成専用ログへ排出し、測定中のpipe詰まりを排除する。

この試験の入力は実Electronへ直接PCMを注入しており、capture/AECの負荷は含まない。
共有OS認識サービスの観測CPU下限は8.160%、端末全体GPU使用率中央値21%/p95 59%だった。
OS値は他アプリと共有し5サービスが読取不可のため、app固有負荷や完全なCPU合計とはしない。
既存GPU高負荷と比較する際にも、この失敗候補の値を最終達成値へ流用しない。
EOF前の確定継続・翻訳完了を満たす修正版で再計測する。


### 確定公開の滞留を解消（2026-09-11、6分実測からの修正）

6分の公開合成ベンチでは相手111final中109件がStop時に初めて公開され、翻訳待ちが一括発生した。
翻訳器の処理停止ではなく、Apple字幕投影で原文の公開を止めていた。
同じ英語をnativeへ90秒入力したraw結果では、fast partialのrangeが4980–9700ms、
対応するfinalが5580–9240msだった。開始時刻の一致でだけ置換すると旧partialが残り、
後続accurate finalの区切り9120msを永久に横切る。

S62-2/3をv4へ更新し、未確定中の結果を開始時刻IDで増殖させず最新の結果へ置換する。
Appleの確定watermarkで過去の未確定結果が暗黙確定する場合も保持し、明示finalの再通知を待たない。
word時刻のない確定chunkは、それを全て覆うaccurateのprefixをまとめて公開し、次の速報を保持する。

同一raw90秒結果を純TS mapperへ再生した比較は、旧版がcomplete前2/28final・
最大保留26件・追加待機最大78481ms・draft最大1699字、修正版はcomplete前28/28final・
最大保留0件・追加待機0ms・draft最大91字だった。
証拠は `/tmp/apple-dual-native-trace-90s.json` と `/tmp/apple-mapper-trace-replay.json`。
開始・終了rangeの変化、暗黙確定、後続accurateによる解放、空本文の確定進捗の4反例は
REDを確認してから修正し、関連32testsとtypecheckがPASS。
これは同じnative出力の投影比較であり、v4を配布した実アプリの負荷・翻訳完了は別途再測定する。

### 無音末尾の範囲差を確定進捗で処理（2026-09-11、v5）

独立レビューで、fastの粗い結果0–9700msが暗黙確定し、accurateの本文が9000ms・
正式rangeが9120msで終わると、両者の末尾差だけで公開を待ち続ける最小反例を確認した。
これはAppleの契約上可能な入力列による反例であり、同じ列を実機で観測したとの主張ではない。

v5は両streamの結果に`resultsFinalizationTime`を添え、空accurateも本文を作らず進捗として渡す。
両watermarkが粗い結果の末尾まで進み、既知の次accurate発話と重ならない場合に限り、
その粗い末尾を除いて既知の確定を公開する。正式rangeは9120msのまま保つ。
除去位置をwatermarkそのものまで広げると、9700msから始まる正当な次の速報を消すため、
除く範囲は暗黙確定した粗い結果の末尾までに限定した。
accurateのwatermarkが9120msに留まる間は、後続本文がないと証明できないため待機を続ける。
追加のタイマー確定・文字照合・音声の再認識は導入していない。

追加4反例は無音差の即時解放、空accurate進捗、正当な次の速報保持、
未公開の次accurateを無音と扱わないこと。修正前3FAILを確認し、修正後は関連36testsとtypecheckがPASS。
既存のraw90秒を再生してもv4/v5ともnative complete前28/28final、最大保留0・追加待機0ms・draft最大91字を維持した（EOF入力後、complete前の結果も含む）。
証拠: `/tmp/apple-projection-padding-red.log`、`/tmp/apple-projection-padding-green.log`、
`/tmp/apple-projection-padding-typecheck.log`、`/tmp/apple-mapper-trace-replay-v5.json`。
本節の検証は純TS再生と回帰テストであり、v5 nativeのビルド・実機測定は主担当が別途行う。

### 終了画面とbaseの再認識頻度を検証（2026-09-11）

v4修正版の90秒実Electronは39原文すべて翻訳済み、会議中の自然確定は相手27/自分9、
字幕表示欠落・frame欠落・自然確定滞留は0、Stopは3318msだった。
本体/helper CPUは8.313%、無音0.500%、共有OSサービス観測下限8.146%（5サービス読取不可）。
ただし画面確認でStop後の次IDに未確定の語が残ることを発見し、共通字幕送信口とStopの
終了境界で撤回する。正確な原文へ確定していない速報だけを対象にする。
旧計測ではUIの既定言語とdebug開始引数が逆だったため、これまでの画面判定は原文表示の証明である。
新計測は保存言語を開始引数に揃え、各行の訳文表示と終了後のdraft残存0も確認する。

Whisper baseの同じ2レーン60秒測定は18原文すべて翻訳済み、Stop1141msだが、
本体/helper CPU22.594%、GPU端末全体中央値63%だった（`/tmp/base-performance-60s.json`）。
Appleの通常経路と混ぜて低負荷合格にはしない。部分再認識が400msごとに同じ発話窓を処理するため、
タイマーを廃止し、初回は既存の有声400msが揃えば直ちに、同じ発話の後続は音声時計800ms間隔で投入する。
finalの全文・優先度・VAD、部分窓10秒、モデルとdecoder設定は維持する。
6個の新反例と既存スケジューラ等35テストを通した。負荷と初回字幕の同条件A/Bが採否の根拠であり、
単に設定値を変えたことを改善証拠にしない。

### 2026-09-11 base partial 音声クロック比較と停止境界レビュー

- `/tmp/base-performance-60s.json`: アプリfamily CPU 22.594%（100%=1core）、GPU device median 63.0%（端末全体）、初回 partial me/remote=814/832ms、18/18 final翻訳、Stop 1141ms。
- `/tmp/base-audio-clock-performance-60s.json`: アプリfamily CPU 16.946%（100%=1core）、GPU device median 58.5%（端末全体）、初回 partial me/remote=489/444ms、18/18 final翻訳、Stop 1109ms。

同一公開音声60秒・2lane・翻訳有効、M5 Max。partial 400ms timer→800ms音声クロックでfamily CPU約25%減、初回partial遅延悪化なし、自然確定件数9/7維持。新実行は翻訳DOM欠落0・停止後draft0・frame drop0も確認し採用する。capture/AECを除く短時間の比較であり一般Macや10%達成の証明ではない。

Stop境界の独立レビューでは、close timeout後のlate partialとaccepted IDのlate partialがprovisional翻訳を再始動する2反例を追加した。generation失効直後のdraft撤回と共通publish受理判定で修正し、関連64 PASS・既存skip1・型PASS。`/tmp/design-correctness-review-20260911.json` に追加blockerなしの収束記録がある。

### 2026-09-11 現行UIから実capture経路の確認

実Start/Stopボタン→system tap+physical mic→AEC→Apple SpeechAnalyzer→表示→録音/文字起こし保存の試験がPASS。録音開始だけは現行native menuが使う通常の同意付きIPCを診断同意の下で呼び出した。PCM注入・fixtureは0。試験は公開英語を端末スピーカーへ再生し、同じ音のmic回り込みを処理する。独立した近端話者の同時発話を検証する試験ではない。

音声インデックスの両lane全chunk closed・各WAV>44byte、確定原文の表示と保存、履歴を確認。会議中remote800弱/mic790弱のframesを処理しdrop0、AEC helper起動1回、終了前rawFallback0。Stopのボタン応答37msと保存完了142msを区別した。実行後の所有process残存0、診断音声/本文は削除済み。証拠 `test-results/runtime-audio/real-audio-performance-HK6I0z.json`。

録音あり・翻訳不要のen/en設定で、real playback約29秒のアプリfamily CPU11.939%、共有OSサービス観測下限7.609%、family RSS peak841MB。最初の無音約9秒はfamily9.132%・OS下限5.135%で、初期処理も含む短い区間。100%=1core。captureを除いた先の測定とは足し合わせず、暫定目標（通常10%程度/無音1%）達成とはしない。

最初の2試行は古い試験側UI文字列/録音basename仮定で失敗し、公開音声経路に必要な条件は弱めず現行UIとaudio.jsonl正本へ合わせた。完全スイートの旧証拠参照2件も更新し、関連37件・仕様索引・型検査がPASS。

### 2026-09-11 最終v5の公開品質確認

`/tmp/apple-v5-final-quality-20260911.json` は日英8台本すべてPASS、重要な否定・日付・金額・担当者を含む正規化CERは全件0。初回partialは1061–1071ms。この8台本の範囲であり一般精度の保証ではない。終端は1.5秒無音と明示flushを含むため自然確定時間とは呼ばない。baseの公開品質は既記録の6/8のまま扱い、oracleを緩めて合格へ変更しない。

### 2026-09-11 統合回帰とbase基準の独立再生

全体検査は287 files / 2725 PASS / 既存skip7、型検査PASS（`/tmp/performance-final-tests-green.log`、`/tmp/performance-final-types-green.log`）。

baseの独立再生は6つの本文/翻訳digest全てが有限allowlistへ一致し、件数・フレーム・漏れ・翻訳失敗は全条件を満たした。一方double-talkの同期投入walltime差7.023msが既存上限5msを超えてrun全体はRED（`/tmp/base-final-independent-corpus-20260911.log`）。基準を緩めず、計測実装と再試験を確認する。入力内容の正確性をこのdigest一致だけで保証しない。

### 2026-09-11 Whisper推論準備を入力受付から分離

独立コーパスのclock指標は、同音声offsetのremote送信直前とme送信直前のwalltime差だった。
AECは事前一括処理でPCM長一致を確認するため、この値は物理captureのclock差ではない。
7.023msの単発ピーク原因は未特定だが、音声時計駆動へ変えたpartialがsendAudio内で
既存schedulerのpumpを直接起動し、WAV/Blob/FormData/fetch開始まで同期実行する経路を確認した。

S1-10/AP-03に従い、既存schedulerのdispatchだけを重複しないsetImmediate予約へ移した。
新しいキューは追加せず、同batchのfinalは最新partialより先に選び、PCM snapshotとfinal FIFOを保持する。
drainはdispatch前の受理済みジョブも待ち、closeは未開始予約を取り消す。
入力時計・計測器・上限5ms・モデル・decoder・partial窓/頻度は変更していない。

3反例を旧コードでREDにした後、入力中WAV生成0とPCM全量保持、同batch final優先、
dispatch前drain/closeを確認した。関連38テストPASS。
証拠は `/tmp/whisper-dispatch-red.log`、`/tmp/whisper-dispatch-counterexamples-green.log`、
`/tmp/whisper-dispatch-green.log`。fake timerの回帰は明示dispatchを進めてから停止完了を待つ。
この変更単独でCPU低下やclock受入の達成は主張しない。主担当が同条件base60秒とOWNERgateを再測定する。

全体回帰は287 files / 2728 PASS / 既存skip7（`/tmp/whisper-dispatch-full-tests-escalated.log`）。
通常sandbox試行はOS登録/Swift ModuleCache権限で中断し、許可されたnative fixture権限で再実行した。
製品型検査と変更テストを含めた型検査もPASS（`/tmp/whisper-dispatch-types.log`、
`/tmp/whisper-dispatch-test-types.log`）。root文書検査は既知server anchor1件、worktree合成検査は
同件と既存のソース参照8件で停止し、この差分での新規違反はない。製品app・音声再生は実行していない。

### 2026-09-11 最終base実測・回帰・master統合

`a722526` のdispatch修正後、同じ公開60秒はfirst partial remote449ms/me492ms、18/18 final翻訳、自然確定9/7、原文・訳文DOM欠落0、draft残存0、frame drop0、Stop1178ms。family CPU17.353%、端末全体GPU median53.5%（`/tmp/base-dispatch-performance-60s.json`）。400ms旧版の22.594%からCPU約23%減を維持し、OSサービスを含む総負荷10%達成とは呼ばない。

OWNER gateは改訂済み有限allowlistを変えずに独立再生して全scenario PASS。double-talkの投入walltime差は0.173ms、silent-near-endは3.291msで既存5ms内、本文/翻訳digest・件数・frame/loss/leak/latency全条件を満たした。内容を含まない原結果は [回帰証拠](../../test-results/runtime-audio/base-owner-release-20260911.json)。モデル取り違えの実負例は `whisper_model_mismatch`・scenario実行0でRED（`/tmp/base-final-model-negative.log`）。

既存local E2Eも日英認識/翻訳、watchdog、local live拒否、同時発話、speaking中のremote、中国語、表示監査の全項目PASS。`/tmp/performance-final-local-e2e.log`。全体回帰は最終scheduler後287files/2728 PASS+既存skip7、型PASS。

元の独立model gate commitのancestryは7382139で記録し、merge前後tree一致を確認。engine masterを7382139へfast-forwardした。長時間試験と配布反映は引き続き実機結果で追補する。


### 2026-09-11 設置版更新と録音による性能測定への切替

engine master `ec2f1b4456c030191217dd3bcde95404b501cd14` からPersonalをbuildし、14:26 JSTに設置版を更新した。
OWNER録音による必須release gate、native helper build、preflight、ad-hoc Hardened Runtime署名とentitlement検証がPASS。
build→staging→`/Applications/自動通訳くん.app` の全tree hash一致を確認した。
設置ASAR SHA-256は `82e3b7e41b2ed090c4d759e61bf560d4dcf76d655e80e38182542ce6a9288cf4`。
これはOWNER端末の修正版設置であり、公証済み一般配布の完了ではない。

userData/modelsとengine/data/modelsにあったlarge-v3-turboの実体2本（計3,249,110,550 bytes）を削除し、
base（147,951,465 bytes、SHA-256 `60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe`）を設置先へ用意した。
モデル選択・取得設定もbaseで、通常のApple経路へlargeを取得・起動する処理はない。
恒久OWNERコーパスの4 WAVは削除していない。

設置版のStart/Stop・実capture・AEC・表示/保存確認もPASS（`test-results/runtime-audio/real-audio-performance-huZmGO.json`）。
この試験は下記OWNER追記の前に実施した公開合成音声の短いsmokeであり、録音による性能資格へ読み替えない。

14:29 JSTのOWNER指示により、以後の性能・耐久測定は恒久テスト録音を使う。
既存`meeting-performance.ts`は合成専用のまま保ち、OWNER原音をJIDO_E2E経路へ渡さない。
`recorded-meeting-performance.ts`は設置ASARと録音SHAを固定し、通常Start/Stop、相手en/自分jaの翻訳設定、録音OFFで測定する。
実際のtap/mic/AECを通る一方、入力は相手録音のスピーカー再生なので、近端はその音響echoであり独立話者の同時入力ではない。
独立した2laneの入力整合・意味層・翻訳回帰は別のOWNER release gateで検査する。

本文の親プロセス出力・スクリーンショット・trace・app logは0。
親子TMPDIR、app cwd、userData/sessionData/tempは専用RAM volume内へ束縛し、通常の自動保存もメモリ内に限定する。
終了時に所有プロセスと一時profileを破棄し、原録音は保持する。
SSD保存負荷はこの測定の範囲外と明記する。
検査器は内容を持つMapをメモリ内に置き、字幕表示・翻訳done/translated・最終議事録を判定し、数値・固定コード・hashだけを残す。
確定前の字幕観測は150ms後に集計して破棄し、観測履歴の無制限蓄積を避ける。

独立レビューで、非実在のstatus field、外部STT指定の残存、PID再利用による他appの誤帰属を修正した。
RAM外のapp tempはStart前に検査で拒否され、音声を再生していない。
ElectronのtempもRAMへ明示し、realpathで保存先を検証する。
PID再利用と識別不能ownerの2反例はRED→関連13 tests PASS、型PASS。

### 録音179秒の通し試験で議事録の未完成を検出

設置版 ec2f1b4 の `test-results/runtime-audio/recorded-meeting-K0wZVY.json` は RED。
相手録音の179.05秒を実スピーカー→tap/mic/AECへ流し、停止前の相手確定35件は全て原文・訳文DOMへ表示され、
翻訳完了、残留draft 0、原文・訳文表示欠落0、remote/my frame drop 0だった。
自然確定の最大間隔は15.658秒、AEC起動1回、reference欠損0、raw fallback 0。
停止処理は完了したが、約64.3秒後に保存された議事録に未完成の通知があり、受入失敗とした。

再生180.223秒のfamily CPU平均11.9079%（100%=1core）、共有OSサービス観測下限8.4268%（6サービス読取不可）、
family RSS最大928.4MB。会議中無音29秒はfamily8.557%、停止後9秒は0.662%。
M5 Maxの短い実測であり、通常Mac・CPU約10%/無音1%・長時間安定の達成を示さない。
試験終了後の所有process残存0、RAM内profile削除、恒久原録音は保持した。

同じ録音をApple STTへ加速入力して生成だけを切り分けた診断では、37確定発言/2,456文字を得た。
これは速度測定ではない。旧source用60秒期限は37根拠中17件を未要約とし、残りの全体300秒予算を使えなかった。
sourceと最終編集を同じ300秒期限へまとめた後も、初回の英語生成、引用欠落の修復要求との競合、
英語の概要を同じ指示で再要求する問題が残った。文字種と固定field名だけを取り出した診断で、
実際の未翻訳英文であることを確認し、言語検査の閾値は緩めていない。

修正は、異言語と根拠欠落の各修復を一度ずつ（最大3要求）、最終編集の異言語時にだけ明示的な修正指示、
元の根拠に存在する引用の検証、原文変更時の編集cache失効、native schemaの本文言語指示補完。
source上限1,000文字/推定450token・出力900token、元根拠からの生成、未完成を隠さない表示は維持する。
また待機中の逐次通訳・Realtime向けmic変換と、AEC結果の未使用rawコピーを除去した。
この変更によるCPU低減は、更新版の同条件実測まで未認定とする。

診断用のモデル入出力JSONをRAM上へ追加保存する試行は、メモリ内限定の契約を超えるとして自動承認レビューに拒否され、
実行されていない。以降の診断はプロセスメモリ内で判定し、文字種・件数・時間・固定エラーコードだけを保存する。

### 生成済み本文だけをApple翻訳で修復する方式の限定検証

日本語system指示の追加、Apple公式のlocale句と出力言語の指定、生成順をsections先頭へ戻す比較では、
録音の全根拠を日本語で要約できなかった。生成順による影響自体は
[Appleの解説](https://developer.apple.com/videos/play/wwdc2025/301/)に記載があるが、今回の原因とは断定しない。
生成順は元へ戻し、指示の増量は製品へ採用しない。
日本語のuser指示を足す比較も未要約4件が残った。

次に要約済みの異言語本文だけを、既存Apple Translationへ渡す一時wrapperを試した。
同文は応答内で一度だけ処理し、構造・原文・根拠ID・話者・owner・期限句はそのまま返す。
37確定発言/2,455文字に対し、source生成はFM10要求/94.003秒、未要約0、成功cache6。
最終編集を含め102.171秒でcompleteとなった。
生成文の翻訳は40field/同文除外後37要求、計23.839秒で、この時間は上の全体時間に含まれる。
録音のSTT区間分割は試行間で少し変動し、複数の正当性修正も進めているため、厳密な速度A/Bとは呼ばない。
8方式の内容非依存の比較結果は [診断記録](../../test-results/runtime-audio/recorded-minutes-diagnosis-20260911.json)。

翻訳による意味変化は別に検証する。
公開例文6件について、未承認の否定、100万円/1000万円、曜日の訂正、担当者と10月15日、
提案と未合意、会議取消の否定をnative Apple Translationで確認し、各要素と言語検査を保持した。
[公開例文の結果](../../test-results/runtime-audio/minutes-translation-public-critical-20260911.json)は一般的な意味品質の保証や録音議事録の盲検評価ではない。
次は製品へ専用laneと期限付き修復を結線し、同じ録音を通常Start/Stopで通す。

Stopの別の境界欠陥も公開反例で確認した。
旧順序はlistening=falseにしてからAECの待機frameを返し、その末尾PCMを会議外として拒否していた。
キャプチャ停止→受理済みAEC待機分の返却→会議受付閉鎖→STT終端の順へ直し、
停止hookからの再入Stopも同じ終端を待つよう既存stopPromiseを先に所有する。
2反例RED→関連136 PASS、型検査PASS。
これはcapture済み末尾の保持であり、停止後の新規PCMの受付を延長しない。

### 製品経路への結線と録音での再確認

生成済み本文の修復を専用Apple MT laneへ結線した。既知の本文pathだけを対象にし、
原文・根拠ID・話者・owner・期限は変更しない。同文は応答内で一度だけ翻訳し、
初回と不足根拠の追加生成それぞれで一度だけ修復する。翻訳失敗でFMの言語再生成を重ねない。
sourceと最終整理とMT待機は同じ300秒の期限を共有し、完成部分を保持して失敗を完成cacheへ入れない。
公開反例を含む関連65 tests、専用laneの実運用DI 40 tests、型検査PASS。
DIを除去すると追加回帰がREDになることも確認した。

一時wrapperを外し、製品のDetailedMinutesGenerator/LocalMinutesFinalizerのoptionsへMTを渡して
保存済み録音を再検証した。37確定発言/2,456文字、source FM10要求/101.415秒、
18section、未要約0、成功cache6、最終編集complete、合計104.834秒。
内容はプロセスメモリ内で判定し、件数・時間・固定分類だけを保存した。
この入力は加速したfile診断なので実時間性能とは区別する。
通常Start/Stopでの負荷と60分連続動作は更新packageで続けて確認する。

全体回帰は290 files / 2767 PASS / 既存skip7、型検査PASS。
最初の実行は録音診断と並行した多数workerで補助processの短い起動期限に2件失敗した。
診断終了後、workerを4へ制限して全件を同じテスト・同じ期限・同じ合格条件で再実行しPASS。
証跡は `/tmp/recorded-final-full-tests.log` と `/tmp/recorded-final-full-tests-isolated.log`。

必須local E2Eも日英認識/翻訳、watchdog、local live拒否、同時発話、
speaking中のremote、中国語、表示監査の全項目PASS。
`/tmp/recorded-final-local-e2e.log`。これは公開フィクスチャの機能回帰であり性能評価には使用しない。
第三者レビューは専用lane・期限・根拠保持・cache境界を確認して追加blockingなし。
Liveの更新間隔と負荷はソースから認定せず、予定の録音試験で判定する。
文書検査は既存serverのBASIC→DETAILED見出し不在1件だけを検出し、この変更では触らない。

第三者レビューの追加指摘として、表示しない内部照合の英語explanationが成功cacheを妨げ、
別区間が未完成の再出力で同じ照合を再要求する無駄を修正した。内部照合は有効なbooleanを再利用し、
表示する概要の言語品質条件、根拠訂正時の再照合、不正shapeの非cacheは維持する。
公開反例2件RED→GREEN、関連36 tests・型検査PASS。
`/tmp/minutes-verdict-cache-{red,green}.log`。この限定修正後にsourceを固定してpackageを作る。

### 追加packageのOWNER gate失敗と入力コピーの除去

bbc1709のbuild前gateは2回ともsilent-near-end PASS、double-talkの投入walltime差と
remote STT/翻訳digestでREDになり、materialize/packageへ進んでいない。
[初回](../../test-results/runtime-audio/recorded-build-gate-red-20260911.json)は10.832ms、
[2回目](../../test-results/runtime-audio/recorded-build-gate-second-red-20260911.json)は5.006ms、既存上限5ms。
間の[同時発話のみのprobe](../../test-results/runtime-audio/recorded-build-gate-double-recheck-20260911.json)は0.949msかつ既存digest一致でPASS。
合格まで再実行する方式にはせず、失敗を保持して原因を調査する。
前回ec2からWhisper・AEC native・replayコード差分は0、Whisper executable/dylib全件が設置済みec2とSHA一致。
walltime差はremote.sendAudioからme.sendAudioまでの同期処理・GC・OS停止を含み、物理capture clock差ではない。
final入力区間はPCMの音声時計で決まり、nativeはno_context=trueでrequestごとにparamsを戻す。
本文digestは時刻を含まず正規化本文と言語の配列なので、今回は出力差の原因を追加診断する。

入力callbackにはpartialの最大10秒PCM連結とfinal全量連結が残っていた。
実行されないpartial候補もコピーされるため、既存InferenceJobの初回PCM読取まで連結を遅延する。
frame自体は既に所有済みなので、finalは参照列を移譲、partialは列だけsliceし、既存schedulerは変えない。
公開反例は入力中の大型set 1,914回でRED→0でGREEN。final全量、後続入力・入力Buffer再利用後の
partial末尾10秒もbyte-exact。関連28 tests・型検査PASS。
`/tmp/whisper-pcm-defer-{red,green}.log`。CPU/clock/digest改善はこの単体結果から認定しない。

PCM連結遅延後も必須local E2Eの全項目PASS（`/tmp/whisper-pcm-defer-local-e2e.log`）。
追加診断は各finalのPCM/WAV SHA、音声時刻、正規化本文全体/語列のSHA、文字種・数字・否定の個数だけを出す。
短い数字列や否定語列のhashは復元可能性を考慮して出力しない。本文や実際の単語・数字はプロセスメモリから出さない。
診断hashの追加負荷があるため、そこで得たclock/CPUをrelease性能の合格へ読み替えない。

### 無効なWhisper起動flagと温度再試行の実効修正

追加の[入力比較](../../test-results/runtime-audio/recorded-whisper-input-comparison-20260911.json)では、
cold doubleとsilent処理後のdoubleで8確定区間のPCM/WAV SHA・時刻・sample数が全一致した。
remoteの3区間目だけ出力が73文字/15語対66文字/14語となり、大小文字・句読点だけの差でもなかった。
他7区間は一致した。coldのSTT/翻訳全体digestは既存集合に一致。音声を渡す区間の破壊とは分離できた。

同梱server.cppを独立に追跡すると、`no_fallback`は宣言/help/parseだけで推論に使われていなかった。
`temperature_inc`既定0.2がwparamsへ渡り、coreは低logprob等で温度を上げて再認識する。
decoder 0の乱数seedはstate作成時だけで、request間に持ち越される。no_contextはprompt履歴のみを消す。
これは先行partial/finalが同一PCMの後続出力を変え得る具体的経路である。
実測で当該区間の内部温度は未観測なので、原因の最終確認は修正後の同一録音へ残す。

修正は毎回のHTTP multipartへ`temperature_inc=0`を追加し、未使用の起動flagを除去するだけ。
既存のtemperature=0、greedy、モデル、入力、cadenceは変えない。初回とtransport retry両方の
実送信multipartの反例RED→GREEN、関連30 tests・型検査PASS。
`/tmp/whisper-temperature-fallback-{red,focused-green}.log`。
過去証跡の`temperatureFallback:false`は起動意図であり、実効状態の証明ではなかったと訂正する。
過去ファイルの値を書き換えず、この制約を伴う履歴として保持する。

全体回帰は290 filesのうち289 PASS、唯一の失敗は旧gate testが無効起動flagの存在を
実効設定の証拠として要求していたことだった。実際のHTTP temperature_incと記録decoderの
対応へ直し、gate/Whisper client/server poolの17 testsを再実行してPASS。
他2771 testsは全体実行でPASS、既存skip7。
`/tmp/whisper-temperature-final-full-tests.log`、`/tmp/whisper-temperature-oracle-green.log`。
独立レビューでもno_fallback未使用、温度列生成、温度上昇時の乱数利用・request間持越しを確認し、
HTTP設定修正へ反証なし。冗長なbeam/best_of設定やモデル変更は加えていない。

温度再試行を実効で無効化した後も、必須local E2Eの全項目PASS。
`/tmp/whisper-temperature-local-e2e.log`。このsourceを固定して全録音gateへ戻す。


### 9/11 実効temperature修正後の録音REDと主経路測定の分離

`f6fd9c17`の全録音gateはsilent-near-end PASS、double-talk RED。
[第3回の実測](../../test-results/runtime-audio/recorded-build-gate-temperature-fixed-red-20260911.json)は
翻訳最大19.387秒、同時offsetの投入差21.227ms、remote認識/訳の旧digest不一致を記録した。
入力欠落・AEC欠落・process leak・最終翻訳失敗は0だが、この結果を合格とはしない。
温度再認識ONの旧digestは既知出力との同一性であり、正答基準ではない。
修正後の意味品質を確認せず新hashを追加することはしない。

独立reviewは、Whisper縮退のREDを保ちながらApple主経路の録音負荷試験を進めると判断した。
S63の常用・配布buildは停止を維持し、通常production設定の一時診断appだけを作成する。
固定source/ASAR/native/modelとREDをreceiptへ記録し、常用appの置換・配布・合格receiptの発行はしない。
実機試験は保存録音の180秒から3600秒へ進む。新しい汎用skip設定や品質閾値緩和は加えない。


### 9/11 翻訳の実処理timeoutと低遅延方式

[高品質方式の録音診断](../../test-results/runtime-audio/recorded-high-fidelity-mt-timeout-20260911.json)では、
queue/起動は数ms、実処理が10秒timeoutとなり、remote/meとも再試行でも失敗した。
最大要求待ちは20.015秒、翻訳失敗2件。Whisper認識のdigestは修正後の第3回と同一だった。
Apple SDKの既定highFidelityとlowLatency資産未導入は既存SRC-72にも記録されていた。
以前の作業が残した『方式変更とデータ取得は未承認』は、今回OWNERが明示した
必要な最適化の全実施により待機理由としない。日本語・英語の低遅延資産はAppleの
公式準備画面で導入済み、非既定言語の機能確認に使う簡体中国語も準備する。

全入口で方式を揃える最小構成を独立reviewで確認した。probe、SwiftUI準備、
SessionCacheとprepare-checkのheadless照会を同じpolicyにし、新たな方式切替UIや
重いモデルへの独自fallbackは足さない。意味品質と性能は実測後に評価する。

録音harnessも会議中の翻訳待ちを確認するよう更新した。final原文revisionから
訳の初出/確定DOMまでを測り、同文再通知では時計を戻さず、訂正・撤回を追跡する。
30秒超の古い未完了訳はplayback境界とStop前で失敗とする。これは原文の自然final間隔とは別の診断予算である。
本文は出力しない。診断app受付と訳待ちについて13 tests、型、tsx直列化確認を実施した。


正規native buildのsource SHAは`86c3565321a575af2fbb952214af81dcbf6574b26c0a6576369b97fbb3bc14d3`。
[低遅延の同時発話録音](../../test-results/runtime-audio/recorded-low-latency-mt-20260911.json)は
8件すべて成功し、最大待ち1.907秒（初回helper起動約0.70秒を含む）、準備後は0.079〜0.943秒。
比較元は最大20.015秒・失敗2件。認識remote4/me4、投入・AEC欠落0、process leak0を維持した。
clock skewは1.6865ms。このrunのRED理由は修正前strategy/decoderのdigestとの差3件だけで、
旧期待値の無根拠置換は行っていない。

[公開文章の意味確認](../../test-results/runtime-audio/low-latency-public-critical-20260911.json)は
否定、期限、主体、日付、提案と未合意、異なる金額の6件を保持。これは録音の正解照合でも
合成音声による性能試験でもない。`appleMt.test.ts`の実native3件を含む27件PASSで、
probe/準備UI/headlessの同じlowLatencyと照会による状態不変を確認した。

[音声投入とGCの診断](../../test-results/runtime-audio/recorded-admission-gc-20260911.json)は
remote最大0.8595ms、そのうちGC重複0.8079ms、my最大1.3272ms、同offset受付差最大0.8620ms。
以前の21ms最大値は再現していない。この診断で指定した一時MT helperはpackaged lineageがなく
翻訳8件が入口で失敗したため、MTの1ms失敗時間を高速化の証拠には使わない。


統合回帰は290 files / 2,782 tests PASS、7 skip（`/tmp/recorded-lowlatency-full-tests.log`）。
続く録音observerの原文訂正で旧確定訳を新訳として数える反例をRED→修正し、
対象14 testsと型検査PASS。全体型検査もPASS。doc checkerは既存serverのanchor切れ1件だけを報告した。

OWNERはモデル名と出力を画面で比較してフィードバックすると明示した。
約38秒の同時発話録音をApple SpeechAnalyzer / base旧temperature再認識あり / base修正後の
3構成へ入力し、全列を同じ低遅延Apple翻訳に通すローカル比較画面を用意した。
原録音再生とレーン別の評価入力が可能。本文・コメントはローカルprocessとbrowserのメモリ内だけで、
ファイル・ログ・外部送信には出さない。評価は出力全体のdigestに束縛する。
base修正後の認識・訳は、直前の正規native録音診断と全4digestが一致した。
OWNER評価が未入力の段階では意味品質の合格や期待digest更新を行わない。

### 2026-09-11 OWNER比較による温度fallback無効化の撤回

OWNERはローカル比較画面を確認し、base旧設定は比較的良く、修正後は明確におかしいと指摘した。
実査で38.35秒double-talkのremote 25.7–34.75秒に数字の長い反復を確認した。
同じ入力・同じモデル・同じstreaming処理で、比較の変更点はHTTP temperature_inc=0.2対0。
修正後remote全体のdigestは99bb7be9f66c29c08e3ebad107c8825bd3811b6b7ea870fee466eb4a597c9436、
修正前は1996c269723d636445a508fb6532b3e6f8c205049be57912e7ae07bfe2e63d37。
日本語側は両設定で同じ誤認識があり、fallback復旧だけでbase品質が十分とは判定しない。

vendor whisper.cpp 6872–6881/7572–7590では、最後の温度候補で失敗・低信頼判定を省略する。
候補を1つにした変更は、失敗結果を初回から採用させた。これはモデルの再読込削減ではない。
独立レビューも同じ因果と復旧方針を確認した。f6fd9cの一律無効化を撤回し、初回・transport
retryとも0.2を明示する。無効な起動flagは戻さず、PCMコピー削減・不要partial抑制は維持する。
初回比較で内容を確認せず設定一致を品質保証として扱った判断を訂正する。

OWNERは今回の保持録音をOpenAI APIで認識した結果を比較基準に使うこと、large-v3-turboを
比較して精度・速度・計算負荷次第で採用することを明示した。API送信はこの試験音声に限定し、
キー・音声・本文はGit/診断ログへ保存しない。生成本文は限定localhost画面で確認し、モデル名・
同一入力・処理時間・誤り指標を区別する。API基準は人手確定ではなく、OWNER指定の機械参照である。
largeを取得して比較することと、既定・配布へ採用することは別判断とする。

復元の実multipart/実モデル証跡テストは変更前4件RED、復元後13件PASS。
localhost/子processを含む常駐・回帰関連22件もPASS（sandbox内のsocket起動不能は権限を揃えて再実行）。
独立レビューで本体のblockerなし。比較UIは未完の測定をcomplete表示しないよう訂正した。

[38秒のbase/large/OpenAI比較証跡](../../test-results/runtime-audio/recorded-base-large-openai-comparison-20260911.json)
では、OpenAI gpt-transcribeに同じremote原PCMとAEC後me PCMを全文送信した。応答は2.851/2.351秒。
英語はNFKC・大小文字・句読点・0〜20の数詞/数字表記を正規化した単語誤り率、日本語はNFKCと
句読点/空白除去後の文字誤り率で比較した（前者69語、後者218文字）。人手確定・意味誤り率ではない。

| 38秒double-talk | base回復あり | large-v3-turbo回復あり | Apple SpeechAnalyzer |
|---|---:|---:|---:|
| 英語 単語誤り率 | 0% | 7.25% | 1.45% |
| 日本語 文字誤り率 | 35.78% | 15.60% | 11.47% |
| 2レーン起動（process cold） | 0.416秒 | 1.823秒 | 今回速度未測定 |
| 2サーバCPU平均（1コア=100%） | 30.33% | 8.53% | 今回速度未測定 |
| 2サーバRSS最大 | 0.629 GiB | 3.631 GiB | 今回速度未測定 |
| 相手の初回確定・音声末尾から | 0.093秒 | 4.708秒 | 今回速度未測定 |
| 自分の初回確定・音声末尾から | 0.197秒 | 2.694秒 | 今回速度未測定 |

再試行無効baseは英語153.62%（大量挿入）、日本語35.78%。復元後のbaseは旧設定の全体本文と
完全一致し、反復破綻が解消した。largeは日本語を改善するが依然重要語を崩し、Appleを上回らない。
large英語の誤りは区間末尾の余分な語と次区間の数詞の重複を含む。
両モデルは同じ入力・VAD・partial cadenceで、各レーン1session/1PID、model reloadなし。
相手partial要求はbase44回/large12回、自分は43回/18回で、処理時間中の古いpartialは既存schedulerが
最新へ畳む。CPUはGPUを含まず、要求件数も違うため、largeの方が軽いと結論しない。
この試験はremote auto、me ja。Apple比較列はremote enを指定していたため、この差も解釈に含める。
モデル検証でOS page cacheを暖めたprocess cold測定であり、disk cold・普通のMac・アプリ全体の
CPU10%を証明しない。GPU/キャプチャ/AEC/翻訳/UI込みの製品性能は別途実appで測る。

### 2026-09-11 未使用の応答用言語確率計算を除去

独立レビューが、verbose_json既定応答が認識後に全言語の確率を求めるため追加encode+
SOT 1 token decodeを行う点を確認した。server.cpp 624–626/1067–1069、whisper.cpp 4035–4078。
consumerは認識済みのtext/languageだけを使い、追加のdetected_language/確率は未使用。
初回・transport retryとも`no_language_probabilities=true`を指定した。認識本体の言語検出と
温度fallbackは保持する。独立ソースレビューでblockerなし、5件RED→37関連テストPASS、型PASS。

[一因子比較証跡](../../test-results/runtime-audio/recorded-language-probabilities-off-20260911.json)
は元のremote auto/me ja・同じPCMで確率計算だけを外した。base両レーン確定本文は完全一致。
largeの日本語CERは15.60%のまま、英語WERは7.25%→4.35%（サンプリングと処理順の差を含むため、
応答用確率省略による精度改善とは主張しない）。
相手の後続HTTP認識時間中央値はbase84→66ms、large2411→1241ms。large相手の初回finalは
音声末尾から4.708→1.914秒。large相手partial要求12→24、自分18→33に増え、CPU平均も
8.53→12.09%となった。速く処理できて速報の更新回数が戻ったため、CPU増を退行とは扱わない。
この追加解析を止める変更を採用する。OpenAIの参照本文は同じものをメモリ内で引き継ぎ、
再送していない（現行API確認はroot情報源台帳SRC-75）。

全体テストは290ファイルのうち289/2782テストPASS、1件だけ子shellのNode18でpackagingに
失敗した。PATHを製品指定Node20へ揃えた当該packagingを含む37関連テストでPASSを確認した。
文書checkerは既存serverの見出し切れ1件のみで、engineの変更に起因する新規違反なし。

[製品のexact言語条件（相手en/自分ja）の追試](../../test-results/runtime-audio/recorded-base-large-exact-language-20260911.json)
でもbase英語WER0%/日本語CER35.78%、large英語4.35%/日本語15.60%を維持した。
large相手の後続HTTP認識中央値はautoの1241→696ms、初回finalは音声末尾から1.524秒。
baseは相手55ms/自分95ms、largeは相手696ms/自分732ms。両レーンのfinal4本ずつを保持し、
各1PIDのまま再起動・再読込なし。日本語側も同時実行相手の軽量化で改善しうるので、ここから
単独decoder固有の速度比までは主張しない。

### 2026-09-11 試作品の区切りと最終採用判断

OWNERは容量を制約とせずCPU負荷を重視し、Apple標準・large縮退を希望した。
Apple SpeechAnalyzerを標準、Whisper large-v3-turbo（Metal、8 threads/lane、確定優先、
温度fallback維持、未使用language probabilities計算なし）を代替として採用する。
以前のbase縮退維持判断はこの指示で撤回する。
起動時のモデル全体hash検証・不要downloadも除去し、Whisper需要時に既存managerを起動する。
Apple資産が使えるListenではWhisper準備を開始条件としない。モデルの再読込は各認識要求では行わない。
独立レビューでV2言語IDをprobeへ直渡しする問題を検出し、既存toWireV1へ統一した。

[38秒実録音の比較](../../test-results/runtime-audio/recorded-base-large-exact-language-20260911.json)では、
largeのWhisper 2 process CPU平均15.50%、1秒peak37.54%、RSS3.670GiB。
baseは30.24%、110.61%、0.631GiB。100%=1 coreで、GPU・app全体の値ではない。
日本語CERはbase35.78%→large15.60%。参照はOWNER指定のOpenAI API結果で、人手正解ではない。

[直前のApple実app・約3分録音試験](../../test-results/runtime-audio/recorded-meeting-XQRvjb.json)
はf4c5e6cのproduction設定診断appで実施。179.05秒の保管実音声を実system tap/physical mic/AECへ通した。
再生区間のapp family CPU平均11.30%、最大RSS962,822,144 bytes、終了後に所有process残留0。
字幕・翻訳は進行したが、停止後の議事録が`minutes-incomplete`となった。
38確定segment中12への参照を確認、無効参照0、sourceUnavailable/editorialIncomplete=true。
この試験は全体PASSではなく、最終large設定と需要時モデル準備を含む新buildの性能証明でもない。

OWNERの「まず試作品を完成・起動して一旦終える」という指示により、追加比較と60分試験はここで終了する。
今回のローカル試作品は`artifactPurpose=owner-prototype`・`releaseGate=RED`として導入し、
既定配布buildのgateは変更しない。旧appを退避して再ビルド版へ置換し、利用者の設定・録音は保持する。

[OPEN] 停止後の議事録整理が未完了になる経路。字幕表示・保存済み原文の代わりに完成議事録を保証しない。
[OPEN] 最終build全体のlarge fallback時のCPU peak、長時間運転、通常Macでの測定。
現在の実測機はM5 Max/18 core/128GBであり、CPU10%以内や他会議アプリへの影響ゼロは未達成・未証明。
[OPEN] 公開配布の実コーパスgateは旧期待digestとの差などでREDのまま。今回の試作品を配布認定にしない。


最終統合回帰: 291 files / 2,786 tests PASS、7 skip、型検査PASS。
初回のsandbox実行はSwift module cache/ローカルsocketの権限制限で失敗し、必要なnative実行を
許可した同じ全体suiteで上記PASSを確認した（`/tmp/prototype-final-full-tests-native.log`）。
文書checkerは既存server anchor切れ1件のみ。独立レビューの言語ID不一致を解消済み、残るblockerなし。


導入完了: source `924bd949d99994e52435bc903061668efeea375e` のPersonalを
`/Applications/自動通訳くん.app`へ置換し、通常のOWNERプロファイルで起動した。
[導入receipt](../../test-results/runtime-audio/owner-prototype-installed-20260911.json)は
app tree SHA-256 `d93d6f483f429948f94cb7a71065beda5e257929d21d8c82213b02ee3e4c0531`、ASAR/native45件/modelの実hash、
ad-hoc Hardened Runtime署名のdeep/strict検証を記録する。
復旧用旧appは`/tmp/jido-before-recorded-final-20260911.app`。既存設定と録音は変更しない。
[起動観測](../../test-results/runtime-audio/owner-prototype-startup-20260911.json)で20秒後も稼働し、
Whisper server起動は0件、最後のapp family ps CPU合計0.0%。
これは通常起動の短い確認で、会議性能・初期peak・CPU10%目標の認定ではない。
試作品の実装・再ビルド・導入・起動を完了し、以後はOWNERの試用結果を待つ。


### 2026-09-11 議事録未完了の原因診断（試作品の動作は変更しない）

OWNERの原因特定依頼に対し、保管179.05秒音声を直接Apple STT→製品の議事録クラスへ渡す診断と、
試作品の一時コピーへ観測だけを追加した通常Start/Stopの実capture診断を実施した。
[診断結果と失敗分岐](../../test-results/runtime-audio/minutes-cause-20260911/result.json)が正本。
一時appへの変更は[観測差分](../../test-results/runtime-audio/minutes-cause-20260911/observer.patch)だけである。
直接入力は37確定発言・未要約0・94.492秒でcomplete。実app経路は72確定発言、
295.364秒後にsourceUnavailable/editorialIncompleteとなった。
STTの区切りと入力条件は以前の38件/86秒の実行と同一ではなく、生成結果の同一性は主張しない。

実appで確認した未完了の直接原因は二つ。

1. chunk 7は原文根拠6件のうち初回3件を要約に対応付けられず、補完1回後も1件が残った。
   `DetailedMinutesGenerator`は補完を一度に制限し、残る根拠を`unavailable`節へ出して終了する。
   生成の遅延・翻訳の失敗ではなく、補完後のcoverage不足による終了である。
2. chunk 12では言語修復対象8fieldを処理中、translator由来等の非`MinutesLanguageRepairError`例外が
   repair層に入り、一律の`MinutesLanguageRepairError`へ変換された。abort=false、全体deadline未到達。
   初回draftはまだ`partial`へ保持されておらず、外側catchが空のpartialを採用したため、
   同chunkの原文根拠6件全体を未要約とした。
   **一項目の修復失敗を応答全体の破棄へ拡大することが実装上の欠陥**。
   生成・翻訳済みの有効部分を検証して保持する境界が、coverage再要求より前にはない。

`LocalMinutesFinalizer`のcomplete初期値は「unavailable節がないこと」なので、
source側の未要約が最終整理の未完了へ伝播する。二つの表示だけで独立した編集障害とは判定しない。
[公開短文の反例](../../test-results/runtime-audio/minutes-cause-20260911/public-counterexamples.cjs)でも、
正常な日本語要約＋別項目のMT失敗→正常節も0、補完後の漏れ維持、source未完了の編集への伝播を確認。
[結果](../../test-results/runtime-audio/minutes-cause-20260911/public-results.jsonl)にはcontrolを含む6件を保存した。
不正参照の未採択項目による一括言語reject、正常overviewをcheckのMT失敗で失う別の反例もあるが、
これら二つは今回の実録音で観測した原因とは区別する。

[OPEN] 翻訳helperの内部失敗種別は未特定。repair層が元例外を捨て、今回の観測もtyped/abortまでだった。
元の86秒の実行も、本文を保持せず失敗理由を保存していないため、どの分岐だったか遡って断定できない。
未完了になるアプリ側の二経路は実録音で再現したが、最初の一回と同一原因だと捏造しない。
次の修正対象は、妥当な生成部分の保持、失敗箇所だけの修復、不足根拠の検査と補完、
元例外を本文なしの分類で保持すること。単なる全体期限・再試行回数の引き上げは採用しない。

試作品のsource・設定・/Applicationsのappは変更していない。診断appの所有processは残存0、
RAM内の会議profileはrunnerが削除済み。恒久原録音は保持。モデル本文・原文の追加保存/ログ出力は0。
これは原因診断であり、性能合格や修正完了ではない。


### 2026-09-11 議事録の部分失敗を隔離する設計（実装・検証中）

原因は翻訳fieldの例外でdraft全体を捨てること、採用前の不正項目まで全体言語検査に含めること、未被覆を一度の補完だけで終了することにある。公開短文でもsource自動判定が未導入の言語pairを選び、同じ要求を再送した後に原因を失う経路を再現した。過去に失われたchunk12の例外種別そのものは復元できない。

```mermaid
flowchart LR
  A[確定原文台帳] --> B[文脈を保ったchunk生成]
  B --> C[参照と形状を検査]
  C --> D[field単位の言語修復]
  D --> E[採用本文と被覆台帳]
  D --> F[失敗fieldを次要求で再試行]
  E -->|未被覆かつ進捗あり| B
  E --> G[全粒度の議題表示・保存]
  E --> H[最終概要と変更照合]
  H --> G
```

```mermaid
sequenceDiagram
  participant Caller as Live/終了保存
  participant Cache as 会議cache
  participant FM as 生成モデル
  participant MT as 議事録翻訳
  Caller->>Cache: 原文・設定identityで取得
  alt draftなし
    Cache->>FM: 文脈と不足根拠を入力
    FM-->>Cache: 生draft保持
  end
  Cache->>MT: 検査済みの未翻訳fieldのみ
  MT-->>Cache: fieldごとの成功または理由付き失敗
  Cache-->>Caller: 正常本文＋未被覆範囲
  Note over Cache,FM: 不足が減る時だけ追加生成。成功本文は捨てない。
```

Baconの設計レビューで、本文参照だけを被覆に数えること、detailを標準表示でも保持すること、cache identityを縮めないことを採用した。既存の生成器・会議cache・翻訳lane・期限を使い、別の永続queueは導入しない。最終編集の状態はsource未被覆と独立に判定し、正常概要をcheck失敗で消さない。


実装・第三者レビューを完了。根拠不正の参加者/actionを修復前に除外し、進捗しない生成draftの蓄積を止めた。不足根拠は元chunkを保ったまま先頭へ配置し、配列は補完優先順・発言時系列はevidence ID順と明記する。

検証: 全292 test files / 2813 PASS / 7 SKIP、型検査PASS。文書検査は既存server anchor欠損1件のみ。公開短文native 8例もPASS。
同じ179秒実録音をAppleSTTへ入力する診断では37確定原文、要約18節、未被覆0、最終概要/原文照合完了、全体88.216秒（source84.022秒、FM source8要求）。これは加速入力の原因診断で、実時間アプリのCPU/速度の合格証拠ではない。最終版の時系列説明一文追加前の結果であり、配布相当appを続けて検証する。入力の本文・生成本文はメモリのみ、保存証拠は件数・時間・分類のみ。
証拠: `test-results/runtime-audio/minutes-structural-20260911/`。先頭優先化前の2根拠未被覆も比較用に残した。


### 2026-09-11 構造修正の試作品を実録音で確認・通常アプリへ更新

source `39121a975da643452b2b2eec60f246fc3c32a1e4` の署名済みPersonal試作品を179秒実録音で実時間検証。入力は実system tap/physical mic/AECを通し、RAMの検証用profileは終了時に削除した。結果は機能PASS。停止219ms、保存待ち98177ms、議事録sourceUnavailable/editorialIncomplete/generationFailed/meetingIncompleteは全てfalse、不正参照0。最終40件（remote35、me5）の字幕・訳文の欠落0、未確定draft残り0、未表示更新0。自分側は独立話者ではなくマイクが拾う再生音を含むため、同時発話品質の合格とはしない。

再生中のアプリ一式CPU平均11.60%（100%=1core）、最大RSS963919872 bytes。最終編集中CPU4.80%、停止後0.29%。CPU10%目安は未達であり性能qualificationはfalseのまま。別の既存通常アプリも音声取得中だったため、共有OSサービスのCPUを本試作品へ帰属できない。今回の内容精度は機械的参照/未完了検査であり、人手の意味品質・長時間・独立2話者・一般MacのCPU保証は未確認。

`/Applications/自動通訳くん.app` をこの成果物へ更新し、通常プロファイルで起動した。app tree SHA256=`84d520f776812157b36a37d946ddc3a8468c24c4ff3731b7bebc633fb1e97e46`、45 native filesのSHAとdeep strict署名を確認。元アプリは `/tmp/jido-before-minutes-structural-20260911.app` に退避した。userDataは保持。OWNER試作品であり、公開release gateはREDを維持する。

本文なしの証拠は `test-results/runtime-audio/minutes-structural-20260911/packaged-recorded-summary.json` と `installed-receipt.json`。今回の修正・実装・第三者レビュー・試作品引渡しはここで完了とし、上記未確認項目を継続作業の開始と混同しない。


### 2026-09-14 Whisper片側・両側の構造再確認

対象: OWNERのベトナム語/日本語試用時の特定process CPU98%報告。今回の範囲は初回Speech資産準備と前回改善の適用確認。高負荷の直接原因・性能改善の実測認定は未了。

- 導入ASARのout/main/index-BdWlJuN1.jsにno_language_probabilities=true、temperature_inc=0.2、lastPartialClockMsを確認。旧版への逆戻りではない。
- Listenのremote/myはいずれもcreateListenStt→LocalWhisperStt→StreamingWhisperSession→InferenceScheduler→inferWav。言語は各laneの保存選択値を渡す。片側のみWhisperでも両側Whisperでも同じ実装で、後者は独立session/scheduler/portを2つ使用する。
- 前回改善: 0044ae2の音声なし再推論抑止、6d95825の800ms音声clock/確定優先、a722526・99b5720のdispatchまでPCM/WAV準備を遅らせる処理、f4c5e6cの応答用追加言語解析省略は共通クラスに残存する。温度fallbackは精度回復のため意図的に保持されている。
- remote/myの差はchannelと自分AEC残差向けVAD下限。言語別の速度対策分岐はない。Speakのauto指定も同じWhisper処理へ入り、liveには用途別の速報設定がある。初回モデル準備の遅延化(924bd94)も共通LocalWhisperStt.startにある。
- 前の回答の「全処理構造は同一ではない」はApple対Whisperの違いについてであり、Whisper内で日英とviの改善適用が違うという意味ではない。Appleの低負荷測定をWhisperの性能保証へ外挿しない。
- stt-apple probeをOSアクセス可能な条件でCore 12に実行: supported=en/ja/zh/ko/es/fr/de/pt、installed=en/ja/zh、unsupported=hi/id/vi/ar。sandbox内の全falseは実機結果として不採用。
- Speech資産準備の起動時接続を追加(S62-1/AP-82)。Whisperの推論実装は変更せず、全12言語×両channelで入力が止まった時の再推論抑止、HTTP初回/retryの追加解析省略を回帰化。両側Whisperで一方の推論を保留しても他方が確定まで進み、保留partialを両方ともfinalへ畳む回帰を追加。


実機セットアップ追試: ko/es/frは導入成功、de/ptはOSの「Too many allocated locales, 5 maximum」で失敗。全8言語の自動導入案は採用せず、起動時と保存選択変更時に選択ペアだけを直列準備する実装へ変更した。予約上限は端末依存であり5をコード定数にしない。既存予約の解放と上限到達時の自動入替は未実装で、準備失敗時はWhisper縮退を維持する。参照: Apple AssetInventory.maximumReservedLocales / assetInstallationRequest(supporting:)公式API文書(2026-09-14確認)。実機の追加導入は音声/本文の外部送信を伴わない。


検証: 追加・関連82テストと型検査PASS。全体はsandbox外で304 files中302 PASS、2965 tests PASS/7 skip/2 timeout。timeoutのlistenSessionBoundary・recordingOptInを今回の3ファイルとmaxWorkers=2で再実行し5 files/89 tests PASS。準備対象条件を故意に変更する変異でテストFAILを確認し復元。root文書checkerは変更前からserver所有の4件(type report 2件、BUILD-PLAN anchor 2件)でFAIL。worktree checkerのlink farm/pricing相対path起因の追加エラーはroot実行で切り分けた。アプリの再配布・再起動とCPU98%の再現/解消認定はこの確認範囲に含めない。


### 2026-09-14 CPU98%報告の実機切り分け（対処実装とは分離）

OWNER指示により、今回の到達点は原因特定と必要な比較実験。通常アプリへのCPU修正・入替は実施しない。着手しかけたモデル読込バッファ再利用案は作業treeから取り下げ、未適用patchへ退避した。診断用worktreeは`codex/cpu-language-bench`。通常appのASAR SHAは引き続き`9f9a671d69fb31ac586594e0328e8836243014f3acd633819a728ecc840f84e0`（source39121a9）である。

**確認した原因・経緯**

1. 日英改善の主要因はc4cf20fのApple SpeechAnalyzer選択修正、924bd94のApple優先とWhisper準備の需要時実行。後者はWhisperの1.6GBモデル全体検証を廃止したのではなく、起動時から初回Whisper要求時へ移した。ベトナム語は当該端末のApple SpeechAnalyzer非対応なので共通Whisper経路に入り、全体検証と大モデル推論が実際に発生する。前回の共通推論最適化がviだけ欠落した証拠はなく、旧ビルドへの逆戻りでもない。
2. **開始時の本体CPUスパイク**を旧版・検証用再ビルドの双方で再現した。旧版main PID69018は開始区間平均104.12%・約1秒間隔の最大133.32%、再ビルドmain PID73362も最大116.06%。100%=1core。V8 CPU profileで`WhisperModelManager.sha256File → Hash.update`約904ms、`ReadStream._read → allocUnsafeSlow → createUnsafeArrayBuffer`約1413msを採取した。現行mainでcreateReadStreamを使うのはモデル全体検証だけ。profileは計測負荷を加えるため、その所要時間を非計測runと直接比較しない。これは開始時負荷の確認であり、通訳中ずっとCPU98%という現象は今回の短時間テストでは再現していない。
3. **通訳中の負荷差**はWhisper実行の有無と関連する。再ビルド同一appで日越60秒はapp一式CPU平均21.13%・GPUサンプル中央値88%、日英60秒はCPU13.39%・GPU中央値37%。日越main自身は平均4.27%（最大8.84%）、whisper-serverは平均7.24%（最大20.78%）。GPU値はMac全体の瞬間サンプルで、app専用使用率や時間積分ではない。
4. **翻訳エラーは別件**。最初の比較用buildに開発用swiftcで生成したtranslate-appleが混入し、埋込source SHAを欠いてpackaged lineage検査が拒否した。これは調査側のbuild作成ミス。実際の検査関数に旧版・不整合版・正規helper再生成版を与え、順に許可・`binary lacks embedded source SHA-256`拒否・許可を確認した。例外は`classifyTranslationFailure`のadapter-failedへ入り、UIで「The translation engine did not respond」となる。不整合版はtranslationDone=0のため性能比較から除外。正規再生成版の日越は翻訳完了30件、日英63件。元の通常appにはこのhelper不整合はない。

**原因を確認するための単独実験**

モデル検証は製品を変更せず、同じ実モデルに対して現行stream方式と1MB再利用buffer方式をNode20で交互順に各3回実行。全6回とも既定SHAと一致。CPU時間中央値は1171.535ms→896.343ms（23.5%減）、経過時間中央値938.547ms→903.678ms。この実験はバッファ確保の余分なCPU消費を確認するもので、Electron実機全体の改善率ではない。全体hashのCPU計算約0.9秒は残るため、これだけでCPU98%の根治と判定しない。

さらに通常appを停止したまま、同じWhisper native binary・large-v3-turbo・8 threads/lane・追加言語確率解析なし・温度fallbackありで、公開合成vi/id音声の推論あり/なしを交互に実行した。専用port18178/18179、他processのportを奪わず、自分のserverだけ終了した。

| 区間 | GPU中央値（Mac全体） | ベトナム語推論時間中央値 | 完了件数 vi/id |
|---|---:|---:|---:|
| 停止1 | 35.5% | — | 0/0 |
| 片側1 | 67.0% | 633ms | 22/0 |
| 停止2 | 35.0% | — | 0/0 |
| 両側 | 39.0% | 1378.5ms | 14/14 |
| 停止3 | 33.5% | — | 0/0 |
| 片側2 | 63.5% | 593ms | 22/0 |
| 停止4 | 32.5% | — | 0/0 |

推論on/offでGPU負荷が上下し、同じvi音声が両側実行中だけ約2倍遅くなり、片側へ戻すと回復する。論理的に独立したprocess/queueでも端末資源を共有するため、独立レーンという構造だけで速度が保たれるとは言えない。両側区間のGPU中央値は低いため、二倍化の直接原因をGPU計算飽和だけと断定しない。GPU/memory帯域/driver schedulingのどれが支配的かは未分離。単体server CPUは片側平均9.2〜9.5%、両側各7.0〜7.1%、idle各約0.4%。こちらでもwhisper-server CPU98%は再現しなかった。これは推論単体の比較で、アプリの独立2話者同時通訳・翻訳品質の合格証拠ではない。

**未確定・除外・対処の扱い**

- OWNERの最初の98%がどのprocess名・どの時点だったかは未照合（確認質問済み）。今回再現したapp本体の開始時スパイクと同一事象だったとはまだ断定しない。
- 両側WhisperのアプリPCM注入試験は20秒以内にsttReadyとならず失敗。正常動作の性能結果として採用しない。その後の単独native実験では両serverが準備完了し、両言語とも推論完了した。
- 旧版ASARを展開した試行はhelper source配置不足、viを拒否する旧診断HTTP一覧、引数省略による違う言語/providerという測定不備があり除外。診断HTTPのCore 12対応は隔離tree内だけの計測準備で、通常appへ適用しない。
- 最初の比較用helper不整合を正規build手順で解消したことと、元のCPU問題を解決したことを混同しない。再ビルドでCPUスパイクもWhisper負荷も残った。
- 次の対処判断は別工程。候補は検証の読込割当削減/実行場所・再検証条件の検討と、Whisperの資源予算・推論頻度・モデル選定。モデル小型化・頻度低下は精度/遅延との交換条件があるため、この診断では採用も既定値変更もしない。

本文・音声を含まない実測JSON、CPU profile、検査結果、独立hash比較scriptは`test-results/runtime-audio/cpu-language-20260914/`へ保存。実アプリ試験は公開合成音声のsystem tap/physical mic/AECを通し、独立した近端話者・Boost音声出力を含まない。実機profileは終了時削除し、通常userData・通常appは保持。CPU修正実装および性能qualificationは未実施。

記録後のroot文書検査はserver所有文書のtype/status/anchor不備6件でFAIL（本追記を指す違反0）。専用Whisperポート18178/18179は終了後listenerなしを確認。


### 2026-09-14 OWNER決定: Apple 8言語限定へ実装を統一

OWNERがWhisperを将来対応へ戻すと決定したため、現行の選択言語をen/ja/zh-Hans/ko/es/fr/de/pt-BRへ限定。実装commitはca7a92d（先行onedari変更を保持して主ブランチへ統合）。Core 12 IDは履歴・既存wire互換に残す。vi/id/hi/arを含む保存ペアは対応する自言語を保ち相手未選択へ移行し、選び直しを表示する。

Listen両レーン・逐次の端末内STT・同時SourceTrackerは共通Apple factoryへ明示languageを渡す。Local/Boost共通で8言語を検査し、旧JIDO_STT_ENGINE=localWhisperでもWhisperへ変更しない。Apple失敗時も別エンジンへ縮退しない。モデル起動準備、全量hash/download、モデル再試行UI、配布Whisper binaryを外した。将来用Whisper実装・診断コードは残す。初回と選択変更時はApple音声資産を準備し、自アプリの不要なlocale予約を解放する（使用中と新選択は保持）。

**実測**: `scripts/experiments/apple-stt-smoke.ts`で8言語すべての実機accurate finalとcompleteを確認。音声は公開の合成文を使用し、一時WAV/PCMは削除。`test-results/apple-eight/native-smoke.json`は本文を含まない。`scripts/e2e/apple-eight-packaged.ts`は旧vi設定→相手未選択、UI8選択肢、ja/enで実capture/AEC、Apple子プロセス2・Whisper0、remote final4・翻訳done15、モデルdirectory未生成を確認した（`test-results/apple-eight/packaged.json`/PNG）。約20秒playback区間のapp family平均CPU16.01%、OS共有serviceは別集計で下限6.77%。全言語品質・長時間安定性やCPU98%全原因の解消認定ではない。近端独立話者がないため自声認識の品質証明にも使わない。画面に音声入力警告が残ったが、両レーン投入・AEC処理・字幕翻訳は実際に進行した。

**検査**: 作業tree全体305 filesで303 PASS、2971 tests PASS/7 skip/2 timeout。タイムアウト2ファイルは無負荷で27 tests PASS。型検査・canonical native helper lineage・ad-hoc deep strict署名PASS。旧所有者コーパスgateはWhisper前提なのでApple版の品質証拠として流用せず、公開release gateはREDのまま。root文書checkerはserver所有の既存6違反でFAIL（report語彙4、BUILD-PLAN anchor2）。


**統合後の最終確認**: 主ブランチで全306 files / 2974 tests PASS、7 skip（maxWorkers=4）、型検査PASS。正規native helperを主ブランチから再生成し、最終ASAR `7f1b00910b2d4e19f4e79c14bdb36ae51e4aae4f44b0b68a60365c69529272d3` で同じpackaged E2Eを再実行してPASS。最終記録は上記JSON/PNGへ更新した。remote final4・translation done12、Apple子2/Whisper0、約20秒再生のapp family平均CPU14.60%、OS共有service下限6.49%。この数値は単一プロセスCPU98%の全条件解消を意味しない。今回の実装worktreeは統合・証跡移管後に削除した。

**通常起動版への反映**: `/Applications/自動通訳くん.app`を最終ASARへ入替、deep strict署名を再確認し通常起動した（PID49649、起動後単点CPU0.0%、Whisper serverなし）。旧版は`/var/folders/8l/31f8kc397n56z4g0sjl9y9k40000gn/T/jido-before-apple-eight-w61uukpk/自動通訳くん.app`へ退避。利用者のuserData・過去会議は削除していない。通常起動では録音や会議を開始していない。公開配布認定の変更ではない。

### 2026-09-14 独立監査: Whisper残存の除去と配布境界

OWNER依頼で、実装を担当していない別エージェント`independent_whisper_audit`へ独立監査を依頼した。対象は現行文字起こしへのWhisper実行、失敗時縮退、retry、環境変数、モデル取得、UI、通常build、Personal source kit、導入artifact。外部の人間や監査法人による認定ではない。

初回所見: 通常STTからWhisperを起動する経路は確認されなかったが、SetupGuideのruntime summaryはApple稼働でもWhisper、Boost時はOpenAI→Whisper縮退と表示し、Listen再試行4回失敗時の案内もWhisperを指した（P2）。親調査ではdefault `setup:models`が1.6GBモデルを取得し、Personal source kitがWhisperスクリプトを輸出、main helperの終了処理にserverPool依存が残ることを確認した。これらを残したままUI/実装全体の完了とは判定しない。

修正: 推論・server pool・scheduler・モデル取得・設定を`experimental/whisper/`へ移動し、main helperの取得/終了依存を削除。defaultモデル取得は話者埋め込みのみ、default `test:listen`はApple8実機smoke、旧実験コマンドは`future:whisper:*`に分離した。Personal source kitは将来用実装・取得スクリプトを含めない。再監査で輸出対象のproviderLifetimeテストだけがexperimentalに依存すると指摘され、Whisper部分をfuture専用テストへ切り出して閉包を修復した。旧Whisperモデル・履歴は削除していない。

現行経路と構造解析:

```text
会議/逐次local/Simul文字起こし → 共通factory → language引数検査 → Apple
                                          ↑                         │
                                          └──── retry ───────────────┘
旧model-retry IPC → no-op
開発setup:models → 話者モデルのみ
将来用コマンド → experimental/whisper → Whisper（製品へimport不可）
```

再試行の閉路はAppleへ戻るだけで、Whisperへ切り替わる辺はない。モデルの既存ファイルを持っていてもmainに取得・推論writerは存在しない。Boostの従来Realtime音声→音声通訳は別機能であり、Whisper fallbackではない。

```text
Personal/Commercial/source-kit compile → moduleParsed境界 → experimental依存なら失敗
通常packaging → assembled Resources検査 → Whisper/ggml資産なら失敗
監査済みapp.asar + Resources → deep strict署名検査 → Applicationsへ同一SHA配置
```

currentSpeechBoundaryは単なる文字列検索テストではなく実rollupで正常entryと推移的experimental importの負例を実行。資産検査はApple/話者ファイルを通し、Whisper binaryとggml modelを拒否する。Personal kitは独立監査が実際のexport対象465ファイルの依存を調べた。旧Whisperコーパスの合格は現行Apple品質を証明しないため、通常owner release gateはWhisperを起動せず`apple_owner_corpus_qualification_pending`でREDを返す。品質閾値を下げたり公開配布をGREENにしていない。

最終検証: 全308 files、2975 tests PASS、7 skip、typecheck PASS。独立監査は関連テスト、build/resourceの正負例、export閉包、owner gate非起動を再確認しsourceを受入。さらに`/tmp/jido-apple-audited/mac-arm64/自動通訳くん.app`の実体を独立確認し、Apple専用factory/8言語制限あり、旧model retry空、Whisper推論・取得・server起動/終了・旧overrideなし、誤Whisper案内なし、ResourcesのWhisper/ggmlなし、deep strict署名PASSと報告した。今回の混入防止は完了判定。最終ASAR SHA256は`17f7c51ea7e875d3f885877c8baf5bd2f99e3a80cb34b35dc7e193d4f82ac842`。Appleの長時間・全言語品質の公開認定は別途REDのまま。

通常アプリはCUAで会議停止中を確認して終了し、上記監査済みSHAへ入替、配置後deep strict署名とSHA一致を検査。旧版退避先は`/var/folders/8l/31f8kc397n56z4g0sjl9y9k40000gn/T/jido-before-whisper-audit-0g25m84h/自動通訳くん.app`。root文書検査は既存server所有6違反のためFAIL（今回変更外）。

導入後のCUA画面確認も完了。通常起動→設定→音声→「音声セットアップを診断…」で「音声認識 : Apple SpeechAnalyzer 端末内で音声認識します。」を確認し、旧Whisper表示なし。会議を開始せず設定を閉じて通常画面へ戻した。
