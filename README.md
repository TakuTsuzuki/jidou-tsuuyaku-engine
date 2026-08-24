# 自動通訳くん — 会議通訳コクピット

Zoom / Google Meet / Teams など**プラットフォームを問わず**使える、リアルタイム同時通訳デスクトップアプリ(macOS)。
会議アプリと連携するのではなく、**OSレベルの音声ルーティング**で割り込むため、どの会議ツールでもそのまま動く。
**現検証buildは英・日・簡体中・韓**を選択可能(Core上限12言語)。相手`auto`は移行互換のみで、新規選択には出さない。

> コンセプト:費用度外視・レイテンシと翻訳品質に全振り。
> 「見ていればリスニングは完璧、話すのも補助付きでできる」コクピットUI。

## 3つの機能

| ペイン | 機能 | 仕組み |
|---|---|---|
| **Listen** | 相手の発話をそのまま字幕表示+文脈を加味した訳を並記(話者S1/S2分離・言語はLive切替可) | システム出力をタップ(既定デバイス無変更)→ ローカルwhisper字幕(~200ms)→ 会話コンテキスト付きLLM翻訳(発話単位に集約。言語を切り替えると既存ログへ訳をバックフィル) |
| **逐次通訳** | **登録キー(既定Fn、⚙で変更可)2回タップ**: 生声は相手に届かなくなり、話し終えて**もう1タップすると**翻訳AI音声だけが相手へ届く(交互に話す方式。生声とAI音声は重ならない)。送出完了で生声に復帰 | 通訳区間のみ既定マイク→仮想マイク(NinjaMic 16ch)へ一時切替。話している間に裏で翻訳を先行生成し、確定タップ後に一気に送出。OpenAIキーあり=gpt-realtime-translate直結 / なし=ローカルwhisper→LLM→TTS |
| **同時通訳** | **ヘッダーの「同時通訳」トグルスイッチ**(Listen中のみ): ONの間は普通に話すだけで、少し遅れた**翻訳AI音声だけ**が相手へ届き続ける(生声は届かない)。生声を届けたいときはOFFに戻す | 実マイクを`gpt-realtime-translate`へ直接取り込み、返ってきた翻訳音声のみを仮想マイクへ送出(R19 v4。生声とのミックスはクリップ・混濁の原因として全廃)。相手声の回り込みはテキスト意味層で除外 |
| **議事録** | 停止時に会議フォルダへ録音・文字起こし・LLM議事録を自動保存。議事録パネルの「書き出す」/ヘッダー「…」メニュー/ペインメニューから手動エクスポート | 自動保存は`userData/sessions/<stamp>/`の単一フォルダ。手動エクスポートは登録フォルダ保存のみで、自動保存と`renderTranscriptMarkdown`を共用 |

サイドバー左上の「新しい会議」ボタン、またはヘッダー「…」メニューの「スレッド更新」で、発言ログ・議事録・文脈を初期化して新しい会議へ切り替える。

APIキー等の設定はすべてアプリ内の **⚙設定** で完結する(`.env`は開発用フォールバック)。

## Quickstart(開発者)

前提は **macOS 14.2以上**、Node.js **20.19.3**(現行検証版)、CMake、Xcode Command Line Tools。
Swiftヘルパーの自動ビルドに`swiftc`、ローカルSTTのarm64+MetalビルドにCMake/Clangを使う。
cloneしたリポジトリのルートから、次の順で実行する。

```bash
cd vendor
git clone --depth 1 https://github.com/ggml-org/whisper.cpp.git
cd whisper.cpp
cmake -B build -DGGML_METAL=ON -DCMAKE_OSX_ARCHITECTURES=arm64 -DCMAKE_BUILD_TYPE=Release
cmake --build build -j 12 --target whisper-server whisper-cli
cd ../..
npm install
npm run setup:models
npm run dev
```

コクピットが開き、言語を選んで「● 開始」まで進めれば開発起動は成功。NinjaMic 16chが未導入でも
起動と字幕化はでき、通訳AI音声の送出だけが無効になる。初回のmacOS権限要求には画面の案内に従う。

ローカル字幕が動かない場合は、開発サーバを止めて次を最初に実行する。

```bash
npm run test:listen
```

これはElectronを使わず、取得済みモデルとwhisper-serverを通して合成音声のfinalまで確認する。
Whisperモデルは製品`.app`へ同梱せず、製品起動時は`userData/models`へバックグラウンド取得するが、
`npm run setup:models`はCLI/E2E用の`data/models`を準備する。

エンドユーザー向けインストール手順はリリース時に追加する。

## アーキテクチャ(概要)

