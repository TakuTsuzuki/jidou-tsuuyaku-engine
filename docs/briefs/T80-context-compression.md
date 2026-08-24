# T80: リアルタイムレーンのコンテキスト圧縮(S36-1)

**発行**: PM(Claude) 2026-08-18 / **実装**: Codex CLI / **前提commit**: `5465330`

## 0. なぜやるか(CORE-0b: 前提を書く)

**実測ではなくコード上の構造欠陥として特定済み**: 字幕翻訳レーンは発話が確定するたびに
`ContextStore.promptContext()`(上限なし・直近30セグメントを**生のまま**)をプロンプトへ積む。

- `src/main/listen.ts:1011` — `const rolling = this.store.promptContext()`
- `src/main/speak/consecutive.ts:389` — `context: this.deps.store.promptContext()`
- `src/main/pipeline/minutes/LiveMinutesGenerator.ts:45` — `this.store.promptContext(40)`

`ContextStore.rollingSummary` は宣言されているが**生成する実装が存在しない**
(`ContextStore.ts:33` の `TODO(M3)` のまま)。よって発話数 × 1発話あたり文脈量で
入力トークンが伸び、長い会議ほど1リクエストの原価が上がる。

**ユーザー決定(2026-08-18)**: 全ログを持たせたままリアルタイム翻訳させるのは設計の誤り。
コンテキスト圧縮を**明示的な工夫**として入れる(価格競争力の源泉)。まず簡易版を実装し、
精度向上のトライアンドエラーは別課題(T81)として置く。同時に決済側は**D53=分岐B**
(秒basis維持+hold追補)で確定したため、圧縮でトークンを減らすこと自体が原価対策の主軸になる。

**Y0/CORE-6**: 圧縮はLLMを呼ばない同期純関数で行う。品質のためにレイテンシを増やさない。

## 1. 対象ファイル

| 種別 | パス |
|---|---|
| 変更 | `src/main/pipeline/context/ContextStore.ts` |
| 変更 | `src/main/config.ts`(`context`ブロック新設) |
| 変更(呼出し側の引数のみ) | `src/main/listen.ts:1011` / `src/main/speak/consecutive.ts:389` / `src/main/pipeline/minutes/LiveMinutesGenerator.ts:45` |
| **変更禁止・既存** | `src/shared/contextDigest.ts`(PMが実装済み・9テスト緑。これを使う) |
| **変更禁止・受入テスト** | `tests/contextStore.test.ts`(PMが作成済み・現在red。**テストを書き換えて緑にするのは不可**) |
| 追記 | `docs/SPECS.md`(S36-1の行。PMが起草済みなら差分のみ) |

## 2. 仕様ID / 関連要求

- **S36-1**(新規): リアルタイムレーンへ注入する会議文脈は推定トークン上限を持ち、
  上限を超える古い確定発言は破棄せず `rollingSummary`(ダイジェスト)へ畳む。
- 既存の正: **R12**(文脈通訳)/ **R14**(トークンコスト抑制)/ **R23**(言語ペア非依存)/
  **S8-6(v2)**(圧縮文脈はテキスト翻訳レーンのみ。translationsエンドポイントへinstructionsを送らない)/
  **S13-1**(スレッド初期化で文脈破棄)/ **S2-11**(用語集の言語フィルタは`profileSectionFor`側の責務=触らない)

## 3. 関連CORE / 関連AP

- **CORE-1**(レーンは互いをブロックしない): 圧縮はLLM呼び出しを含めない。`addSegment`は同期のまま。
- **CORE-2**(キャプチャ層は神聖): `segments` 配列から**セグメントを削除しない**。
  `finalSegments()` は履歴・エクスポート・`debugServer.ts:143` の正であり、全件返し続けること。
  圧縮はあくまで「プロンプトへ何を入れるか」の話。
- **CORE-5/R23**: 日本語前提の文境界・文字数計算をしない。`contextDigest.ts` の既存実装を使う。
- **CORE-6**: 品質(文脈)と原価のトレードオフは「上限内で最大の情報密度」で解く。
  リスク回避のために文脈注入自体をやめる方向へ倒さない。
- **AP-23**(入口漏れ): 文脈を組み立てる入口が3箇所ある。1箇所だけ直して「直った」と言わない。
  3呼出し全てが上限付きAPIを通ることを確認する(CORE-0=クラスで直す)。

