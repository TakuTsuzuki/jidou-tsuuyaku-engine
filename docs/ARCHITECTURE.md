# アーキテクチャ設計

> **役割**: レイテンシ予算・モデル選定・音声トポロジの根拠。**設計原則は
> [PRINCIPLES.md](PRINCIPLES.md) が正**(本書には置かない)。
> **更新条件**: 予算・採用モデル・トポロジを変えたとき。
> **読み方**: 該当する節だけ読む。

方針: **費用度外視、レイテンシと品質に全振り**。プラットフォーム(Zoom/Meet/Teams/…)非依存。

---

## 1. 全体像

会議アプリとの連携APIは一切使わない。**OSの音声入出力に割り込む**ことでプラットフォーム非依存を実現する。

```
┌ L: Listenエージェント(相手側の書き言葉) ────────────────────────────────┐
│ 会議出力 ─→ 実スピーカー(無変更)                                      │
│       └→ system output tap → remote whisper → 文字翻訳 → ログ/議事録 │
├ S-V: Speak音声エージェント(同時通訳音声の一本道) ──────────────────────┤
│ 実マイク → audio-feed(native raw/24k/480 samples)                     │
│             → translations WS → 翻訳AI音声 → 仮想マイク → 会議アプリ      │
├ S-T: Speak書き言葉エージェント ────────────────────────────────────────┤
│ S-Vのinput/output transcript deltaを購読(音声経路へは介入しない)      │
│       → me partial即時表示 → source+実送出訳を確定 → ログ/議事録     │
└ live外のme: renderer取込 → me whisper → ログ/議事録 ─────────────────┘
```

通常時は会議アプリが実マイクの生声を直接読む。通訳区間だけ既定入力を仮想マイクへ一時切替し、
会議に届けるのはAI訳音声のみ。既定出力と音量は一切変更しない。

アプリ本体は Electron(TypeScript/React)。プロセス構成:

- **main プロセス**: パイプライン実行(STT/翻訳/TTS/議事録のWS・API接続)、APIキー管理、グローバルホットキー、ウィンドウ管理
- **renderer**: コクピットUI(常時最前面・画面外配置可能なウィンドウ)、live外のme/逐次用オーディオキャプチャ(`getUserMedia` + AudioWorklet → PCM16をmainへIPC転送)、AI訳の仮想マイク再生

> Listen(me)と逐次通訳の取込はrenderer、同時通訳S-VはCoreAudio native取込で完全分離する。

## 2. Listen パイプライン(リスニング補助)

```
システム出力タップ ─(16kHz PCM16, 50msフレーム)→ Streaming STT
   ├─ partial(~150–300ms) ────────────→ EN字幕ペイン(即時、グレー表示)
   └─ final(発話区切り) ─→ EN字幕確定 ─→ Translator(LLM streaming)
                                             │  + ローリング文脈
                                             │  + 用語集/議題
                                             └→ JA訳ペイン(逐次表示)
```

### 設計判断

- **原文字幕と訳は別レーン**。原文は partial のまま即表示(耳の代わり)。訳は発話が確定した単位で文脈込みのLLM翻訳を流す(品質優先)。「原文は速く、訳は正しく」。
- **相手STTは会議言語を明示指定した場合、その言語へ固定**する。旧方針「認識は常にauto」は、
  ライブの細切れ窓がアイスランド語等へ誤判定される実地結果を受け廃止した。`auto`選択時だけ
  自動判定し、日英中以外と判定されたfinalを破棄する。me STTは言語混在を許すため`auto`を維持する
- **短窓・効果音の共通ノイズゲート**: LocalWhisperは有声0.4秒未満を推論前に破棄し、remote/meの
  finalは効果音表記とWhisper定型ノイズをUI・翻訳・議事録へ流さない
- **発言ログは日英併記が既定**。確定セグメントごとに原文以外の日・英(+自分の言語)を並列生成し、
  `TranscriptSegment.translations[lang]` に持つ(原文zhなら ja+en の2訳)。ビューは
  「日英併記 / 原文 / EN / JA」の4ボタン切替(`TranscriptView`)
- **自分の声も常時ロギング(S7-1/S17-5)**: live外は実マイクを第2のSTTセッションで書き起こし、
  live中はS-TがS-Vのinput/output transcriptを購読する。どちらも話者`me`としてログ・議事録へ合流する。
  フレームの振り分け(recordingはSpeak/idleはme-whisper/liveはどちらにも流さない)は
  `src/shared/micRouting.ts`の純関数。
  同一話者の近接確定は結合して意味単位で再翻訳(R17, segmentMerge.ts)
