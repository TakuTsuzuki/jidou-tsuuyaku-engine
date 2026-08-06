# 自動通訳くん — 会議通訳コクピット

Zoom / Google Meet / Teams など**プラットフォームを問わず**使える、リアルタイム同時通訳デスクトップアプリ(macOS)。
会議アプリと連携するのではなく、**OSレベルの音声ルーティング**で割り込むため、どの会議ツールでもそのまま動く。
**日本語・英語・中国語**に対応(会議言語と自分の言語をUIで選択。自動判定も可)。

> コンセプト:費用度外視・レイテンシと翻訳品質に全振り。
> 「見ていればリスニングは完璧、話すのも補助付きでできる」コクピットUI。

## 3つの機能

| ペイン | 機能 | 仕組み |
|---|---|---|
| **Listen** | 相手の発話をそのまま字幕表示+文脈を加味した訳を並記 | システム出力をタップ(既定デバイス無変更)→ ローカルwhisper字幕(~200ms)→ 会話コンテキスト付きLLM翻訳(逐次表示・発話単位に集約) |
| **Speak** | 普段の発言は**生声がそのまま相手に届く**(実マイク直結・アプリ非経由)。**登録キー(既定Fn、⚙で変更可)2回タップで通訳モード**: 生声は相手に届かなくなり、話した内容がフレーズごとに翻訳AI音声として相手へ届く(逐次通訳)。**もう1タップで終了**→生声に復帰 | 通訳モード区間のみ既定マイク→仮想マイクへ一時切替。OpenAIキーあり=gpt-realtime-translate直結 / なし=ローカルwhisper→LLM→TTS。⌥Spaceでも操作可 |
| **Copilot** | 会話の流れから「次の一手」を提案 | ローリング文脈から状況サマリ+想定応答例(会議言語+対訳)を常時生成。クリック→Enterで代理発話 |
| **議事録** | 📝ボタンで文字起こし全文+議事録mdを生成 | LLMが概要/決定事項/アクションアイテムを整理し、**登録フォルダへ保存**(初回に選択→記憶)。⚙で**Inkdown連携**をONにするとVaultへ`tags: [議事録]`付きで保存されInkdownで開く |

APIキー等の設定はすべてアプリ内の **⚙設定** で完結する(`.env`は開発用フォールバック)。

## アーキテクチャ(概要)

```
┌─ Zoom / Meet / Teams ──────────────────────────────┐
│  スピーカー出力 ──→ 実スピーカー(いつも通り)     │
│  マイク入力 ←────── 実マイク(通常時=生声)       │
│              ←───── BlackHole 16ch(通訳モード時のみAI音声)│
└────────────────────────────────────────────────────┘
        │ システム出力タップ(既定デバイス無変更)  ↑ 通訳AI音声
        ▼                                          │
┌─ 自動通訳くん(Electron)─────────────────────────┐
│ Listen:  PCM → STT(Deepgram/AssemblyAI)→ EN字幕  │
│              └→ LLM翻訳(文脈+用語集)→ JA字幕     │
│ Speak:   実マイク(PTT)→ STT(ja)→ LLM英語化       │
│              → TTS(Cartesia/ElevenLabs)→ 仮想マイク│
│ Copilot: ローリング文脈 → LLM → 想定応答・次の一手 │
└────────────────────────────────────────────────────┘
```

詳細設計・レイテンシ予算・モデル選定は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) を参照。

## モデル構成(2026-08時点の最高性能構成)

| 役割 | 第一候補 | 代替 |
|---|---|---|
| STT 聞き取り(日英中+auto) | **ローカル whisper.cpp large-v3-turbo(Metal)** | Deepgram Flux(EN専用)/ AssemblyAI Universal-3 Pro / ElevenLabs Scribe v2 RT |
| STT 発話側(日英中) | **ローカル whisper.cpp large-v3-turbo(Metal)** | OpenAI gpt-realtime-whisper / Deepgram Nova-3 |
| 文脈翻訳 EN→JA | GPT-5.6 Terra(streaming) | Claude Sonnet 5 / GPT-5.6 Luna(最速) |
| 発話英語化 JA→EN | GPT-5.6 Terra + ユーザースタイルプロファイル | Claude Sonnet 5 |
| Copilot(提案) | GPT-5.6 Sol(品質優先・非同期でよい) | Claude Opus 5 |
| TTS(代理発話) | Cartesia Sonic(TTFA ~40–90ms) | ElevenLabs Flash v2.5 |
| 通訳モード(既定・要OpenAIキー) | **OpenAI gpt-realtime-translate**(音声→音声直訳ストリーミング)| ローカル whisper→LLM→TTS(キー不要) |

