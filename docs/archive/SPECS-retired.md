# SPECS-retired — 廃止された仕様

> **役割**: SPECS.md から削除した仕様の墓場。**現行の振る舞いの根拠にしない**。
> **読む理由**: 「なぜこの機能が無いのか」を調べるとき。復活を検討する前に必ず読む。
> 撤廃の背景と教訓は [ANTIPATTERNS.md](../ANTIPATTERNS.md) にある。
> 全文の履歴は git(`git log -p docs/SPECS.md`)にある。


## S27. Apple純正STTエンジン(macOS 26+)

**S32-3(2026-08-14)でApple STT(SpeechAnalyzer)を撤去**: 実声A/Bベンチで
クラウド(OpenAI Realtime)が最上位、Appleが最下位+幻覚傾向(AP-20)という
ユーザー決定。エンジン選択・フェイルオープンの問いは S32-1 が引き継いだ
(縮退の防御は `sttFailOpen.test.ts` がクラウド→whisperの形で継続)。
翻訳(S27-7)・TTS(S27-9)・幻覚フィルタ(S27-12)は現行のまま SPECS.md にある。

| ID | 内容 |
|---|---|
| S27-1(廃止 2026-08-14 S32-3) | stt-appleヘルパー(SpeechAnalyzer、NDJSONプロトコル、無音キープアライブ)。キープアライブはSpeechAnalyzer固有の解析停止対策であり、クラウドSTTへは**移植禁止**(無音への課金と幻覚) |
| S27-2(廃止 2026-08-14 S32-3) | ロケール解決(`config.appleStt.locales`)。クラウドSTTはISO-639-1でアプリの言語コードがそのまま通るため表ごと不要 |
| S27-3(廃止 2026-08-14 S32-3) | エンジン自動選択(Apple probe+言語具体値)。後継はS32-1の`decideSttEngine({engine, mode, cloudActive})` |
| S27-4(廃止 2026-08-14 S32-3) | NDJSONイベント変換(`NdjsonBuffer`/`AppleSttEventMapper`)。後継はS32-1の`OpenAiSttEventMapper`(item_id採番) |
| S27-5(廃止 2026-08-14 S32-3) | Apple→whisperフェイルオープン。**防御の性質はS32-1(クラウド→whisper)が同型で継続**し、`sttFailOpen.test.ts`を書き換えて維持 |
| S27-6(廃止 2026-08-14 S32-3) | Apple vs whisperのA/Bベンチ(stt-bench-apple.ts、retiredヘッダーで史料残置)。CER純関数`textMetrics`は言語非依存の資産として現存 |
| S27-8(廃止 2026-08-11) | AppleFirstTranslator(Apple優先+LLM縮退)と`decideMtRoute`はS30-3(Apple一本+再試行)で置換し削除 |
| S27-10(廃止 2026-08-11) | LocalTtsRouter(Apple→Kokoro→say)と`appleVoiceUsable`品質ゲートはS30-4(Apple一本)で置換し削除 |

## S7. 自分の声(常時ロギング)

| ID | 内容 |
|---|---|
| S8-17(撤廃 v9) | renderer入力に必要だった`preLiveBuf`/`liveStarting`/追い付き投入は、S17のnative VoiceAgentでトグルON後にヘルパーが直接取込を開始する構成へ移行したため全廃 |
| S7-9(廃止 2026-08-15 S33-4a) | rendererマイク起動のレース安全(getUserMedia解決前のフェーズ進行で取得済みストリームを即close=世代カウンタ)。判定: 問いの主体「rendererのgetUserMedia」がS33-4a(取込のネイティブ化)で消滅したためretire。防御の性質(停止指示がin-flightの解決に勝つ)は`MicSessionController`の世代ガードが同型で継続し、`micSession.test.ts`「停止指示が在庫中の解決より優先される」が守る |

## S8. リアルタイム通訳レーン(gpt-realtime-translate)

| ID | 内容 |
|---|---|
| S8-7(撤廃 v8) | 原声ミックス(boost+compressor+duck→BH16)は**全廃**。同時通訳の送出はAI訳のみ(R19v4/EpiAgent準拠)。ミックス起因のクリップ(実測3388サンプル)・自己相殺・ダッキング機構も同時に撤去 |
| S8-11(撤廃 v8) | SilenceGate(無音スプライス=時間軸切り詰め)は**全廃**し、S8-16のInputGate(閉時ゼロ送出=時間軸維持、既定無効)へ置換。liveHoldSecスライダーも削除 |
| S7-10(v4・撤回) | 旧「ECのみOFF、NS/AGC維持」および「全OFFで幻覚翻訳」の知見は、16k→24kアップサンプル+ブースト時代の条件によるものだったため撤回する。48k直送+20ms送信の実測でEpiAgent同等の完全rawが安定したため、現仕様はS7-19(v2)を正とする |

