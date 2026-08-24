# T67: ローカル完結モード P1 — processingModeトグル+llama-server切替(S20-1〜S20-5)

設計正: docs/DESIGN-LOCAL-STACK.md(承認済み)。TDD必須(純ロジックのテストを先に書き、
失敗を確認してから実装)。作業ブランチは現在の feature/local-stack のまま。コミットはしない
(PMが受け入れ後にまとめる)。

## 背景(要点のみ。詳細は設計書)

- 設定に処理モードトグルを新設: `'cloud'`(現行=OpenAI優先)/`'local'`(端末内完結)
- localモードのLLM(翻訳+議事録)は **llama.cpp llama-server**(OpenAI互換API、:8180)。
  既存の `Llm` 抽象(src/main/pipeline/llm.ts)はOllamaでbaseURL差し替え実績があり、
  同じ方法で接続する
- localモードのlive通訳は **simul固定**(RealtimeはOpenAIクラウド専用)
- localモードのTTSはP1では **say**(P2でkokoro-onnxに置換予定。差し替え可能な形にしておく)
- llama-serverバイナリ(vendor/llama.cpp/build/bin/llama-server)とモデル
  (data/models/qwen3-4b-instruct-2507-q4_k_m.gguf)はPMが並行して準備中。
  **ビルド・ダウンロードは実行しないこと**(スクリプトを書くだけ)

## 対象ファイル

- `src/shared/types.ts` — `ProcessingMode` 型+`UserSettings.processingMode`(既定 `'cloud'`)
- `src/main/config.ts` — `config.localLlm` 追加(下記)
- `src/main/pipeline/llamaServer.ts` — **新規**。llama-serverプロセス管理
- `src/main/pipeline/llm.ts` — processingMode考慮のプロバイダ選択
- `src/main/pipeline/simul/index.ts` — `resolveLiveEngine`/`createStreamingTts` のlocal対応
- `src/main/pipeline/tts/sayStream.ts` — **新規**。say疑似ストリーミングTTS
- `src/main/pipeline/tts/index.ts` — `createTts` のmode対応
- `src/main/index.ts` — SETTINGS_SETでのモード切替配線
- `src/renderer/src/components/SettingsModal.tsx` — 処理モードトグルUI
- `scripts/setup-llama.sh` — **新規**。llama.cppビルド+GGUF取得(download-models.shと同型)
- `scripts/test-local-stack.ts` — **新規**。local結合スモーク(npm script `test:listen:local`)
- `tests/localStack.test.ts` — **新規**(TDD: 先に書く)
- `docs/SPECS.md` — §S20 追加(下記の仕様IDをそのまま使う)
- `package.json` — `"test:listen:local": "tsx scripts/test-local-stack.ts"` と
  `"setup:llama": "bash scripts/setup-llama.sh"` を追加

## 仕様(SPECS.md §S20 として追記する内容)

- **S20-1 処理モード設定**: `UserSettings.processingMode: 'cloud' | 'local'`(既定 `'cloud'`)。
  設定UIトグルで切替。保存は即時、**プロバイダへの実効反映はidle時のみ**(通訳・liveセッション中の
  切替は次セッション開始時に反映)。Electron外(スクリプト/テスト)では環境変数
  `JIDO_PROCESSING_MODE=local` で同じ経路を通せる
- **S20-2 プロバイダ選択マトリクス**:
  - cloud: 現行どおり(S2-3: OpenAIキー(実効性検証つき)> Ollama > null)
  - local: **llama-server固定**(OpenAIキーがあっても使わない。Ollamaも使わない)。
    `Llm` は `{ baseURL: http://127.0.0.1:<config.localLlm.port>/v1, fastModel = qualityModel =
    config.localLlm.model, local: true }`。llama-server起動失敗時は null(cloudへ勝手に
    フォールバックしない=オフライン保証を壊さない)
- **S20-3 llama-serverライフサイクル**: localモード実効時のみ起動(serverPool.ts同型:
  ポート生存確認→再利用、死んでいれば再spawn、`/health` 200で準備完了)。cloudへの切替・
  アプリ終了(will-quit)で停止。翻訳(レイテンシ敏感)と議事録(バッチ)の並行は
  `--parallel`(config.localLlm.parallel)のスロットで吸収(実測で問題が出たら分離。P3で計測)