```
┌─ Zoom / Meet / Teams ──────────────────────────────────────┐
│  スピーカー出力 ──→ 実スピーカー(いつも通り)             │
│  マイク入力 ←────── 実マイク(通常時=生声そのまま)       │
│              ←───── 仮想マイク NinjaMic 16ch(通訳区間のみ: │
│                      逐次・同時ともAI音声のみ)             │
└────────────────────────────────────────────────────────────┘
        │ システム出力タップ(既定デバイス無変更)  ↑ 通訳音声
        ▼                                          │
┌─ 自動通訳くん(Electron)─────────────────────────────────┐
│ Listen:  タップPCM → ローカルwhisper(話者分離)→ 原文字幕 │
│              └→ LLM翻訳(文脈+蒸留プロファイル)→ 訳並記   │
│ 通訳:    実マイク → gpt-realtime-translate(音声→音声)     │
│              → 仮想マイクへAI訳のみ送出(逐次=確定後/即時)  │
│ 記録:    sessions/<stamp>/へ録音+セグメント+議事録を保存 │
└────────────────────────────────────────────────────────────┘
```

詳細設計・レイテンシ予算・モデル選定は [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) を参照。

## モデル構成(実装済みの現行構成)

| 役割 | 既定 | フォールバック |
|---|---|---|
| STT(相手・自分とも) | **OpenAI Realtime transcription**(クラウド) | whisper.cpp large-v3-turbo(Metal)(ローカル/縮退) |
| 字幕翻訳・議事録 | OpenAI GPT-5.6(fast=Terra / quality=Sol。キーは小さな実呼び出しで検証) | Apple Foundation Models → 無効時はUI明示 |
| 通訳(逐次・同時とも) | **OpenAI gpt-realtime-translate**(音声→音声ストリーミング+圧縮文脈注入) | ローカル whisper→LLM→TTS(逐次のみ。キー不要) |
| TTS(ドラフト代理発話・ローカルレーン) | OpenAI TTS | Apple AVSpeech(キー不要) |

すべてプロバイダ差し替え可能なインターフェース(`src/main/pipeline/`)で実装し、
モデルID・閾値は `src/main/config.ts` に集約する。

### なぜSTTはローカルか(この端末での実測)

この開発機(**Apple M5 Max / 128GB RAM**)では whisper.cpp(arm64 + Metal ビルド)の large-v3-turbo が
**7.2秒の音声を約156msで文字起こし**(RTF≈0.02)できる。日本語・中国語も言語指定で~160-200ms、
自動判定(language=auto)でも~280msで完璧に認識(実測)。ネットワーク往復(100〜300ms)が消えるため
クラウドSTTより速く、精度はlarge-v3-turboでクラウド同等、APIキー不要・費用ゼロ・会議音声が外部に出ない。
翻訳はクラウドモードでOpenAI、ローカルモードでApple内蔵AIを使う(詳細: docs/ARCHITECTURE.md §5a)。

> 注意: この端末のHomebrewは x86_64(Rosetta)のため `brew install whisper-cpp` はMetal非対応。
> `vendor/whisper.cpp` には [Quickstart](#quickstart開発者) のarm64+Metalビルドを使う。

## 開発時の設定

### LLM

アプリ起動後、ヘッダーの **⚙設定** から OpenAI APIキーを登録するとクラウド構成になる
(GUIで完結、即時反映)。OpenAIを利用できない場合はApple Foundation Modelsへ自動縮退し、利用不可の理由をUIに表示する。

### 通訳キー(任意)

録音操作(長押し/2回タップ)の登録キーは **⚙設定で変更可能**(Fn / 右⌘ / 右⌥ / 右⌃)。
グローバルキー検出には macOS の**入力監視**権限が必要で、⚙設定の「権限設定を開く」から許可する。
権限なしでも **⌥Space** で同じ操作ができる。

## 使い方(想定フロー)

1. コクピットを起動 → 相手の言語・自分の言語を選び「● 開始」(会議中の言語変更もOK。訳は自動で追補される)
2. 会議中は発言ログを目で追う(原文+訳の併記。表示は 併記/原文/相手/自分 で切替)
3. 相手言語で話したいとき:
   - **逐次**: Fn2回タップ→日本語で話す→もう1タップ→AI音声だけが相手へ
   - **同時**: ヘッダーの「同時通訳」スイッチをON→普通に話すだけで翻訳音声だけが相手へ(OFFで生声に復帰)
4. 会議を切り替えるときはサイドバー左上の「新しい会議」、またはヘッダー「…」の「スレッド更新」で初期化。停止すれば録音・全文・議事録が自動保存される

## 開発

```bash
npm test           # Vitest
npm run typecheck  # 型チェック
npm run build      # プロダクションビルド
```

コード規約・構成は [CLAUDE.md](CLAUDE.md) / [AGENTS.md](AGENTS.md) を参照。
