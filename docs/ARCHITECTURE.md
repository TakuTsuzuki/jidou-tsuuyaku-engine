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
│       └→ system output tap ─┬→ Apple/cloud STT / whisper縮退 → ログ/議事録│
│                             └→ AEC far-end参照                         │
├ S-V: Speak音声エージェント(同時通訳音声の一本道) ──────────────────────┤
│ 実マイク → audio-feed(native raw/48kHz/2400 samples=50ms)             │
│             → translations WS → 翻訳AI音声 → 仮想マイク → 会議アプリ      │
├ S-T: Speak書き言葉エージェント ────────────────────────────────────────┤
│ S-Vのinput/output transcript deltaを購読(音声経路へは介入しない)      │
│       → me partial即時表示 → source+実送出訳を確定 → ログ/議事録     │
└ live外のme: 実マイクraw → AEC near-end → Apple/cloud STT / whisper縮退 ┘
```

通常時は会議アプリが実マイクの生声を直接読む。通訳区間だけ既定入力を仮想マイクへ一時切替し、
会議に届けるのはAI訳音声のみ。既定出力と音量は一切変更しない。

アプリ本体は Electron(TypeScript/React)。プロセス構成:

- **main プロセス**: パイプライン実行(STT/翻訳/TTS/議事録のWS・API接続)、APIキー管理、
  `helperProcesses.ts`経由のnative音声取込・再生、グローバルホットキー、ウィンドウ管理
- **renderer**: コクピットUI(常時最前面・画面外配置可能なウィンドウ)と利用者入力。
  音声取込・再生の所有権を持たない(S33/AP-22)

> Listen(me)・逐次通訳・同時通訳S-Vの取込と仮想マイク再生はmainのnative helperが所有し、
> rendererの生存状態から音声経路を分離する。

## 2. Listen パイプライン(リスニング補助)

```
システム出力タップ ─(16kHz PCM16, 50msフレーム)→ Streaming STT
       └─ raw far-end ─┐
実マイク raw 16k ──────┴→ WebRTC AEC3 → STT用gain → me Streaming STT
   ├─ partial(~150–300ms) ────────────→ EN字幕ペイン(即時、グレー表示)
   └─ final(発話区切り) ─→ EN字幕確定 ─→ Translator(LLM streaming)
                                             │  + ローリング文脈
                                             │  + 用語集/議題
                                             └→ JA訳ペイン(逐次表示)