- **S20-4 live通訳のlocal強制**: `resolveLiveEngine` は localモード時に常に `'simul'` を返す
  (prefが`'realtime'`でも。理由をログ1行)。simulのストリーミングTTSも localモード時は
  ローカル実装(P1: sayStream)を選ぶ
- **S20-5 TTS選択**: localモード時 `createTts()` は SayTts(P2でKokoro優先+sayフォールバックに
  差し替わる前提で、選択関数にmodeを渡す形にしておく)

## 実装詳細

### config.ts

```ts
/** S20: ローカル完結モードのLLM(llama.cpp llama-server, OpenAI互換API) */
localLlm: {
  serverBin: join(projectRoot, 'vendor/llama.cpp/build/bin/llama-server'),
  modelPath: join(projectRoot, 'data/models/qwen3-4b-instruct-2507-q4_k_m.gguf'),
  /** OpenAI互換APIのmodel名(llama-serverは任意文字列を受けるがUI表示にも使う) */
  model: 'qwen3-4b-instruct-2507',
  label: 'ローカル Qwen3-4B (llama.cpp, Metal)',
  port: 8180,          // 8178/8179=whisper, 8299=E2Eと衝突しないこと
  ctxSize: 8192,
  parallel: 4,         // 翻訳×同時発話+議事録バッチの同時処理スロット
  threads: 8,
  startupTimeoutMs: 90_000  // 初回はモデルロードで数十秒かかる
}
```

### llamaServer.ts(serverPool.tsを手本に)

```ts
export async function ensureLlamaServer(cfg = config.localLlm): Promise<void>
export function stopLlamaServer(): void
export async function isLlamaAlive(port?: number): Promise<boolean>  // GET /health が200
```

- spawn引数: `-m <modelPath> --port <port> -c <ctxSize> --parallel <parallel> -t <threads>
  --no-webui --jinja`(`--jinja`はQwen3のchat template適用に必要)
- 既にポートが応答していれば再利用(E2E・前回起動の残存と共存)
- stdio は whisper 同様 `['ignore','ignore','pipe']`、stderrは読み捨て

### llm.ts

- モジュールに `setProcessingMode(mode: ProcessingMode): void` を追加。初期値は
  `process.env.JIDO_PROCESSING_MODE === 'local' ? 'local' : 'cloud'`(スクリプト/テスト用)
- `detect()` 冒頭で分岐: localなら `ensureLlamaServer()` → 成功時に上記S20-2のLlmを返す。
  失敗時は null を返し、理由を `openAiUnavailable` と同型の
  `localLlmUnavailableReason()` で公開(listen.refreshProvidersのUIメッセージ用)
- 既存のOpenAI/Ollama経路は**一切変更しない**(cloudモードの挙動を変えない)
- `warmUp` はlocal(llama)でも軽い1トークン呼び出しを1回だけ(qualityModel=fastModelなので
  遅延ロード分岐は不要)

### simul/index.ts

- `resolveLiveEngine(pref, avail)` の `avail` に `localMode: boolean` を追加し、
  localMode時は常に `'simul'`。**既存呼び出し側(speak.ts)も更新**
- `createStreamingTts(pref)` は localモード時に SayStreamTts を返す(modeは引数で受ける。
  グローバル参照を増やさない)

### tts/sayStream.ts

- `StreamingTtsProvider` 実装 `SayStreamTts`。openaiStream.ts の文単位疑似ストリーミング
  (minChunkChars/maxChunkWaitMsの文分割ロジック)を手本に、チャンクごとに SayTts で合成し
  WAVヘッダを剥がして 24kHz PCM16 mono を `onAudio` へ流す(say.tsは既に LEI16@24000 出力)
- 文分割の純ロジックが openaiStream.ts 内にあって再利用できない場合は、共通関数へ抽出して
  両者から使う(重複実装しない)
- 言語→voice は say.ts の `VOICE` マップを共用(exportして参照)

### index.ts(SETTINGS_SET)

- `patch.processingMode` の変化時: `setProcessingMode` → idle(speakがidleかつlive停止中)なら
  即 `listen.refreshProviders()`+(cloud化なら)`stopLlamaServer()`。セッション中なら保存のみ
  (次セッションのrefreshで反映)。判定に使う現在stateはspeak側の既存APIを使う(新規IPCを
  作らない)