- **発言ログの採否はLogArbiterへ一元化(S19)**: remote/me-whisper/S-Tのfinalは、
  AI送出タイムラインと採択済み原文・訳文履歴を使うn-gram containment判定を通ったものだけを
  store/IPCへ書き込む。判定はローカル純ロジックで、音声取込経路に破棄を追加しない(R21)。
- **自分のAI発話も `me` セグメントとしてログ・議事録に記録**(source=母語原文、訳=実際に発話した文)
- 翻訳リクエストには常に **直近のローリング文脈**(確定transcript末尾 ~2000トークン+古い部分の要約)と**用語集**(会議前に登録+会話中に自動抽出)をsystem promptで渡す。訳語の一貫性(例: "deployment" を一度「デプロイ」と訳したら以後も統一)を保つ。
- 長い発話は句読点区切りでLLMに先行投入し、確定時に必要なら訳を差し替える(display上は diff 置換)。
- 話者分離はSTTのdiarizationをそのまま利用し、字幕に `S1:` `S2:` を付ける。

### レイテンシ予算(目標)

| 区間 | 目標 |
|---|---|
| 音声フレーム化+転送 | 50–100ms |
| STT partial 表示 | +150–300ms |
| 発話確定(end-of-turn検出) | +300–500ms |
| JA訳 first token | +300–500ms |
| **英語字幕まで** | **~400ms** |
| **日本語訳の出始めまで(発話終了から)** | **~800ms** |

## 3. Speak パイプライン(通訳モード)

v5: 普段の発言は**会議アプリが実マイクを直接使う**(生声経路にアプリを挟まない)。通訳は2方式(R19 v3):

- **逐次通訳(Fnダブルタップ)**: 開始で**既定入力が仮想マイクへ一時切替**され(S6-8)、生声は相手に届かない。
  話している間は翻訳音声をmainでバッファし(S8-9)、**確定タップ後にAI音声だけをまとめて送出**する
  (R7 v2: 「話し終える→その後AI音声」。生声・訳のオーバーラップ禁止)。送出完了で実マイクへ即復元
- **同時通訳(ヘッダー🌐トグル, Listen中のみ)**: `live`フェーズの常時セッション(S8-10)。
  S-Vが実マイクをCoreAudioでnative取込し、Realtime/simulの翻訳AI音声だけを仮想マイクへ送出する。
  原声ミックスは行わない(R19v4)。S-Tがセッションtranscriptを購読してmeログを作り、
  live中のme-whisperは停止する。PTT操作は無効。WSエラーは自動再接続、タイムアウトなし

どちらも録音中スピーカーはミュートしない(相手の声は常に聞こえる, S4-4)。
相手チャンネルは通訳フェーズにかかわらず常時取り込み、AI訳の回り込みだけをLogArbiterのテキスト意味層で除外する(S4-2v3/S19/R21)。

```
⌥Space 押下 ─→ 実マイク収音開始(会議アプリには流れない)
   └→ JA Streaming STT ─ partial ─→ Speakバーに日本語を逐次表示
⌥Space 解放 ─→ STT final ─→ Rewriter LLM(streaming)
   │   入力: JA発話全文 + 会議文脈 + ユーザースタイルプロファイル
   │   出力: 会議の流れに沿った自然な英語(冗長部分は要約してよい)
   └→ 英語ドラフト表示 ─┬→ [Enter] そのまま送出
                        ├→ [E] インライン編集して送出
                        └→ [Esc] 破棄
送出 ─→ TTS streaming(first audio ~40–100ms)─→ 仮想マイク NinjaMic 16ch(=会議のマイク)
```

### 設計判断

- **既定は確認ステップあり**(ドラフト表示→Enter)。慣れたら「自動送出モード」(final到達後に即TTS)へ切替可能。自動時の総遅延目標: マイクオフ→発話開始 **1.5s以内**。
- **スタイルプロファイル**: ユーザーの過去の発話(JA原文→採用されたEN)のペアを蓄積し、Rewriterのfew-shotに注入。「私ならこう言う」を学習する。編集して送出した場合は編集後の文を正解として保存(これが最良の学習データ)。
- Rewriterは「逐語訳」ではなく**要約・整形してよい**契約。日本語の言い淀み・重複は落とし、結論から話す英語に組み替える。
- TTSはLLMのstreaming出力を文単位でパイプし、全文完成を待たずに発話開始する。
- 割り込み対応: 送出中に再度ホットキーを押したらTTSを即停止(barge-in)。