```

### 設計判断

- **原文字幕と訳は別レーン**。原文は partial のまま即表示(耳の代わり)。訳は発話が確定した単位で文脈込みのLLM翻訳を流す(品質優先)。「原文は速く、訳は正しく」。
- **相手STTは新profileの具体的な会議言語へ固定**する。旧方針「認識は常にauto」は、
  ライブの細切れ窓がアイスランド語等へ誤判定される実地結果を受け廃止した。相手`auto`はlegacy
  migration/history読込に限り、新会議へ渡さない。me STTは保存済み`selfLanguage`のexact hintで認識し(S1-1 v4 / AP-60)、意味ゲートを通す
- **短窓・効果音の共通ノイズゲート**: LocalWhisperは有声0.4秒未満を推論前に破棄し、remote/meの
  finalは効果音表記とWhisper定型ノイズをUI・翻訳・議事録へ流さない
- **発言ログは`訳＋原文`が既定**。
  確定セグメントの訳は`TranscriptSegment.translations[lang]`に両発話lane分を保持する。
  表示形式`訳＋原文`/`原文`と発話者`両方`/`相手のみ`/`自分のみ`は別の状態である。
  表示filterはrendererの純粋射影に限定し、ContextStore、session log、議事録入力を変更しない。
- **既存字幕の再翻訳は優先queueを通す**。
  remote/meは独立laneとし、同laneでliveをbackfillより優先し、backfillをnewest-firstに取り出す。
  各workは会議generation、言語revision、対象言語を捕捉し、旧revisionのdeltaと保存を破棄する。
- **自分の声も常時ロギング(S7-1/S17-5)**: live外は実マイクを第2のSTTセッションで書き起こし、
  live中はS-TがS-Vのinput/output transcriptを購読する。どちらも話者`me`としてログ・議事録へ合流する。
  フレームの振り分け(recordingはSpeak/idleはme-whisper/liveはどちらにも流さない)は
  `src/shared/micRouting.ts`の純関数。
  同一話者の近接確定は結合して意味単位で再翻訳(R17, segmentMerge.ts)
- **スピーカー回り込みはSTT前に抑制(S64)**: system tapのraw 16kをfar-end、gain前の実マイクraw
  16kをnear-endとしてWebRTC AEC3へ50ms単位で渡す。remote STTと録音はrawのまま、me STTだけ
  AEC後に6倍gainする。処理不能時は200ms以内に同じrawをexact 1回返し、captureを止めない。
  後段のcross-lane判定は内部混線への補助防壁で、物理的な室内反射の代用にはしない
- **発言ログの採否はLogArbiterへ一元化(S19)**: remote/me-whisper/S-Tのfinalは、
  AI送出タイムラインと採択済み原文・訳文履歴を使うn-gram containment判定を通ったものだけを
  store/IPCへ書き込む。判定はローカル純ロジックで、音声取込経路に破棄を追加しない(R21)。
- **自分のAI発話も `me` セグメントとしてログ・議事録に記録**(source=母語原文、訳=実際に発話した文)
- 翻訳リクエストには常に **直近のローリング文脈**(`promptMaxTokens=1200`、
  `verbatimRecentSegments=12`、`digestMaxTokens=400`)と**用語集**(会議前に登録。会話中の自動抽出はM4の未実装項目)をsystem promptで渡す。
  訳語の一貫性を保つ。
- 長い発話は句読点区切りでLLMに先行投入し、確定時に必要なら訳を差し替える(display上は diff 置換)。
- 話者分離はsherpa-onnx話者埋め込み+オンラインクラスタ(S10、[DIARIZATION](DIARIZATION.md))で、字幕に `S1:` `S2:` を付ける。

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
- **同時通訳(Boost中だけヘッダーに現れる独立switch=R25-4)**: `live`フェーズの常時セッション(S8-10)。
  S-Vが実マイクをCoreAudioでnative取込し、Realtime/simulの翻訳AI音声だけを仮想マイクへ送出する。
  原声ミックスは行わない(R19v4)。S-Tがセッションtranscriptを購読してmeログを作り、
  live中のme-whisperは停止する。PTT操作は無効。WSエラーは自動再接続、タイムアウトなし

どちらも録音中スピーカーはミュートしない(相手の声は常に聞こえる, S4-4)。
相手チャンネルは通訳フェーズにかかわらず常時取り込む。通常Listenの実スピーカー→実マイク回り込みは
S64のsystem-audio参照AEC、通訳AI訳のログ回り込みはLogArbiterのテキスト意味層で除外する(S4-2v3/S19/R21)。

```
Fnダブルタップ ─→ 既定入力を仮想マイクへ一時切替(S6-8)。実マイク収音(会議アプリには流れない)
   └→ STT(Boost=OpenAI Realtime / 端末内=Apple SpeechAnalyzer or whisper) ─ partial ─→ 発話ドックに逐次表示
Fnダブルタップ(確定) ─→ final ─→ 翻訳(Boost=Rewriter LLM / 端末内=Apple Translation speak lane)
   └→ TTS(Boost=OpenAI / 端末内=AVSpeech)をmainでバッファ ─→ 確定後にAI音声だけをまとめて仮想マイクへ送出(R7 v2)