## 4. 実装手順

1. `src/main/config.ts` に `context` ブロックを新設する(既存の `journal` / `retention` の近く):

   ```ts
   /**
    * S36-1(R12/R14): リアルタイムレーンへ注入する会議文脈の上限。
    * 前提(CORE-0b): 発話ごとに文脈を積むため、上限がないと1リクエストの入力
    * トークンが会議長に比例する。品質のため文脈は捨てず、古い分はダイジェストへ畳む。
    */
   context: {
     /** promptContext() 全体の推定トークン上限 */
     promptMaxTokens: 1200,
     /** 原文のまま残す直近の確定発言数(これより古いものはダイジェストへ) */
     verbatimRecentSegments: 12,
     /** ダイジェスト(# ここまでの要約)へ配分する上限 */
     digestMaxTokens: 400,
     /** ダイジェスト1行あたりの上限 */
     digestPerLineMaxTokens: 40
   },
   ```

2. `ContextStore` を次のとおり変更する。
   - `promptContext(maxTokens = config.context.promptMaxTokens)` へ署名変更。
     **既存の `maxRecent` 引数の意味は捨てる**(呼出し側3箇所も合わせて直す)。
   - 組み立て順は既存の `compressedContext` と同じ優先順位(ブリーフ→用語集→要約→直近)を維持し、
     全体が `maxTokens` へ収まることを `estimateTokens` で保証する。
   - `verbatimRecentSegments` より古い確定発言は `buildContextDigest(older, digestMaxTokens,
     digestPerLineMaxTokens)` の結果を `# ここまでの要約` セクションとして入れる。
     既に `rollingSummary` に値がある場合は、それとダイジェストを結合してから上限へ収める。
   - `ContextStore.ts:33` の `TODO(M3)` コメントを削除する(実装されたため)。
   - `reset()` は現状のまま全破棄(S13-1)。
3. 呼出し側3箇所を新署名へ合わせる。`LiveMinutesGenerator` は議事録品質のため
   `config.context.promptMaxTokens` より大きい専用上限を使ってよいが、**必ず上限を渡す**
   (無制限にしない)。専用値を使う場合は `config.context` へ `minutesMaxTokens` として追加する。
4. `compressedContext` は現状維持(realtimeレーン用・既に上限付き)。重複ロジックがあれば
   `promptContext` 側から共通化してよいが、`tests/contextInjection.test.ts` の既存3テストを壊さない。
5. `docs/SPECS.md` にS36-1を1行追記(テスト列= `contextDigest.test.ts` + `contextStore.test.ts`)。

## 5. 受け入れ条件

- [ ] `npx vitest run tests/contextStore.test.ts` が**テスト無変更で**全緑(現在3件red)
- [ ] `npm test` 全緑(現在746緑+新規)/ `npm run typecheck` 緑 / `npm run check:docs` 緑
- [ ] `npm run test:e2e`(V1/V2/V5/V8/V11)緑 — **音声経路の文脈注入を触るため必須**(完了の定義2)
- [ ] `npm run test:e2e:seq`(V3×3ペア。zh含む)緑 — R23/CORE-5の確認
- [ ] `grep -n "promptContext()" src/` が0件(引数なし呼出しが残っていない=AP-23の入口漏れ確認)
- [ ] 300発話を投入したとき `promptContext()` の推定トークンが上限に張り付き、
      発話数に対して単調増加しないこと(`tests/contextStore.test.ts` が機械判定)
- [ ] `finalSegments()` が全件返す(履歴・debugServerの正が壊れていない)

## 6. やらないこと(スコープ外)

- LLMによる抽象要約(要約の質を上げる工夫)→ **T81**(別課題。トライアンドエラー前提)
- 過去会議の蒸留物のtop-k選択(R13/R24-3の拡張)→ T81
- realtimeレーンの `compressedContext` の作り替え
- STT側へのプロンプト注入(S8-6(v2)で禁止済み)

## 7. 証跡

commit hash / `npm test` と `npm run typecheck` の出力末尾 / E2E 2種の結果 /
300発話時のトークン推移(テスト出力またはログ)をPMへ返す。

## 8. rollback

`ContextStore.promptContext` の署名変更と `config.context` を revert すれば旧挙動へ戻る
(`src/shared/contextDigest.ts` は独立しているため残してよい)。