### 通訳モードの2レーン(S8)

**リアルタイムレーン(OpenAIキー設定時の既定。逐次・同時とも)**: 実マイク16kHz PCM16→24kHzリサンプル→
`gpt-realtime-translate`(WS `/v1/realtime/translations`)→翻訳音声24kHz→rendererの
AudioWorkletリングバッファ(プリロール1500ms/フレーズ間1200ms・仮想マイクネイティブレートへ内部リサンプル)→仮想マイク NinjaMic 16ch。
入力言語自動判定。逐次では受信音声を確定タップまでmainでバッファ(S8-9)、同時では即時再生(S8-10)。
input/output transcriptを「me」セグメントとしてログ・議事録・スタイル学習へ記録。
終了タップ後は無音フレームを送ってサーバVADの確定を促し、残出力をドレインしてからidleへ。
実装は先行MVPの実証済み構成
(実マイク→Realtime Translation→仮想マイク、preroll付き再生)を移植したもの。

**ローカルレーン(キー未設定時のフォールバック)**: ローカルwhisper STT(言語自動判定+
S4-5言語ゲート)→LLM整形→TTS→仮想マイク、のバッチ型。

## 4. 議事録パイプライン

```
発話確定イベント毎(デバウンス ~3s):
  確定transcript + 前回のLive Minutes
    → LiveMinutesGenerator(高速モデル、非同期)
    → { 現在の論点、話者ごとの要点、決定事項、未解決論点 }

Listen停止/手動エクスポート:
  確定transcript + 会議ブリーフ
    → MinutesGenerator(品質重視モデル、非同期)
    → Markdown議事録
```

- Live Minutesは表示安定性のため前回状態をプロンプトへ渡し、発話確定から4秒デバウンスで差分更新する。
- 保存用議事録と過去会議プロファイル蒸留は共用の品質優先モデルを使う。
- 生成失敗は文字起こし保存を妨げず、注記付きMarkdownを残す。

## 5. モデル選定(2026-08時点)

**2026-08-11更新(S27)**: 競合Kanary.appのバンドル解析で、同社STT=macOS 26純正
SpeechAnalyzer/SpeechTranscriber・翻訳=Translation.framework(独自モデル同梱なし)と判明。
whisperのストリーミング劣化(チャンク境界+greedy+no-fallback)が品質差の主因のため、
**STT第一エンジンをApple SpeechAnalyzer(macOS 26+, ANE実行・費用ゼロ・オフライン)へ変更**。
whisper.cpp large-v3-turboは旧OS(14〜25)・SpeechAnalyzer非対応ロケール・E2E再現用の
縮退エンジンとして保持する。選択は`config.stt.engine`('auto'既定)で行い、autoは
実行時にOSバージョンとロケール可用性を照会して決める(R23: 特定言語前提を持たない)。

| 役割 | 採用 | 根拠 | 代替 |
|---|---|---|---|
| STT 聞き取り(日英中+auto) | **Apple SpeechAnalyzer(macOS 26+)** → 縮退: ローカル whisper.cpp large-v3-turbo(Metal) | Kanary解析+ストリーミング特性。whisper根拠は§5a | Deepgram Flux(EN専用、意味ベースturn検出)、AssemblyAI Universal-3 Pro(P50 ~150ms)、ElevenLabs Scribe v2 RT |
| STT 発話側(日英中) | **Apple SpeechAnalyzer(macOS 26+)** → 縮退: 同whisper | 同上 | OpenAI gpt-realtime-whisper、Deepgram Nova-3 multi |
| EN→JA 翻訳 | **GPT-5.6 Terra** streaming(cloud)/ **Apple Translation.framework**一本(local字幕, S30-3) | 品質/速度バランス。local字幕はApple MT+再試行のみ(LLM縮退はS30で廃止) | Claude Sonnet 5、GPT-5.6 Luna(最速) |
| JA→EN Rewriter | **GPT-5.6 Terra** + few-shotスタイル注入 | 同上 | Claude Sonnet 5 |
| 議事録・プロファイル蒸留 | **GPT-5.6 Sol** | 非同期の品質優先処理 | Claude Opus 5 |
| TTS | **Cartesia Sonic** | TTFA ~40–90ms で最速クラス | ElevenLabs Flash v2.5(表現力)、OpenAI gpt-realtime-2 |
| 統合S2S | **gpt-realtime-translate** | 音声→音声直訳専用モデル、$0.034/分 | — |

