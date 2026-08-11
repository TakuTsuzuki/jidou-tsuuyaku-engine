# ローカル完結モード設計書(処理モードトグル: クラウド/ローカル)

2026-08-10 作成。ステータス: **承認済み(2026-08-10 ユーザーレビュー完了)**。実装スレッドで実装中。
入力: ユーザー提供の設計書「ローカル同時通訳システム 設計書」(~/Downloads/local-interpreter-design.md、
以下「原案」)への批判的レビュー+本リポジトリの実地知見。

## 0. 要求(ユーザー指示 2026-08-10)

- 設定に**トグル**を設け、LLM処理を「OpenAI(クラウド)/ローカル完結」で切り替えられる
- ローカル側は小メモリのMacで完結して動く(オフライン動作)
- 原案を批判的にレビューした上で、採用すべき部分を採用する

## 1. 原案の批判的レビュー(実地知見との突き合わせ)

### 採用(原案が正しく、我々の実地決定とも一致)

| 原案 | 評価 |
|---|---|
| 物理ストリーム分離で話者分離不要 | ◎ 現行アーキそのもの(相手ch=タップ/自分ch=マイク) |
| AEC(Voice Processing)必須 | ◎ S7-10v2で実地確認済み(VPIO常時有効)。無効化で書き起こし全滅の傷あり |
| 原音声ミュート・TTSのみ送出 | ◎ R19 v4(原声ミックス廃止)と同一結論 |
| 表示と送出のfan-out統合 | ◎ v9三エージェント構成で同等のものを実装済み |
| 逐次通訳の構造遅延1.5〜3s | ◎ ため時間1〜2秒帯の実測と整合 |
| TTS層の抽象化・差し替え可能 | ◎ TtsProvider/StreamingTtsProviderとして実装済み |

### 不採用・修正(実地で反証済み、または不変条件と衝突)

| 原案 | 問題 | 本設計での扱い |
|---|---|---|
| 「プロセスは分離、**モデルは共有**。ストリームごとに持たない」 | **実地で反証済み(S1-9)**。whisper単一プロセス共有は推論が直列化し、自分の発話が相手chの書き起こしをブロックする事故を起こした。原案§5「キュー待ち+1秒弱で破綻しない」は楽観的すぎる | 現行どおり**ch別whisperプロセス**(:8178/:8179)を維持。原案の「増設オプション」は最初から必須 |
| 受信=BlackHole 2chルーティング | 既定出力の変更を伴う旧方式。我々はZoom実地テストの知見からR15(既定デバイス無変更・システム出力タップ)へ移行済み | 不採用。受信は現行タップ(audio-tap)のまま |
| Silero VADで発話区間を切り出してSTTへ | **キャプチャ層神聖(Audio Engine v4)に違反**。キャプチャ〜STT間の音声破棄は全面禁止(VAD誤判定で頭欠けの実害を経験済み)。出す/出さないはテキスト意味層で判定する | 不採用。現行のストリーミング投入+gateSttEvent系を維持。VADは使わない |
| 8言語固定・言語自動判定を使わない | R23(言語ペアハードコード禁止)・S11(ライブ切替)・相手言語autoの要求と衝突。ただし原案の動機(誤判定によるパイプライン汚染)は実在する(zh混入S2-11・en幻覚を経験) | 修正採用: 言語はパラメータのまま、whisperへのlanguage明示(既存規約)と自言語の明示指定で汚染を抑止。**Kokoroの対応言語制約はTTS層のみの制約**として扱い、システム全体を8言語に固定しない |
| Python常駐サーバ群(MLX-Whisper / mlx_lm.server / mlx-audio / sounddevice) | 商用配布でPythonランタイム同梱は重く、署名・公証・自動更新も複雑化。音声I/OのsounddeviceはElectron側と二重になる | 不採用。**Pythonレス構成**(下記§2)。STTは既存のwhisper.cpp(arm64+Metal自前ビルド)をそのまま使う — 原案のSTT層は実質「既にある」 |
| チャンク結合・文末記号ルール(§4) | 同等機構を実装・改良済み(streamingSession/scheduler/S17系)。新規実装は不要で、後退リスクのみ | 不採用(既存を維持) |

## 2. 確定設計

### 2.1 トグル

- `config.processingMode: 'cloud' | 'local'`(既定 'cloud')。設定UIに「処理モード」トグルを新設
- APIキーの有無とは独立(キーがあってもlocalを選べる。キーが無い場合はlocalへ誘導)
- 切替はセッション外(idle時)のみ有効。ライブ中の切替は次セッションから反映

### 2.2 コンポーネント(ローカル側)

