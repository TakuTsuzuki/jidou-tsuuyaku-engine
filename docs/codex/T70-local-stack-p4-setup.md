# T70: ローカル完結モード P4 — モデル取得フロー(進捗UI)+診断表示(S20-12〜S20-14)

設計正: docs/DESIGN-LOCAL-STACK.md §2.6/§2.7。前提: P1〜P3実装済み(S20-1〜S20-11)。
TDD必須。コミット禁止。

## 目的

1. localモードに必要なモデル資産(Qwen3 GGUF+Kokoro一式)を**アプリ内から**取得できる
   フロー(進捗UI付き)。CLI(`setup:llama`)は開発者向けに残す
2. セットアップ/診断画面に llama-server・Kokoro の状態を表示(whisper診断と同型)
3. `scripts/download-models.sh`/`setup-llama.sh` のモデルURL・保存先を config と単一ソース化
   できる範囲で整合させる(シェル側はURL重複可。コメントで相互参照)

## 対象ファイル

- `src/main/config.ts` — `config.localAssets`: 取得対象の宣言(下記)。URL・サイズ・保存先を集約
- 新規 `src/main/pipeline/modelDownload.ts` — main側ダウンローダ
- `src/shared/ipc.ts` — R2M `LOCAL_MODELS_STATUS` / `LOCAL_MODELS_FETCH`、
  M2R `LOCAL_MODELS_PROGRESS` を**定数追加**(文字列直書き禁止)
- `src/shared/types.ts` — `LocalModelsStatus` / `LocalModelsProgress` 型
- `src/preload/index.ts` — チャンネル検証リストへ追加
- `src/main/index.ts` — ipcMain配線
- `src/renderer/src/components/SettingsModal.tsx` — 処理モード「ローカル」選択時、
  モデル未取得なら「モデルを取得(約2.8GB)」ボタン+進捗バー(ファイル別%と合計%)。
  取得完了で「✓ ローカルモデル準備済み」
- `src/renderer/src/components/SetupGuideModal.tsx` — 診断セクション追加(下記S20-14)
- `src/main/listen.ts` or 適所 — AppStatusへの反映が必要なら最小限
  (**サーバURL/ポート/ローカルパスをrendererへ渡さない**。状態はboolean/ラベル/バイト数のみ)
- `tests/modelDownload.test.ts` ほか
- `docs/SPECS.md` §S20 へ S20-12〜S20-14 追記

## config.localAssets(単一ソース)

```ts
/** S20-12: localモードの取得対象資産。整合性はサイズ一致で確認(チェックサムは商用時に導入検討) */
localAssets: {
  dir: join(projectRoot, 'data/models'),
  items: [
    { id: 'qwen3-gguf', label: 'Qwen3-4B (翻訳・議事録)', dest: 'qwen3-4b-instruct-2507-q4_k_m.gguf',
      url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
      bytes: 2497281120 },
    { id: 'kokoro-model', label: 'Kokoro TTS本体', dest: 'kokoro/model.onnx',
      url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx',
      bytes: 325532232 },
    { id: 'kokoro-vocab', label: 'Kokoro語彙', dest: 'kokoro/tokenizer.json',
      url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/tokenizer.json',
      bytes: 3497 },
    // voices: config.kokoro.voice の3声+サンプル比較用に jm_kumo / zm_yunjian(各522240B)
    // https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/<name>.bin
  ]
}
```

- voicesは `config.kokoro.voice` から導出(R23: 言語追加・voice変更に自動追従)。
  jm_kumo/zm_yunjianの追加分は明示配列で
- llama-serverバイナリはvendor同梱(ダウンロード対象外)。whisperモデルは既存
  `setup:models` の責務のまま(取得フローの対象に含めない)

## S20-12: ダウンローダ(modelDownload.ts)

- `localModelsStatus(): LocalModelsStatus` — 各itemの {id, label, bytes, present(サイズ一致)}
  と全体ready(= kokoroModelReady() && GGUF present)
- `fetchLocalModels(onProgress): Promise<void>` — 直列ダウンロード。`.part`→rename(原子性、
  download-models.shと同じ)。進捗は {itemId, receivedBytes, totalBytes} を500ms間隔で
  onProgressへ。失敗時は {itemId, error} を投げ、`.part` は残す(再開は上書きで可)
- 二重起動ガード(進行中の再fetchは同一Promiseへ合流)
- ネットワークはmainプロセスの `fetch`(ストリーミング読み)。リダイレクト追従
- プロキシ・認証は考慮しない(HF公開リポジトリ)

## S20-13: 設定UIフロー

- 処理モード「ローカル」を選択したとき `LOCAL_MODELS_STATUS` を取得し、
  未readyなら注意文を「モデル未取得(約2.8GB)。下のボタンで取得してください」に変え、
  取得ボタン+進捗表示(item別ラベル+合計%)を出す
- 取得完了時に自動で `refreshProviders` 相当が走るよう、main側の `LOCAL_MODELS_FETCH`
  完了ハンドラで既存の applyProcessingMode / refreshProviders 経路を呼ぶ(idle時のみ即時、
  セッション中はpending=S20-1の既存規約に従う)
- readyなら従来どおりの注記(「品質・速度は一段落ちます」)のみ
- 取得中もモーダルを閉じられる(進捗はM2Rイベントで継続、再オープンで復元)

## S20-14: 診断表示(SetupGuideModal)

- 「ローカル処理(localモード)」セクションを追加し、以下を表示:
  - LLM: llama-serverビルドの有無 / モデルの有無 / (localモード実効中なら)/health 生死
  - TTS: Kokoro資産の有無(ready/不足item数)。不足時は設定画面の取得フローへ誘導する一文
- 情報は `LOCAL_MODELS_STATUS` と既存AppStatusで賄う。**新しいポーリングを増やさない**
  (モーダルを開いた時に1回取得+診断実行ボタンがあるならそれに追従)
- cloudモード中は「未使用(クラウド処理中)」と表示して診断をスキップしない
  (資産の有無は常に見えるように)

## テスト

- S20-12: statusのpresent判定(サイズ不一致=not present)、fetchの進捗コールバック・
  `.part`→rename・二重起動合流(fetchはモック。実DLはしない)
- S20-13/14はロジックを純関数(例: 表示状態の導出)に切り出せる範囲でユニット、
  UI結線はtypecheck+PMの実機確認
- 既存テスト全緑維持

## 受け入れ条件

1. `npm test`・`npm run typecheck`・`npm run build` 緑
2. IPCは追加定数のみ(直書きなし)。preloadの検証リスト更新済み
3. rendererにURL・ポート・絶対パスを渡していない(label/割合/バイト数のみ)
4. SPECS.md §S20-12〜S20-14 追記
5. 実ダウンロードの実行はしない(PMが実機確認)

## 禁止事項

- 既存 setup:models / setup:llama スクリプトの削除(開発者向けに残す)
- キャプチャ層・音声経路・ポート構成の変更
- git commit