- will-quit に `stopLlamaServer()` を追加

### SettingsModal.tsx

- 「処理モード」セクション: `クラウド(高品質・要APIキー)` / `ローカル(オフライン・無料・端末内完結)`
  の2択トグル。ローカル選択時の注釈: 「品質・速度は一段落ちます。モデル(約2.4GB)の事前取得が
  必要です(npm run setup:llama)」(P4でアプリ内取得フローに置換予定)
- SafeSettingsはOmitベースなのでprocessingModeは自動でrendererへ渡る。
  **サーバURL・ポートはrendererへ渡さない**

### scripts/setup-llama.sh

- download-models.sh と同型(存在すればskip)。(1) vendor/llama.cpp を shallow clone、
  `cmake -B build -DGGML_METAL=ON -DLLAMA_CURL=OFF -DLLAMA_BUILD_UI=OFF && cmake --build build -j 12 --target llama-server`
  (`-DLLAMA_BUILD_UI=OFF` 必須: WebUIアセットのvite/npmビルドは不要かつ数分かかる)
  (2) GGUF取得:
  `https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf`
  → `data/models/qwen3-4b-instruct-2507-q4_k_m.gguf`
- 冒頭コメントに「brew版llama.cpp禁止(この端末のbrewはx86_64/Rosetta、Metal非対応)」を明記

### scripts/test-local-stack.ts(結合スモーク。実行はPM)

- `JIDO_PROCESSING_MODE=local` 前提で `getLlm()` → label表示 → LlmTranslator で
  en→ja と en→zh(R23: 非既定ペア)を翻訳し、所要msと訳文を表示
- 続けて test-listen-local.ts と同様に whisper STT で fixture(Samantha合成音声)を
  書き起こし、そのfinalテキストをローカル翻訳→ SayTts で合成、WAVバイト数>0 を確認
- すべて成功で exit 0。llama-serverバイナリ/モデル不在なら分かるエラーメッセージで exit 1
- 終了時に stopLlamaServer()・stopWhisperServer() を必ず呼ぶ(プロセスリーク禁止)

## テスト(tests/localStack.test.ts。describeに仕様IDを書く)

1. **S20-2 プロバイダ選択マトリクス**: `detect` 相当の分岐を純関数に切り出してテストする
   (fetch/OpenAIをモックしない形が望ましい。例: `selectLlmPlan(mode, hasKey)` が
   `'openai' | 'ollama-probe' | 'llama-local'` を返す純関数を作り、detectはそれに従う)。
   cloud×キーあり→openai、cloud×キーなし→ollama-probe、local×キーあり→llama-local、
   local×キーなし→llama-local の4象限
2. **S20-4**: `resolveLiveEngine` — localMode=true なら pref='auto'/'realtime' でも 'simul'。
   localMode=false は現行挙動不変(既存テストがあれば流用)
3. **S20-5/sayStream**: 文分割ロジックの単体(ja/en/zhの3言語で、minChunkChars未満の
   断片が保留され、flushで吐き切ること)。zhケース必須(R23)
4. 既存テスト全緑を維持

## 受け入れ条件(この順で自己確認してから完了報告)

1. `npm test` 全緑(新規テスト含む)
2. `npm run typecheck` 緑
3. cloudモードの挙動が**一切変わっていない**こと(diffがcloud経路に及んでいないことを説明できる)
4. SPECS.md §S20 追記済み(S20-1〜S20-5、検証手段の列に対応テスト/スモーク名)
5. 触っていないこと: キャプチャ層(audio/ingest, capture, journal)、audioPlan/audioSetup、
   whisper serverPool のポート構成(S1-9)、既定デバイス関連
6. IPCは既存チャンネルのみ(SETTINGS_GET/SET)。文字列直書きなし
7. APIキー・ローカルサーバURL/ポートをrendererへ渡していない
8. R23: 言語ペアのハードコードなし(プロンプトは既存LlmTranslatorのものを変更しない)

## 禁止事項

- `npm run setup:llama` の実行・モデルダウンロード・cmake実行(PMが実施)
- git commit / branch操作
- 既存の逐次通訳・Listen・Realtime経路の挙動変更
- config値のハードコード分散(すべてconfig.localLlmへ)