## S21〜S26. 商用コクピットUI v2

| ID | 内容 |
|---|---|
| S22-1(廃止 2026-08-10) | 共有セーフモード(🛡/⌘⇧Hトグル)は**実装当日にユーザー判断で撤回**: ①サイドバー非表示(S26-5)で履歴は隠せる ②contentProtection(S22-2、既定ON)で画面共有にそもそも映らない、の2つと機能が重複し、第3のモードは混乱の元。`SHIELD_TOGGLE` IPC・シールドUI・設定マスクを全撤去 |

## S20. ローカル完結モード

| ID | 内容 |
|---|---|
| S20-3(廃止 2026-08-11) | llama-serverライフサイクルはS30-1(Apple FM)で置換し削除 |
| S20-6(廃止 2026-08-11) | Kokoro-82M TTSはS30-4(Apple AVSpeech一本)で置換し削除(onnxruntime-node依存ごと) |
| S20-7(廃止 2026-08-11) | Kokoro用G2PはS30-4で不要になり削除(kuromoji/pinyin-pro/phonemizer依存ごと) |
| S20-8(廃止 2026-08-11) | Kokoroサンプル生成は削除。試聴は`scripts/experiments/tts-bench-apple.ts`(Apple声)で行う |
| S20-11(廃止 2026-08-11) | simul-bench(llama/Kokoro計測)はスタック削除に伴い撤去 |
| S52-2(後半・廃止 2026-09-24) | クラウドSTTの「確立後イベント0のエラー死」連続時にローカル whisper へ強制縮退する機構。認識が Local/Boost とも Apple のみ(S62-1)になり到達不能だったため listen から撤去。heartbeat の前半は S52-2 に残る |
| S1-14(廃止 2026-09-24) | OpenAI 直結 STT の completed を安定化窓で並べ直す client 側 TranscriptAssembler。cloud STT が製品経路から外れ(S62-1)到達不能だったため listen から撤去。実装は `experimental/cloud-stt/transcriptAssembler.ts` |
| S20-12(廃止 2026-08-11) | アプリ内モデルDL機構はS30-5(ダウンロードゼロ)で不要になり削除。Whisperモデルのみ`setup:models`責務のまま |
| S20-13(廃止 2026-08-11) | モデル取得UIはS30-5で削除(ローカル選択時は「追加ダウンロード不要」の説明のみ) |
| S20-14(廃止 2026-08-11) | llama/Kokoro資産診断はS30-5で削除。セットアップ画面はApple Intelligence有効化と高品質声のOS設定導線を案内する |
| S20-16(廃止 2026-08-11) | onnxruntime隔離はKokoro削除(S30-4)で不要になり撤去 |

## 原声ミックス・ダッキング(R19 v4 / R22-2 で撤廃。2026-08-11 にSPECSから移設)

実装に `attachMicMix` / `micGain` / `duckGain` の参照は1件も残っていない(実測)。
撤廃の理由は [ANTIPATTERNS.md の撤廃した試行](../ANTIPATTERNS.md#撤廃した試行なぜやめたか)。

| ID | 内容 |
|---|---|
| S8-7(v5) | **原声ミックスはdesired-state**: `attachMicMix`は宣言(stream+gain)を保持し、プレイヤーが再生成されても(playback-stalled復旧・BH16再解決・ストリーム再開)宣言が生きている限り新プレイヤーへ**自動再接続**する。`detachMicMix`で宣言を撤回。旧実装はFlowMonitorのabort→closePlayerで原声が切れたまま二度と戻らない実地バグがあった(App.tsxのeffect依存が再発火しない) |
| S8-8 | ミックス音量は設定スライダー(0〜1)で調整可能。original=生声/translated=AI音声。保存時に稼働中セッションへも即時反映し、値は0〜1へクランプ(不正値は1)。**desired-state宣言のgainにも反映**(S8-7v5) |
| S15-3 | (R22-2/INV-4)**動的ダッキング**: workletが実出力の有無をhangover(150ms)付き`activity`遷移として通知し、rendererは原声ミックスチェーンの`duckGain`(compressor→duckGain→userGain)を`setTargetAtTime`でランプする(ON=×0.4/attack 60ms、OFF=×1/release 300ms)。判定は**フェーズではなく実再生**(worklet=唯一の真実源)のためエンジン非依存で、AI音声レーンには作用しない。`duckTransitions`カウンタで遷移の発生を機械観測できる |