すべてプロバイダ差し替え可能なインターフェース(`src/main/pipeline/`)で実装する。
`gpt-realtime-translate` は「シンプルモード」として最小遅延の直訳ラインを担い、既定の「コクピットモード」は STT+LLM の2段構成で文脈品質を取る。

### なぜSTTはローカルか(この端末での実測)

この開発機(**Apple M5 Max / 128GB RAM**)では whisper.cpp(arm64 + Metal ビルド)の large-v3-turbo が
**7.2秒の音声を約156msで文字起こし**(RTF≈0.02)できる。日本語・中国語も言語指定で~160-200ms、
自動判定(language=auto)でも~280msで完璧に認識(実測)。ネットワーク往復(100〜300ms)が消えるため
クラウドSTTより速く、精度はlarge-v3-turboでクラウド同等、APIキー不要・費用ゼロ・会議音声が外部に出ない。
翻訳・Copilot はGPT-5.6級の品質がローカルLLMでは出ないためクラウドを維持(詳細: docs/ARCHITECTURE.md §5a)。

> 注意: この端末のHomebrewは x86_64(Rosetta)のため `brew install whisper-cpp` はMetal非対応。
> `vendor/whisper.cpp` にネイティブビルドを置いている(手順は下記)。

## セットアップ

### エンドユーザー体験(S6: 全自動)

1. アプリを起動 → 初回のみ「仮想マイクドライバをインストールします」ダイアログ →
   **macOSの管理者パスワードを1回入力**(通訳AI音声の注入口=BlackHole 16chのみ同梱)
2. **既定のスピーカー・マイク・音量は一切変更しない**。「● 開始」でシステム出力をタップして
   字幕化する(初回のみmacOSの「システムオーディオ録音」許可)。生声は実マイクからそのまま相手へ。
   通訳モード(録音キー2回タップ)の間だけ既定マイクがBH16へ切替わり、AI音声が相手に届く。
   会議アプリのマイクは「システムと同一(Same as System)」を推奨(1回だけ)
4. LLMはOpenAIキー(⚙設定)があればOpenAI、なければ**ローカルOllamaへ自動フォールバック**。
   STT/ローカルTTSは常にローカルでキー不要

聞こえ方: 相手の声は自分のスピーカーから通常どおり聞こえ、同時にアプリにも入る(書き起こし+翻訳)。
自分の生声はデフォルトでそのまま相手に届き、同時に「me」として発言ログ・議事録にも記録される。
通訳モード(録音キー2回タップ〜ワンタップ)の間だけ生声は相手に届かず、確定後にAI音声が代わりに届く
(AI音声は自分にも小さくモニタ再生される)。

### 開発環境の準備(ローカルSTT: whisper.cpp)

```bash
cd vendor && git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git && cd whisper.cpp && \
  cmake -B build -DGGML_METAL=ON -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_BUILD_TYPE=Release && \
  cmake --build build -j 12 --target whisper-server whisper-cli
```

```bash
npm run setup:models   # ggml-large-v3-turbo(~1.5GB)をdata/models/へ取得
npm run test:listen    # Electronなしでローカル字幕パイプラインの結合テスト
```

### LLM(任意)

アプリ起動後、ヘッダーの **⚙設定** から OpenAI APIキーを登録すると品質最優先構成になる
(GUIで完結、即時反映)。未設定でも Ollama が動いていればローカルLLMで全機能が動く。

### 録音キー(任意)

録音操作(長押し/2回タップ)の登録キーは **⚙設定で変更可能**(Fn / 右⌘ / 右⌥ / 右⌃)。
グローバルキー検出には macOS の**入力監視**権限が必要で、⚙設定の「権限設定を開く」から許可する。
権限なしでも **⌥Space** で同じ操作ができる。

### 起動(開発)

```bash
npm install
npm run dev
```

BlackHole(16ch)未導入でも起動・字幕化でき、その場合は通訳AI音声の送出のみ無効になる。

## 使い方(想定フロー)

1. 会議前にコクピットを起動し、会議の議題・参加者・用語をコンテキスト欄に貼る(任意)
2. 会議中は Listen ペインを目で追う(英語字幕+日本語訳)
3. 話したいときはホットキー(既定: `⌥Space` 長押し)で日本語を話す → 英語ドラフトが出る → そのまま送出 or ワンタップ編集
4. 迷ったら Copilot ペインの想定応答をそのまま読む/送出する

## 開発

```bash
npm run dev        # 開発起動(HMR付き)
npm run typecheck  # 型チェック
npm run build      # プロダクションビルド
```

コード規約・構成は [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) を参照。