送出完了 ─→ 既定入力を実マイクへ即復元(CORE-3)
```

### 設計判断

- **確認ステップは持たない**(S4-1: 確定タップ=送出。旧案「ドラフト表示→Enter/E/Esc」は撤回)。総遅延目標: 確定タップ→AI音声開始 **1.5s以内**。
- **スタイルプロファイル**: ユーザーの過去の発話(JA原文→採用されたEN)のペアを蓄積し、Rewriterのfew-shotに注入。「私ならこう言う」を学習する。編集して送出した場合は編集後の文を正解として保存(これが最良の学習データ)。
- Rewriterは「逐語訳」ではなく**要約・整形してよい**契約。日本語の言い淀み・重複は落とし、結論から話す英語に組み替える。
- TTSはLLMのstreaming出力を文単位でパイプし、全文完成を待たずに発話開始する。
- 割り込み対応: 送出中に再度ホットキーを押したらTTSを即停止(barge-in)。
- 上記のRewriter/スタイルプロファイルはBoost(cloud)経路。端末内はApple Translation(speak lane)で逐語訳し、要約・整形はしない。

### 通訳モードの2レーン(S8)

**リアルタイムレーン(OpenAIキー設定時の既定。逐次・同時とも)**: 実マイク48kHz PCM16を
main入口で24kHzへ整数比ダウンサンプル→`gpt-realtime-translate`(WS `/v1/realtime/translations`)→
翻訳音声24kHz→main所有のネイティブ再生(`audio-play --stream`、初回/フレーズ間とも固定300msプリロール)→
仮想マイク NinjaMic 16ch。
入力言語自動判定。逐次では受信音声を確定タップまでmainでバッファ(S8-9)、同時では即時再生(S8-10)。
input/output transcriptを「me」セグメントとしてログ・議事録・スタイル学習へ記録。
終了タップ後は無音フレームを送ってサーバVADの確定を促し、残出力をドレインしてからidleへ。
実装は先行MVPの実証済み構成
(実マイク→Realtime Translation→仮想マイク、preroll付き再生)を移植したもの。

**端末内レーン(標準モード=P-12)**: Apple SpeechAnalyzer/whisper STT(exact locale+S4-5言語ゲート)→Apple Translation(speak lane、S30-9)→AVSpeech TTS→仮想マイク、のバッチ型。同時通訳は提供しない。

## 4. 議事録パイプライン

```
開始5分後、以後は最短5分間隔(直近確定から4秒のquiet後):
  新着の確定segment
    → 上限内チャンクごとの根拠候補抽出(高速モデル、非同期)
    → segment ID + 完全一致quote検証
    → 本文・話者を同一segmentから取る重複のない根拠付き台帳
    → Live用の有界投影

Listen停止:
  全確定segment
    → 検証済み台帳の決定的Markdownを非同期保存

手動の「詳細議事録」:
  全確定segment
    → 同一話者の反復を除去
    → Apple FM上限内の時系列chunkへ分割
    → evidence ID必須の議題別長文編集と話者推定(品質重視モデル)
    → Next Action/決定/概要/議事詳細/参加者をMarkdown統合
    → 登録フォルダへ保存しFinderで表示