すべて `src/main/pipeline/*/` のインターフェース(`SttProvider` / `Translator` / `TtsProvider` / `Llm`)越しに使い、**プロバイダはconfigで差し替え可能**にする。ベンチ結果や新モデルで入れ替えが効く構造が本体。

### 5a. STTのローカル化(この端末での実測、2026-08-05)

開発機: **MacBook Pro / Apple M5 Max(18コア)/ 128GB RAM**。
whisper.cpp を arm64 + Metal でビルド(`vendor/whisper.cpp`。この端末のHomebrewはx86_64/RosettaのためMetal非対応バイナリしか入らず、ソースビルド必須)。

whisper-server(モデル常駐)+ large-v3-turbo での実測:

| 入力 | 推論時間 |
|---|---|
| EN 7.2秒(language=en) | **156ms**(RTF≈0.02) |
| JA 6秒相当(language=ja) | **197ms** |
| ZH 5秒相当(language=zh) | **158ms** |
| ZH(language=auto 自動判定) | **279ms** |

すべて認識テキストは完全一致。判断:

- **聞き取り/発話STTはローカル完結が最速**。クラウドSTTの往復100〜300msが消え、精度はlarge-v3-turboで同等。無料・キー不要・会議音声が外部へ出ない
- whisper-serverはファイル推論のみのため、`LocalWhisperStt` が擬似ストリーミングを実装(エネルギーVAD+発話バッファへの定期推論。partial ~400ms間隔、無音700msでfinal)
- ライブ逐次処理では短窓の自動言語判定が不安定なため、相手言語の明示指定時は`language`を固定する。`auto`時はサポート外言語finalを破棄する
- **落とし穴**: whisper-serverはlanguage省略時にenへ固定される。'auto'含め必ず明示送信する
- **翻訳・議事録のLLMはクラウド優先**。GPT-5.6級の翻訳品質・文脈理解はローカルでは代替が難しい。キー未設定・無効時はApple Foundation Modelsへ縮退する(S30-2)
- 弱点と代替: 意味ベースのend-of-turn検出(Deepgram Flux)やdiarizationが必要になったらクラウドSTTへconfig一つで切替可能

### 5c. ローカル完結モード(processingMode。2026-08-11 S30改訂: Apple純正一本化)

設定トグル `processingMode: 'cloud' | 'local'`(既定cloud)で、テキスト処理層とTTSだけを
端末内へ切り替える(キャプチャ層・音声経路は不変)。**2026-08-11のユーザー決定
「シンプルに、全部Apple純正で」により、旧スタック(llama.cpp/Qwen・Kokoro/say・
モデルDL機構=DESIGN-LOCAL-STACK.md)は全削除**した(復元はgit履歴)。

| 役割 | local選定(S30) | 備考 |
|---|---|---|
| STT | Apple SpeechAnalyzer(縮退: whisper.cpp=唯一残るローカルバイナリ資産) | §5冒頭・S27 |
| 字幕翻訳 | Apple Translation.framework一本(失敗はApple再試行。source不明はNLLanguageRecognizer自動判定) | S30-3 |
| LLM(議事録・逐次整形・simul翻訳) | **Apple Foundation Models(Apple Intelligence)** をOpenAI互換アダプタで`Llm`面へ差し込み(消費者無改修) | S30-1。コンテキスト約4Kトークン→prompt先頭切り詰め |
| TTS | Apple AVSpeech(導入済み最良声。高品質声はOS設定から手動DL) | S30-4 |
| live通訳 | SimulEngine強制(Realtimeはcloud専用) | 翻訳レーンはFM経由 |

- **追加ダウンロードゼロ**(Kanary同構成): モデル資産はすべてOS管理(mobileassetd)。
  アプリ配布物にモデルを同梱しない境界は§12d(COMMERCIAL-BRIEF)どおり
- 選択原理: local時はキー有無に関係なくApple固定。Apple Intelligence不可なら
  LLM=null+理由表示(**勝手にcloudへフォールバックしない**=データ主権を壊さない)。
  字幕翻訳はLLM非依存(Translation.frameworkだけで動く)
- 前提条件: macOS 26+/Apple Silicon/Apple Intelligence有効(議事録系)。
  非対応環境のローカルモードは字幕翻訳+文字起こしのみとなる
- cloudモードのキー無効時もFMへ縮退(旧Ollamaプローブは削除。S30-2)