| 層 | 選定 | 根拠 |
|---|---|---|
| STT | **変更なし**(whisper.cpp large-v3-turbo Metal、ch別2プロセス) | 既にローカル。原案のMLX-Whisperより配布実績・E2E資産がある |
| MT+議事録LLM | **llama.cpp `llama-server`**+Qwen3-4B-Instruct GGUF q4(Metal) | llama-serverは**OpenAI互換API**を持つ。既存のTranslator(openai.ts)・MinutesGenerator(`llm.client.chat.completions`)は**baseURL/model差し替えだけで再利用**でき、コード変更が最小。whisper.cppと同じ自前ビルド同梱ノウハウ(vendor/)を再利用。Qwen3はApache-2.0で商用可 |
| TTS | **kokoro-onnx**(ONNX Runtime、Pythonレス)によるKokoroLocalTts | TtsProvider/StreamingTtsProvider実装を1つ追加するだけ。Kokoro-82MはApache-2.0。ja/zh音声の品質は要ベンチ(§5)。不合格なら`say`フォールバック(現行実装済み) |
| 同時通訳(live) | localモードでは**SimulEngine経路へ自動切替**(既存の自前逐語コミット型通訳) | OpenAI Realtimeはクラウド専用。SimulSessionは translate fn+StreamingTtsProvider 注入式なので、ローカルMT/TTSを差すだけで成立する |
| 逐次通訳(Fn) | 同上(translate+ttsの注入差し替え) | 既存構造のまま |

原案との差分の本質: **原案は「新規システムの設計」だが、本リポジトリでは必要な抽象
(Translator/TtsProvider/SimulEngine/ローカルwhisper)がすべて存在する**。よって本件は
「ローカルプロバイダ2つの追加+常駐サーバ1本の同梱+トグル配線」に縮退する。

### 2.3 プロセス構成(localモード時)

```
whisper-server ×2(:8178/:8179)   … 既存(常駐)
llama-server   ×1(:8180想定)     … 新規(MT+議事録。OpenAI互換、Metal)
kokoro-onnx                        … 新規(mainプロセス内 or ワーカー。逐次合成)
```

- llama-serverはlocalモード選択時のみ起動(cloudモードではメモリを食わない)
- ポートはconfig.ts集約。8299(E2E)との衝突禁止

### 2.4 メモリ予算(実測ベースで更新予定)

| 構成 | 消費 |
|---|---|
| whisper ×2(現行実測) | ~3GB |
| Qwen3-4B q4(llama-server) | ~3GB |
| Kokoro(onnx) | <0.5GB |
| 合計(localモード) | **~6.5GB** |

原案の12GB予算内。16GB機で会議アプリと同居可能な水準。

### 2.5 レイテンシ

逐次: 現行のため時間1〜2秒帯+MT数百ms(ローカル4Bの短文翻訳)で原案の1.5〜3sと同等見込み。
live(SimulEngine): クラウドRealtime比で訳出開始が遅くなる想定 → §5のベンチで定量化し、
設定UIに「ローカルは品質・速度が一段落ちる」旨を明示する。

### 2.6 UI/UX

- 設定「処理モード」: クラウド(高品質・要APIキー)/ローカル(オフライン・無料・端末内完結)。
  切替時にlocalモデル未取得なら取得フロー(§2.7)へ誘導
- 診断画面にllama-server/kokoroの状態を追加(whisper診断と同型)
- オフライン完結はUI刷新設計(DESIGN-UI-COCKPIT-V2、別スレッド)のオフライン劣化
  マトリクスと整合させる: localモードなら翻訳・議事録・通訳が**オフラインでも動く**が唯一の差分

### 2.7 モデル配布

- アプリ本体には同梱しない(配布サイズ+3GB超を回避)。`setup:models`方式を拡張し、
  初回にGGUF/onnx/voicesをダウンロード(進捗UI付き)。要ユーザー判断(§6)

## 3. 不変条件との整合

- キャプチャ層神聖: ローカル化で音声経路は**一切変更しない**(変わるのはテキスト処理層とTTSのみ)
- R23: 言語はパラメータ維持。ローカルMTプロンプトも「自分の言語/相手の言語」パラメータで書く
- S1-9: whisper ch別プロセス維持。llama-serverも翻訳(latency敏感)と議事録(バッチ)で
  キュー優先度を分ける(同一プロセス・スロット制御で開始し、実測で問題があれば分離)
- プロバイダはinterface越し: LocalTranslator/KokoroLocalTtsはpipeline/配下、SDK型を外に漏らさない
- モデルID・ポート・パスはconfig.ts集約

## 4. テスト計画

- ユニット: プロバイダ選択ロジック(processingMode×APIキー有無のマトリクス)、
  LocalTranslator/KokoroTtsのモック境界
- 結合: `npm run test:listen` のlocalモード版(llama-server実プロセスでMT)
- E2E: V1/V2/V5/V8/V11をlocalモードで回す新プロファイル(ネットワーク遮断状態での完走を含む)
- R23準拠: 非既定ペア(zh含む)を最低1ケース
- ベンチ: simul-benchでクラウド/ローカルのA/B(訳質・レイテンシ・メモリ実測)