```

- 生成済みLive Minutesを次のプロンプトへ戻さない。前回の検証済み台帳だけをmainが保持し、新着原文からの
  候補を決定的に追加する。発話ごとのデバウンス生成は廃止し、`liveMinutes={startDelayMs:5分,
  intervalMs:5分, quietMs:4_000}`の低頻度tickで更新する。
- Liveは新規会議で`簡潔`投影を既定とする。長文詳細版は手動生成に分離し、狭い右ペインへ全文を押し込まない。
- Liveでは話者を再推測せず、音声レーンの`me / S1 / S2 / S?`を全sectionへ保持する。詳細版だけが
  参加者情報と応答文脈から話者名を推定し、入力にない氏名は後段validatorが拒否する。
- 保存用議事録と過去会議プロファイル蒸留は共用の品質優先モデルを使う。
- 生成失敗は文字起こし保存を妨げず、注記付きMarkdownを残す。

## 5. モデル選定(2026-08時点)

**2026-09-13更新(S62/S69-2/R25-2v4)**: BoostのSTTは言語別選択とする。Apple対応言語は端末内、非対応のみOpenAI/relay。
対応言語の字幕遅延予算はS62の端末内測定（final lag中央値203ms）を参照し、Boostでの実測はPMの実音声gateで確認する。
端末内は、導入済みexact localeでApple SpeechAnalyzerの真のstreaming経路を優先し、
`auto`・asset/権限不備・非対応・起動失敗時はwhisper.cppへ縮退する。旧Apple実装の
言語切替崩れと偽無音keepaliveは復活させない。Apple Translation / Foundation Models /
AVSpeechは引き続きローカル翻訳・LLM・TTSの正である。

この選定はベンチ結果を前提とする。provider/modelの変更時はja/en/zhと言語切替を含む同等ベンチを再実施する。

| 役割 | 採用 | 根拠 | 代替 |
|---|---|---|---|
| STT 聞き取り(日英中) | **Apple SpeechAnalyzer**(Boostも対応言語は端末内、導入済みexact locale) / **OpenAI Realtime transcription**(Boostの非対応言語のみ) → whisper.cpp large-v3-turbo(Metal)(端末内縮退) | S32/S62実測。cloud modelはconfigで選択 | `auto`と未qualification localeはWhisper |
| STT 発話側(日英中) | Boostも対応言語はApple優先→Whisper、非対応のみOpenAI/relay | 同上。remote/myは別session | provider/model変更は同等ベンチ必須 |
| EN→JA 翻訳 | **GPT-5.6 Terra** streaming(cloud)/ **Apple Translation.framework**一本(local字幕, S30-3) | 品質/速度バランス。local字幕はApple MT+再試行のみ(LLM縮退はS30で廃止) | Claude Sonnet 5、GPT-5.6 Luna(最速) |
| JA→EN Rewriter | **GPT-5.6 Terra** + few-shotスタイル注入 | 同上 | Claude Sonnet 5 |
| 議事録・プロファイル蒸留 | **GPT-5.6 Sol** | 非同期の品質優先処理 | Claude Opus 5 |
| TTS | **OpenAI `gpt-4o-mini-tts`**(Boost)/ AVSpeech(端末内) | 実装既定=`config.tts.openai`。Cartesiaは`CARTESIA_API_KEY`設定時のみsimul経路の任意選択(S16-6、未検証)。ElevenLabsは未実装 | — |
| 統合S2S | **gpt-realtime-translate** | 音声→音声直訳専用モデル、$0.034/分 | — |

すべて `src/main/pipeline/*/` のインターフェース(`SttProvider` / `Translator` / `TtsProvider` / `Llm`)越しに使い、**プロバイダはconfigで差し替え可能**にする。ベンチ結果や新モデルで入れ替えが効く構造が本体。

### 5a. whisperローカル縮退の実測(2026-08-05、選定は2026-08-14に更新)

開発機: **MacBook Pro / Apple M5 Max(18コア)/ 128GB RAM**。
whisper.cpp を arm64 + Metal でビルド(`vendor/whisper.cpp`。この端末のHomebrewはx86_64/RosettaのためMetal非対応バイナリしか入らず、ソースビルド必須)。

現在のWhisper縮退先は多言語large-v3-turbo。以下は旧設定の短い単発fixture実測で、
会議・画面共有と併用した持続負荷の選定根拠にはしない。2026-09-11の変更・検証は
[実会議負荷の記録](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)を参照。

whisper-server(モデル常駐)+ large-v3-turbo での当時の実測:

| 入力 | 推論時間 |
|---|---|
| EN 7.2秒(language=en) | **156ms**(RTF≈0.02) |
| JA 6秒相当(language=ja) | **197ms** |
| ZH 5秒相当(language=zh) | **158ms** |
| ZH(language=auto 自動判定) | **279ms** |

すべて認識テキストは完全一致。判断:

- 短い既知fixtureではwhisperが高速・完全一致だった。一方、後日の213秒実声ベンチでは反復幻覚が
  観測されたため、**速度測定を正式版の品質選定へ一般化しない**。正式cloudはOpenAI、whisperはlocal/縮退とする
- whisper-serverはファイル推論のみのため、`LocalWhisperStt` が擬似ストリーミングを実装(エネルギーVAD+発話バッファへの定期推論。partial ~400ms間隔、無音700msでfinal)
- ライブ逐次処理では短窓の自動言語判定が不安定なため、新profileの相手言語を`language`へ固定する。legacy `auto`はmigration専用で新sessionに流さない
- **落とし穴**: whisper-serverはlanguage省略時にenへ固定される。'auto'含め必ず明示送信する
- **Localでは翻訳・議事録を端末内で完結**する。BoostはS39-10の言語別必須laneをbundleとして別の会議scopeで開始し、Commercial議事録はmetered relayだけを使う。必須lane不成立時はactiveを名乗らず、議事録だけの稼働中障害はApple Foundation Modelsへ部分縮退する(S39-10)
- 弱点と再選定: provider/model変更は実声・言語切替・長時間入力のベンチを通し、configで切り替える

### 5c. ローカル完結モード(processingMode。S30/S62: Apple処理+Whisper縮退)

利用者向けの設定トグルは置かず、会議はLocalで開始する。HeaderのBoost入場buttonだけが現在または次の1会議へcloud bundleの明示intentを与える。旧`processingMode`は移行互換の内部projectionであり、表示やcloud effectのauthorityにしない。キャプチャ層・音声経路はmode選択と独立である。2026-08-11のS30で翻訳・LLM・TTSを
Apple純正へ統一し、旧スタック(llama.cpp/Qwen・Kokoro/say・モデルDL機構=
DESIGN-LOCAL-STACK.md)は全削除した。STTは2026-09-04のS62でApple streaming優先+
Whisperフォールバックへ改訂した。

| 役割 | local選定(S30) | 備考 |
|---|---|---|
| STT | Apple SpeechAnalyzer(導入済みexact locale) → whisper.cpp large-v3-turbo | S62/R25-5v2。会議Startでassetをdownloadしない |
| 字幕翻訳 | Apple Translation.framework一本(失敗はApple再試行。source不明はNLLanguageRecognizer自動判定) | S30-3 |
| LLM(議事録・逐次整形・simul翻訳) | **Apple Foundation Models(Apple Intelligence)** をOpenAI互換アダプタで`Llm`面へ差し込み | S30-1。上限超過は明示失敗。議事録は意味単位で事前分割 |
| TTS | Apple AVSpeech(導入済み最良声。高品質声はOS設定から手動DL) | S30-4 |
| live通訳 | Localでは提供しない | Boost選択中だけCommercial relay / Personal cloud経路を使う |

Commercial Boostの議事録は、platform usage token(S67-3。発行口は`/api/*`側、user JWTはLLM入口へ送らない)の取得をpreflightとし、そのtoken付きのmetered `/llm/v1/chat/completions`へnon-streaming要求を送る(旧`/llm/v1/capabilities` probeは契約に無く廃止)。completionはaccount/meeting/intent/relay epoch/lane/requestに束縛した決定論的idempotency keyを必須とし、serverのDB台帳がreserveからterminal response replayまでを所有する。preflightの結果は開始時のauthority generation・relay epoch・availability revisionが変わっていない場合だけclientへcommitする。承認modelはconfigとpricing policyで固定し、serverが拒む要求は`managedFailureReason`で縮退理由へ写す。BYOKやメーター外providerへ逃がさない。

- Apple翻訳・LLM・音声のモデル資産はOS管理(mobileassetd)でありアプリへ同梱しない。
  whisperモデルは初回実行時にuserData/modelsへ自動DLする(S32-5。`setup:models`は事前取得の任意手段)
- 選択原理: 端末内STTはApple SpeechAnalyzer優先(exact locale+asset+TCC)、不成立時whisper(S62)。翻訳/LLM/TTS=Appleで固定する。Apple Intelligence不可なら
  LLM=null+理由表示(**勝手にcloudへフォールバックしない**=データ主権を壊さない)。
  字幕翻訳はLLM非依存(Translation.frameworkだけで動く)
- 前提条件: macOS 26+/Apple Silicon/Apple Intelligence有効(議事録系)。
  非対応環境のローカルモードは字幕翻訳+文字起こしのみとなる
- cloudモードのキー無効時もFMへ縮退(旧Ollamaプローブは削除。S30-2)

## 5b. 多言語(日英中)

- UIで「相手の言語」「自分の言語」をCore 12(S11-4)から選択する。同一言語ペアは正当(=議事録モード、S46-1)、`otherLanguage=null`も正常状態(R26-5)。`auto`はlegacy互換のみ
- Listen中も変更可能。受付/UI pendingは即時だが、音声・訳・TTSの実効値はS11-7の発話/phrase境界で切り替える
- 字幕はSTTの原文をそのまま表示、訳は`selfLanguage`へ(同一言語なら訳をスキップ。legacy `myLang/meetingLang`はT126で撤去)
- Translatorはmode: 'subtitle'(逐語・正確)/'speak'(要約・整形可)×targetLangの汎用設計
- 現行STTはOpenAI Realtime transcriptionをcloudの主経路とし、開始不能・継続不能時はwhisper.cppへ縮退する。

### 概算コスト(1時間の会議)

| 項目 | 概算 |
|---|---|
| STT(OpenAI Realtime transcription、cloud時) | ~$0.5–1 |
| 翻訳LLM(GPT-5.6 Terra, 常時streaming) | ~$1–3 |
| 議事録・プロファイル蒸留 | ~$0.1–0.5 |
| TTS(発話 10分相当) | ~$0.5–2 |
| **合計** | **~$2–6/h** — 費用度外視の方針どおり品質側に倒す |

## 6. コンテキスト管理

`ContextStore`(main プロセス、単一の真実源):

- `segments[]`: 確定transcript(話者・原文・訳・タイムスタンプ)
- `rollingSummary`: 古いsegmentの上限付きダイジェスト(S36-1。LLMを呼ばない同期純関数`buildContextDigest`)
- `glossary`: 用語集(事前登録+会話中の固有名詞自動抽出)
- `userProfile`: スタイルプロファイル(JA→EN採用ペアの蓄積、ローカルJSONに永続化)
- `meetingBrief`: 会議前に貼る議題・参加者・自分の立場

Translator / Rewriter / LiveMinutesGenerator / MinutesGenerator は確定`segments[]`を共用する。
議事録生成器は翻訳用`rollingSummary`を事実入力に使わず、S49の根拠付き台帳を別に所有する。

## 7. UI(コクピット)

- 通常ウィンドウ(常時最前面は字幕レールS60-2だけ)。サブディスプレイや画面端に置く想定
- 3カラム(左=履歴サイドバーが上下貫通 / 中央=発言ログ / 右=リアルタイム議事録)。
  発話ドックは発言ログ列下端に固定し、ヘッダーはサイドバー右側の領域のみに配置する
- 履歴サイドバー、ライブ表示と保存済み会議の閲覧切替、カラムリサイズの詳細は
  [DESIGN-UI-COCKPIT-V2.md](DESIGN-UI-COCKPIT-V2.md) §2を正とする
- **Live Minutes**: 開始5分後、以後は最短5分間隔+直近確定から4秒のquiet後に、新着segmentから
  根拠候補だけを抽出する。mainがID、完全一致quote、分類条件、重複を検査して台帳へcommitし、
  「今の論点、話者ごとの主張、決定事項、アクション、未解決論点」を有界投影する(`LiveMinutesGenerator`)
- partial はグレー→確定で黒、訳の差し替えはフェードで置換
- グローバルホットキー: Fnダブルタップ=逐次通訳(S4-1)。Enter/Escの確認操作は持たない

## 8. リスクと対策

| リスク | 対策 |
|---|---|
| 仮想マイクの設定が煩雑 | READMEに手順明記。起動時にデバイス検出して設定ガイドを表示 |
| STTのend-of-turn誤検出 | OpenAIはserver VAD、whisper.cppは`config.localWhisper.vad` / `config.listen.stt.stabilization`の閾値を使う |
| LLM訳のhallucination | 原文(EN)を常に併記し、訳は補助という位置づけをUIで明示 |
| APIダウン | プロバイダ差し替え可能な構造+フォールバック順序をconfig化 |
| 機密会議の音声を外部APIへ送る | 起動時に明示し送信先を表示。localモードはwhisper+Apple処理で外部providerへ送らない |

## 9. Speak操作(登録キー)

登録キーは⚙設定でGUI選択(`UserSettings.pttKey`): **Fn / 右⌘ / 右⌥ / 右⌃ / 無効**。
scripts/fn-listener.swift に引数でキー名を渡し、flagsChangedのkeyCodeで左右を判別する。

- **長押し**(350ms〜): 押している間通訳モード、離すと終了
- **ダブルタップ**: 逐次通訳開始 → もう一度**ワンタップ**で確定(AI音声はタップ後に送出=S8-9)。同時通訳(live)中はPTT操作を無視する
- 翻訳中/発話中のタップ = barge-in(即中断)
- 通訳モード中もスピーカーはミュートしない(S4-4。相手の声は常に聞こえる)
- 登録キー+他キーのコンボ(fn+矢印、⌘+C等)は無視する(KEY_COMBO通知)
- 検出はCGEventTap(要 入力監視権限)。権限なしでも **⌥Space トグル**が常に使える
- Rewriter失敗時・キー未設定時は原文をそのまま読み上げ。TTSはOpenAI(キー設定時)/ Apple AVSpeech(キー不要)

## 10. 設定のGUI化

すべての設定は⚙設定モーダルで完結する。節構成の正は[コクピットUI v2設計](DESIGN-UI-COCKPIT-V2.md)。
保存先: `userData/settings.json`(APIキーは含めず`safeStorage`暗号化blob=S42-2)。保存時はenvへ書き戻さず、`credentials.ts`の単一getterでプロバイダを再初期化(S39-8)。`.env` は開発時のフォールバックで、GUI設定が優先。

## 11. 会議データ保存と議事録エクスポート

Listen開始時に`meeting-YYYYMMDD-HHmmss`を1つ採番し、会議単位の
`userData/sessions/<stamp>/`へ自動保存する:

1. `audio/*.wav` — remote / mic / aiの会議音声
2. `segments.jsonl` — 確定セグメントと更新イベントの正本
3. `transcript.md` / `minutes.md` — 文字起こしと議事録の派生描画

旧`transcripts/*.md`は閲覧互換のため併存する。文字起こしと議事録は確定セグメントが1件以上ある場合だけ作成し、
LLM生成は停止処理を待たせない。

議事録パネルの「詳細議事録」、ヘッダー「…」メニュー、ペインメニューの手動エクスポートは、
文字起こし全文+LLM議事録のMarkdownを登録フォルダへ保存する。

- **既定: 登録フォルダへ保存**(`UserSettings.minutesFolder`)。未登録なら初回エクスポート時に
  フォルダ選択ダイアログを出し、選択を記憶する。⚙設定からも変更可。保存後はFinderで表示
- frontmatter(`title` / `created` / `updated` / `tags: [議事録]`)はObsidian互換の汎用形式で常に付与
- 端末内モードではApple Intelligence(FM)で議事録を生成(S30-1/S12-2)。FM不可時のみ「生成失敗」注記で文字起こしを保存

§11 アプリ連携(Inkdown)はS5-1(v2)で廃止。保存先は登録フォルダ一本。

**カレンダー連携と議事録スタジオ(S73 v3 / S74、2026-09-21)**: 設定でONにした場合だけ、停止のたびに議事録を確定し、
macOS カレンダー(EventKit)の書き込み先へ「📝 <履歴の表示名> (未確定)」の予定 1 件を upsert する(時間帯=ノートの実区間、メモ=議事録本文、
URL=`jido://note/<meetingId>`。メモ先頭に loopback と file のリンク)。履歴の「確定」で同じ予定を確定版へ更新し、既存予定への紐付けは参照として保存する。
既存の予定は読むだけで書かない。書き込み先は設定で選び、既定はアプリ専用カレンダーを作成して ID を保存する(題名一致で既存を採用しない)。
保存する事実は `history-meta.json` の `calendarEvent {eventId, calendarId}` / `candidateEventId` / `linkedEvent` / `confirmedAt` の 4 つで、状態は導出する。
実体は短命 helper `scripts/calendar-apple.swift`(prompt は `request-access` のみ)、方針は `src/shared/calendarEntry.ts`、直列化は `src/main/noteQueue.ts`、
設計は [design/MINUTES-STUDIO-2026-09-21.md](design/MINUTES-STUDIO-2026-09-21.md)(最小形の記録は [design/CALENDAR-SYNC-2026-09-21.md](design/CALENDAR-SYNC-2026-09-21.md))。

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

| 旧§12aの原則 | 現在の所在 |
|---|---|
| 1. 単一チョークポイント(`gateSttEvent`) | [CORE-2](PRINCIPLES.md#core-2) |
| 2. 設定は使用時参照+無効化フック | [CORE-5](PRINCIPLES.md#core-5) / S11-1〜3 |
| 3. 音声を遮断し得る部品はフェイルオープン | [CORE-2](PRINCIPLES.md#core-2) / [AP-05](ANTIPATTERNS.md#ap-05) |
| 4. 流量保存の自己監視 | [CORE-2](PRINCIPLES.md#core-2) / S14 |
| 5. キャプチャ層は神聖 | [CORE-2](PRINCIPLES.md#core-2) |
| (新設)レーンは互いをブロックしない | [CORE-1](PRINCIPLES.md#core-1) |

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
- **再生位置が第一級**(S15): `audio-play --stream`(main所有、S33-4b)がplayed/activityを報告し、文ハイライト(R22-3)を実再生ベースで駆動(ダッキングR22-2はv8で撤廃)
- **liveエンジンは2系**(S16): gpt-realtime-translate(既定。`RealtimeTranslateSession`を
  live.tsが直接生成=rtスロット共有+24kHz直送)と自前SimulEngine(逐語コミット型:
  commitPolicy+guardAppendでINV-1/2を機械保証、用語集・文脈注入可。`LiveInterpreterSession`
  境界越し)。既定はベンチ計測で決定・縮退は片道realtime(未配線だった境界アダプタは
  2026-08-18撤去=AP-24)

## 12c. 仮想マイクドライバ戦略(2026-08-10 決定)

**決定: 自前ドライバ NinjaMic(`../drivers/`, Rust製HAL AudioServerPlugIn)を製品の**主**経路とし、
**同梱・自動導入するのは NinjaMic だけ**とする。BlackHole は「ユーザー自身がインストールする非常口」
(2026-08-10 決定)であり、**候補リストには残す**(2026-08-12 ユーザー再確認。S30-14改)。**

> **決定の前提**(CORE-0b): 同梱しないのは**GPL-3.0の頒布リスク**が理由であって、
> 「BlackHoleを使わせない」ためではない。**前提が変わる**(上流が許諾を出す/NinjaMicの
> 配布が完全に安定する)なら、それぞれ「同梱の再検討」「非常口の廃止」を再検討する。
> 一時期(2026-08-11)候補からも外していたが、これは**非常口ごと塞ぐ行き過ぎ**だった
> ([AP-13](ANTIPATTERNS.md#ap-13))。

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
- **有事のヘッジは候補の順序で担保する(S30-14改)**: 候補リストは
  `VIRTUAL_MIC_CANDIDATES = ['NinjaMic 16ch', 'BlackHole 16ch']`(src/shared/virtualMic.ts)。
  OSアップデート等で NinjaMic が壊れた場合、**ユーザーが本家から BlackHole を自分で入れれば
  アプリ無修正のまま稼働する**(ユーザー自身のインストールなので当方の頒布に当たらない)。
  さらに別のドライバを使うなら `JIDO_VIRTUAL_MIC` で名前を明示指定する。
  この避難経路はサポート文書に明記しておく。
  なお2つ入っている端末での食い違い事故([AP-13](ANTIPATTERNS.md#ap-13))は、
  **候補を減らすことではなく全消費者が同じ順序の `resolveVirtualMicName` を通ること**で防ぐ
  (NinjaMic が必ず勝つ。`virtualMic.test.ts` が列挙順に依存しないことを固定)
- **残存リスク**: Apple が HAL plugin 方式自体を廃止する可能性(AudioDriverKit への移行強制)。
  現時点で兆候なし・業界全体が同方式のため、発生時も相対的不利にはならないと判断

運用ルール:

1. **同梱するpkgは `vendor/drivers/NinjaMic.pkg` のみ**(自動セットアップ導線= `audioSetup.ts`
   の `DRIVER_PKG`)。NinjaMicのbundle/package IDは`com.takutsuzuki.ninjamic`に固定し、
   旧IDはcleanup aliasに限定する。GPLドライバのpkgはリポジトリにも配布物にも置かない
2. BlackHole 等のGPLドライバを主経路へ戻す変更・pkg を同梱する変更は、本節の再決定
   (ライセンス再評価)を伴わない限り禁止
3. NinjaMic の外部仕様変更は `../drivers/docs/` の仕様書・検証手順の更新を伴うこと

## 13. マイルストーン

1. **M0 環境構築** ✅: docs、Electronスケルトン、provider interface、UI枠
2. **M1 Listen MVP** ✅: 音声キャプチャ → ローカルwhisper字幕(日英中)→ GPT-5.6訳
3. **M2 Speak MVP** ✅: Fn/⌥Space録音 → ローカルwhisper STT → Rewriter → TTS → 仮想マイク
4. **M3 議事録** ✅(基本): Live Minutes、議事録md+Inkdown連携、設定GUI
5. **M4 磨き込み**: 用語集自動抽出、スタイル学習の永続化(未着手)。gpt-realtime-translateモード・会議ブリーフ入力UI(S2-9/S2-10)・ローリング要約(S36-1)は実装済み、Cartesiaは任意経路のみ(未検証)、ElevenLabsは未実装