## 5b. 多言語(日英中)

- UIで「相手の言語」(auto/en/zh/ja)と「自分の言語」(ja/en/zh)を選択(`ListenOptions`)
- Listen中も変更可能。相手言語変更はSTTセッションを即再起動し、自分言語変更は以後の翻訳・通訳ターゲットへ即反映する
- 字幕はSTTの原文をそのまま表示、訳は`myLang`へ(同一言語なら訳をスキップ)
- Translatorはmode: 'subtitle'(逐語・正確)/'speak'(要約・整形可)×targetLangの汎用設計
- Deepgram Fluxは現状EN専用。日中会議はlocal-whisper必須(configコメント参照)

### 概算コスト(1時間の会議)

| 項目 | 概算 |
|---|---|
| STT(Deepgram/AssemblyAI 常時) | ~$0.5–1 |
| 翻訳LLM(GPT-5.6 Terra, 常時streaming) | ~$1–3 |
| 議事録・プロファイル蒸留 | ~$0.1–0.5 |
| TTS(発話 10分相当) | ~$0.5–2 |
| **合計** | **~$2–6/h** — 費用度外視の方針どおり品質側に倒す |

## 6. コンテキスト管理

`ContextStore`(main プロセス、単一の真実源):

- `segments[]`: 確定transcript(話者・原文・訳・タイムスタンプ)
- `rollingSummary`: 古いsegmentをLLMで圧縮した要約(トークン上限管理)
- `glossary`: 用語集(事前登録+会話中の固有名詞自動抽出)
- `userProfile`: スタイルプロファイル(JA→EN採用ペアの蓄積、ローカルJSONに永続化)
- `meetingBrief`: 会議前に貼る議題・参加者・自分の立場

Translator / Rewriter / LiveMinutesGenerator / MinutesGenerator はこのストアを共用する。

## 7. UI(コクピット)

- 常時最前面(オプション)・フレームレスの横長ウィンドウ。サブディスプレイや画面端に置く想定
- コンテンツ列は全幅を使い、上段に**Listen(原文字幕 | 訳)**、下段に**Live Minutes(リアルタイム議事録)**を配置する。下部の**Speakバー**と上部のHeaderは全幅固定
- **Live Minutes**: 発言確定ごとにデバウンス(4s)で「今のissue(1行)・話者ごとの主張の要点・
  決定事項・未解決論点」をLLM(翻訳と同じ高速モデル)が差分更新。前回状態をプロンプトに渡して
  表示の安定性を保つ(`LiveMinutesGenerator`)
- partial はグレー→確定で黒、訳の差し替えはフェードで置換
- グローバルホットキー: `⌥Space` PTT、`Enter` 送出、`Esc` 破棄(Speakバーfocus時)

## 8. リスクと対策

| リスク | 対策 |
|---|---|
| 仮想マイクの設定が煩雑 | READMEに手順明記。起動時にデバイス検出して設定ガイドを表示 |
| STTのend-of-turn誤検出 | Flux/AssemblyAIのturn検出+無音閾値をconfig化 |
| LLM訳のhallucination | 原文(EN)を常に併記し、訳は補助という位置づけをUIで明示 |
| APIダウン | プロバイダ差し替え可能な構造+フォールバック順序をconfig化 |
| 機密会議の音声を外部APIへ送る | 起動時に明示、送信先一覧をREADME記載。将来ローカルモデル(Whisper large等)モード |

## 9. Speak操作(登録キー)

登録キーは⚙設定でGUI選択(`UserSettings.pttKey`): **Fn / 右⌘ / 右⌥ / 右⌃ / 無効**。
scripts/fn-listener.swift に引数でキー名を渡し、flagsChangedのkeyCodeで左右を判別する。

- **長押し**(350ms〜): 押している間通訳モード、離すと終了
- **ダブルタップ**: 逐次通訳開始 → もう一度**ワンタップ**で確定(AI音声はタップ後に送出=S8-9)。同時通訳(live)中はPTT操作を無視する
- 翻訳中/発話中のタップ = barge-in(即中断)
- 通訳モード中もスピーカーはミュートしない(S4-4。相手の声は常に聞こえる)
- 登録キー+他キーのコンボ(fn+矢印、⌘+C等)は無視する(KEY_COMBO通知)
- 検出はCGEventTap(要 入力監視権限)。権限なしでも **⌥Space トグル**が常に使える
- Rewriter失敗時・キー未設定時は原文をそのまま読み上げ。TTSはOpenAI(キー設定時)/ macOS say(キー不要)