## 5. 段階計画(実装スレッドのマイルストーン案)

- P1: config/トグルUI+llama-server同梱(vendor/ビルド)+MT・議事録のローカル切替
  (TTSは暫定say)→ test:listen localモード緑
- P2: kokoro-onnx TTS(TtsProvider+StreamingTtsProvider)→ 逐次・liveの音声完結
- P3: E2E localプロファイル+オフライン完走証明+simul-bench A/B
- P4: モデル取得フロー(進捗UI)+診断表示

## 6. ユーザー判断(2026-08-10 確定)

1. ローカルMTモデル初期値: **Qwen3-4B-Instruct q4** で確定(ベンチ後に変更可能な設計は維持)
2. モデル配布: **初回ダウンロード方式**で確定(DL元のCDN自社化は商用リリース時に再検討)
3. localモードの議事録: **ローカルQwenで生成**で確定
4. Kokoro品質: **まず作って実機テストで判断**(不合格時の退避はテスト後に決める。
   `say`フォールバック実装は維持)

## 7. 依存ライセンス

ローカル完結スタックで追加・同梱する主要依存は次のとおり。商用配布前には、固定した配布物の
バージョン・同梱内容を基準にNOTICE、ライセンス本文、モデルカードを改めて確認する。

| 依存 | ライセンス | 用途・配布上の注意 |
|---|---|---|
| `onnxruntime-node` | MIT | Kokoro-82MのONNX推論 |
| `kuromoji` | Apache-2.0 | 日本語TTSの形態素解析・読み取得 |
| `pinyin-pro` | MIT | 中国語TTSの拼音・声調取得 |
| `phonemizer` | Apache-2.0 | 英語TTSからespeak-ng WASMを呼ぶラッパー |
| espeak-ng | **GPLv3** | `phonemizer`に含まれる英語G2P実装。**商用配布時にライセンス適合性を要再判断**。en TTSだけの依存であり、これを外してもja/zh TTSには影響しない |
| Kokoro-82M | Apache-2.0 | ONNXモデル・voice資産。配布時はモデルカードと帰属表示も確認する |
| Qwen3 | Apache-2.0 | ローカル翻訳・議事録用GGUFの基礎モデル。配布時はモデルカードと帰属表示も確認する |

## 8. 実測(P3受け入れ 2026-08-10、Apple M5 Max / 128GB)

### 8.1 cloud/local A/B(simul-bench、各3回の中央値傾向)

| 段 | cloud | local | 備考 |
|---|---|---|---|
| whisper partial(3.5s音声) | 342ms | 同一(共通) | STTは元々ローカル |
| MT first-token | 1894ms(gpt-5.6-terra) | **22〜29ms**(Qwen3-4B) | localはfull訳文でも75〜104ms |
| TTS 1文合成 | TTFA 1891ms(gpt-4o-mini-tts) | **383〜602ms**(Kokoro、RTF≈0.15) | ja/en/zh。訳質・声質はユーザー実機判断(§6-4) |

レイテンシはローカルが1桁以上速い(ネットワーク往復ゼロ+短文特化の4B)。品質差は
実機試聴・実会議で判断する(§6-4)。llama訳はやや直訳寄りの傾向(例: 「レビュー」→「確認」)。

### 8.2 メモリ実測(RSS)

| プロセス | 実測 | 設計見積(§2.4) |
|---|---|---|
| whisper-server ×2 | 1.84+1.88 = 3.7GB | ~3GB |
| llama-server(Qwen3-4B q4, ctx8192×parallel4) | **4.9GB** | ~3GB |
| Kokoro(onnx, プロセス内) | ~1GB込みで計測プロセス1.1GB | <0.5GB |
| 合計(localスタック) | **~9.7GB** | ~6.5GB |

見積超過の主因はllamaのKVキャッシュ(ctxSize×parallel)。16GB機に載せる場合は
`config.localLlm.ctxSize/parallel` の縮小(例: 4096×2)が第一のチューニングレバー。
この開発機(128GB)では問題なし。

### 8.3 オフライン完走証明(S20-10)

`npm run test:e2e:local:offline`(seatbeltで外部エグレス遮断・ループバックのみ許可)にて
全14チェック✅(exit 0)。証跡: docs/reviews/offline-e2e-local-2026-08-10.md
(`[offline] external egress blocked ✅` を含む。api.openai.com到達不能を自己証明した上で
V1/V2翻訳・V8 live simul音声出力513KB・V11 zh(R23)まで完走)。

既知の運用ノート: 初回コールドスタート(ONNX・辞書・llamaモデルロード)直後のliveは
最初の数秒の訳出が遅れることがある(E2E初回実行で観測)。S20-6のwarmUpKokoro+
llama warmUpで緩和済み。E2E localプロファイルは2回目以降安定して全緑。