## 10. 設定のGUI化

すべての設定(APIキー・TTSエンジン・Fnキー有効化)は⚙設定モーダルで完結する。
保存先: `userData/settings.json`(mode 600)。保存時に process.env へ反映しプロバイダを再初期化
(`ListenPipeline.refreshProviders`)。`.env` は開発時のフォールバックで、GUI設定が優先。

## 11. 議事録エクスポート

Listen開始時に`meeting-YYYYMMDD-HHmmss`を1つ採番し、停止時に同じstampで3階層を自動保存する:

1. `userData/recordings/<stamp>.wav` — 16kHz mono PCM16(10分ごとにpart分割、5秒ごとにWAVヘッダ更新)
2. `userData/transcripts/<stamp>.md` — 確定した文字起こし全文
3. `userData/minutes/<stamp>.md` — LLM議事録(非同期生成、失敗時も注記ファイルを残す)

文字起こしと議事録は確定セグメントが1件以上ある場合だけ作成する。LLM生成は停止処理を待たせない。

「📝 議事録」ボタンで、文字起こし全文+LLM議事録(概要/論点/決定事項/アクションアイテム)の
Markdownを生成して保存する。**特定アプリへの依存は既定では持たない**(連携はオプトイン)。

- **既定: 登録フォルダへ保存**(`UserSettings.minutesFolder`)。未登録なら初回エクスポート時に
  フォルダ選択ダイアログを出し、選択を記憶する。⚙設定からも変更可。保存後はFinderで表示
- frontmatter(`title` / `created` / `updated` / `tags: [議事録]`)はObsidian互換の汎用形式で常に付与
- OpenAIキー未設定時は要約なしで文字起こしのみ出力(機能自体は動く)

### アプリ連携(オプトイン)

⚙設定の「アプリ連携: Inkdown」をONにすると、保存先が**InkdownのVault**になる:

- Vaultパスは `~/Library/Application Support/inkdown/settings.json` の `vaultPath` から解決
  (フォールバック: `~/Documents/InkdownVault`)。Inkdown未検出時はチェック不可
- ノートは `Vault/議事録/` サブフォルダへ(Inkdownの`listNotes`はdepth3まで走査するため一覧に出る)
- frontmatterは Inkdown の `vault.js` parseFrontmatter と互換(インライン配列のtags)
- 保存後 `open -a Inkdown` で開く(失敗時はFinderで表示)
- 将来ObsidianやNotion等の連携を足す場合も同じ「連携先が保存先を差し替える」モデルで拡張する

## 12. 音声セットアップの全自動化(S6 v3)

商用要件「ダウンロード→起動→パスワード1回→使える」を満たす構成:

- **ドライバ同梱(S6-1)**: 仮想マイクドライバのpkgを `vendor/drivers/` に同梱。初回起動時に
  未導入を検出したら管理者認証1回で自動インストール+`killall coreaudiod`(再起動不要)。
  用途は通訳AI音声の注入口のみ。どのドライバを同梱・優先するかは §12c(仮想マイクドライバ戦略)が正
- **タップ方式(S6-9)**: 会議音声は Core Audio プロセスタップ(scripts/audio-tap.swift,
  自プロセス除外・16kHz mono PCM16)で「実際に鳴っているシステム出力」から取得。
  既定出力・音量には一切触れない。初回のみmacOSの「システムオーディオ録音」許可が要る
- **通訳モード区間の入力切替(S6-8)**: 録音開始で既定入力→仮想マイク(会議アプリへは無音)、
  idle復帰・barge-in・ウォッチドッグ・終了時に必ず実マイクへ復元(speak.ts setState契機)。
  会議アプリ側は「システムと同一」設定ならゼロコンフィグで追従する
- **マイク解決(S7-7)**: アプリ自身のマイクキャプチャは常に具体的な実マイクIDへ固定
  ('default'追従だと通訳切替の瞬間に仮想マイクを拾ってしまう)
- 判断ロジックは `src/main/audioPlan.ts`(純関数)+ `tests/audioPlan.test.ts`。
  実行は `scripts/audio-setup.swift` + `src/main/audioSetup.ts`

## 12a. 信頼性設計 → PRINCIPLES.md へ移設

旧「もぐらたたきを機構で断つ4原則」(2026-08-06)と第5原則「キャプチャ層は神聖」は、
**[docs/PRINCIPLES.md](PRINCIPLES.md) が唯一のオーナー**になった(2026-08-11 のドキュメント再設計)。
ここには残さない。対応は次のとおり:

<<<<<<< HEAD
| 旧§12aの原則 | 現在の所在 |
|---|---|
| 1. 単一チョークポイント(`gateSttEvent`) | [CORE-2](PRINCIPLES.md#core-2) |
| 2. 設定は使用時参照+無効化フック | [CORE-5](PRINCIPLES.md#core-5) / S11-1〜3 |
| 3. 音声を遮断し得る部品はフェイルオープン | [CORE-2](PRINCIPLES.md#core-2) / [AP-05](ANTIPATTERNS.md#ap-05) |
| 4. 流量保存の自己監視 | [CORE-2](PRINCIPLES.md#core-2) / S14 |
| 5. キャプチャ層は神聖 | [CORE-2](PRINCIPLES.md#core-2) |
| (新設)レーンは互いをブロックしない | [CORE-1](PRINCIPLES.md#core-1) |
=======
1. **単一チョークポイント原則(S1-8 v2)**: 「何を表示・翻訳・記録してよいか」の判定は
   純関数 `gateSttEvent` の1箇所に集約し、partial・finalの**全経路**が必ず通る。
   破棄には後始末(孤児partialの`TRANSCRIPT_REMOVE`)が伴う。判定ロジックを呼び出し側に
   書き足すことを禁止する(再発様式: final だけ塞いで partial が漏れた)
2. **設定は使用時参照+キャッシュ元は無効化フック必須(S11-1〜3)**: 言語などのライブ設定は
   使用時に単一ソース(`listen.getLangs()`)を読む。外部セッション等でキャッシュが避けられない
   場合は、変更適用関数(`LISTEN_SET_LANGS`ハンドラ)に無効化フックを**登録制**で追加する
   (再発様式: セッション生成時の言語コピーが取り残された)
3. **音声を減衰・遮断し得る部品はフェイルオープン(S8-11 v2)**: SilenceGate等、送出音声を
   堰き止め得る機構は「適応閾値+一定時間無転送で自動バイパス+警告」を必須仕様とする。
   出力先は仮想マイクのみ(スピーカーへのフォールバック禁止=S8-4改3)、経路の解体は再生完了後
   (S8-5 v2)(再発様式: 固定閾値の誤分類で全フレーム破棄=完全無音)
4. **流量保存の自己監視(S14)**: パイプライン各ホップ(mic→gate→RT送信→RT受信→
   renderer再生→仮想マイク)のフレーム/バイトカウンタを計測し、上流が流れているのに下流が
   一定時間ゼロの区間を検出したら、状態メッセージで即時可視化+可能な自動復旧を行う。
   「無音のまま誰も気づかない」状態を構造的に不可能にする
>>>>>>> master

## 12b. Audio Engine v4(2026-08-07 全面再設計)

実地報告「自分が話すと相手の書き起こしが落ちる」の根治を起点に、音声系を6層で再設計した。
W1〜W4は実装完了。**詳細設計は [archive/DESIGN-AUDIO-ENGINE-V4.md](archive/DESIGN-AUDIO-ENGINE-V4.md)**
(役割終了。現行の振る舞いは SPECS.md が正)。要点:

- **キャプチャ層は神聖**([CORE-2](PRINCIPLES.md#core-2)): キャプチャ〜STT投入間の音声フレーム破棄を全廃。
  タップ/マイクは無条件でAudioJournal(120sリング, S1-12)へ入り、破棄判定は意味層のみ
- **whisperはch別プロセスプール**(S1-9): 相手ch専用:8178/自分ch+Speak:8179。
  単一プロセスの/inference mutex直列化が「相手final十数秒遅延」の主因だった
- **推論はInferenceScheduler**(S1-10): final絶対保証FIFO+partial畳み込み+末尾10s窓。
  VADは適応閾値+ヒステリシス+400msプリロール(S1-11。固定閾値500は上限へ降格)
- **仮想マイクルートはAudioRouteManager**(S6-8v4): desired-state直列キューでexit→enterを合流。
  既定入力の仮想マイク固着レースを構造的に排除。起動時クラッシュ復帰(S6-11)
- **再生位置が第一級**(S15): workletがplayedSamples/activityを報告し、
  文ハイライト(R22-3)とサイドチェーンダッキング(R22-2)を実再生ベースで駆動
- **liveエンジンはinterface越し**(S16): gpt-realtime-translate(既定)と自前SimulEngine
  (逐語コミット型: commitPolicy+guardAppendでINV-1/2を機械保証、用語集・文脈注入可)を
  `LiveInterpreterSession` 境界で差し替え可能。既定はベンチ計測で決定・縮退は片道realtime

## 12c. 仮想マイクドライバ戦略(2026-08-10 決定)

**決定: 自前ドライバ NinjaMic(`../drivers/`, Rust製HAL AudioServerPlugIn)を製品の**唯一**の
経路とする。BlackHole は「ユーザー自身がインストールする非常口」へ格下げした(2026-08-10)後、
S30-14(2026-08-11)で候補リスト・同梱pkg・開発機のいずれからも撤去済み。**

背景と根拠:

- **GPL/ライセンス**: BlackHole は GPL-3.0 で、上流(Existential Audio)は README で
  「GPLアプリ以外での利用は要連絡(商用ライセンス)」と明示している。法的には仮想デバイスは
  別プロセス(coreaudiod)+Core Audio API 経由の arm's length 通信であり、同梱しても本体が
  GPL派生物になる可能性は低い(mere aggregation)。しかし pkg を製品に同梱=頒布(convey)する
  以上、上流の明示的スタンスとの紛争リスクが残り、法人販売(Mac miniプリインストール含む)の
  調達審査でも説明コストが高い。NinjaMic は GPLコードを見ないクリーンルーム再実装であり
  この問題が発生しない(開発経緯・独立性の証跡は `../drivers/docs/PROVENANCE.md` に記録。
  外部仕様は `../drivers/docs/SOFTWARE-SPECIFICATION.md`)
- **保守負荷は低いと評価**: AudioServerPlugIn API はユーザー空間かつ 10.9 時代からほぼ不変で、
  本家 BlackHole のリリース頻度の低さ(数年で0.4→0.5)が保守の軽さの証左。NinjaMic は
  外部crate依存ゼロ・UI/常駐なし・検証ハーネス付きで「機能凍結+年1回検証」で回せる規模。
  年次コストは macOS ベータ(6月〜)で既存E2E(V3/V8)+`../drivers/docs/VERIFICATION.md` を
  回す数日程度を見込む
- **有事のヘッジは環境変数へ移した(S30-14で変更)**: 候補リストは
  `VIRTUAL_MIC_CANDIDATES = ['NinjaMic 16ch']`(src/shared/virtualMic.ts)の1件のみ。
  仮想マイクが2つ入っている端末で「アプリは片方へ再生/会議アプリと診断はもう片方を参照」
  という食い違いが起き、AI音声が相手に届かないのに原因が見えない事故が実発生したため、
  暗黙のフォールバックは廃止した。OSアップデート等で NinjaMic が壊れた場合は
  「別の仮想マイクを本家から自分でインストールし、`JIDO_VIRTUAL_MIC` でその名前を
  明示指定してもらう」案内でアプリ無修正のまま稼働できる(ユーザー自身のインストール
  なら当方の頒布に当たらない)。この避難経路はサポート文書に明記しておく
- **残存リスク**: Apple が HAL plugin 方式自体を廃止する可能性(AudioDriverKit への移行強制)。
  現時点で兆候なし・業界全体が同方式のため、発生時も相対的不利にはならないと判断

運用ルール:

1. **同梱するpkgは `vendor/drivers/NinjaMic.pkg` のみ**(自動セットアップ導線= `audioSetup.ts`
   の `DRIVER_PKG`)。GPLドライバのpkgはリポジトリにも配布物にも置かない
2. BlackHole 等のGPLドライバを主経路へ戻す変更・pkg を同梱する変更は、本節の再決定
   (ライセンス再評価)を伴わない限り禁止
3. NinjaMic の外部仕様変更は `../drivers/docs/` の仕様書・検証手順の更新を伴うこと

## 13. マイルストーン

1. **M0 環境構築** ✅: docs、Electronスケルトン、provider interface、UI枠
2. **M1 Listen MVP** ✅: 音声キャプチャ → ローカルwhisper字幕(日英中)→ GPT-5.6訳
3. **M2 Speak MVP** ✅: Fn/⌥Space録音 → ローカルwhisper STT → Rewriter → TTS → 仮想マイク
4. **M3 議事録** ✅(基本): Live Minutes、議事録md+Inkdown連携、設定GUI
5. **M4 磨き込み**: Cartesia/ElevenLabs TTS実装、用語集自動抽出、gpt-realtime-translateモード、
   会議ブリーフ入力UI、ローリング要約、スタイル学習の永続化
