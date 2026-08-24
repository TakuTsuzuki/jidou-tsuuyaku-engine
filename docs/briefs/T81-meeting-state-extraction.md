# T81: 会議状態の構造化推定(S36-2)

**発行**: PM(Claude) 2026-08-18 / **実装**: Codex CLI / **前提commit**: `34a4592`(T80完了)以降

## 0. なぜやるか(CORE-0b)

ユーザー決定(2026-08-18): 会議品質の担保に重要なもの=**分野・特徴的な用語・登場人物の名前と所属・
ここまでの会議の流れ**を、機械的ダイジェスト(S36-1)に加えて**構造化して推定し**文脈注入へ入れる。
抽出は**文字起こしパートが実施**し、**翻訳は絶対に待たせない**。全体上限1200は定数のまま(後日調整)。

T80の機械的ダイジェストは「直近の発言の先頭文」しか残せない。序盤に一度だけ出た
「田中=先方営業」「分野=治験DX」のような**時間に依存しない事実**は、電報体の状態オブジェクトとして
別枠で持つ方が情報密度が高い。

## 1. 対象ファイル

| 種別 | パス |
|---|---|
| 新規 | `src/main/pipeline/context/meetingState.ts`(純ロジック: 型・normalize・render) |
| 新規 | `src/main/pipeline/context/MeetingStateExtractor.ts`(LLM呼び出し) |
| 変更 | `src/main/pipeline/context/ContextStore.ts`(`setMeetingState`+セクション注入) |
| 変更 | `src/main/config.ts`(`context.stateMaxTokens` 等の定数追加) |
| 変更 | `src/main/listen.ts`(LiveMinutesと同じtickへの相乗り+スレッド初期化時の作り直し) |
| 変更 | `src/main/debugServer.ts`(`GET /context` 観測エンドポイント) |
| **変更禁止・受入テスト** | `tests/meetingState.test.ts`(PM作成済み・未追跡・現在red。**書き換え不可**) |
| 変更禁止 | `src/shared/contextDigest.ts` / `tests/contextDigest.test.ts` / `tests/contextStore.test.ts` |
| 追記可 | `tests/debugServer.test.ts`(/contextのテスト追加)、`docs/SPECS.md` S36-2行のテスト列(既にPM記載済み・齟齬時のみ報告) |

## 2. 仕様ID / 関連要求

**S36-2**(docs/SPECS.md に記載済み=正本。本指示書と齟齬があればSPECSが正)。
関連: R12(文脈通訳)/ R13(用語・言い回しの学習)/ R23(言語ペア非依存)/ S30-12(LLM出力を信用しない)/
S30-13(背景LLMのペース制御)/ S13-1(スレッド初期化)/ S9系(デバッグAPI)。

## 3. 関連CORE / 関連AP

- **CORE-1**: 抽出はLiveMinutesと同じ背景tick内。翻訳・通訳・字幕レーンからawaitしない。
  ContextStoreへの反映は同期的なsetterのみ(翻訳側は「その時点の値」を読むだけ)。
- **CORE-2**: segmentsの削除・変更をしない。読むだけ。
- **CORE-5/R23**: 言語をハードコードしない。flowの言語はmyLang、名前・用語は原語のまま。
  zhを含むテストが受入テストにある。
- **CORE-6/製品原則0**: 設定UI・opt-in等を足さない。失敗時は黙って旧状態維持(フェイルオープン)。
- **AP-23(入口漏れ)**: ContextStoreの生成箇所とスレッド初期化箇所は listen.ts に**2箇所**ある
  (初期化とthread reset。LiveMinutesGeneratorが2箇所で作り直されているのと同型)。
  Extractorも両方で作り直すこと。
- **S30-10**: LLM呼び出しは `max_completion_tokens` を必ず指定(400)。オンデバイスFMは無制限だと数十秒生成し続ける。

## 4. 実装仕様

### 4.1 純ロジック `meetingState.ts`

```ts
export interface MeetingPerson { name: string; affiliation?: string; role?: string }
export interface MeetingState {
  domain: string              // 会議の分野(1行)
  people: MeetingPerson[]     // 最大8件
  terms: string[]             // 特徴的な用語。最大12件(訳語束縛はしない=用語集とは別物)
  flow: string                // ここまでの流れ(電報体。決定事項・未解決論点を優先)
}
export function normalizeMeetingState(raw: unknown): MeetingState | null
export function renderMeetingState(state: MeetingState, maxTokens: number): string
```

- `normalizeMeetingState`: S30-12準拠。フィールドごとに検査し、文字列以外は文字列化せず捨てる
  (`people`は`name`が非空文字列の要素のみ、`terms`は文字列のみ)。量の上限(8/12)とflowの
  文字数上限(1000字未満へ切り詰め)を適用。全フィールドが空になるなら`null`。
  `domain`が数値等でも他が有効なら捨てて続行(受入テスト参照)。
- `renderMeetingState`: 電報体で `分野: …` / `人物: 田中(先方営業)、Chen(自社・開発)` /
  `重要用語: A、B` / `流れ: …` を改行区切りで出力し、`estimateTokens(出力) <= maxTokens` を保証。
  超過時は **terms→people→flow末尾** の順に削る。切り詰めは`contextDigest.ts`の書記素単位
  truncateと同じ方式(必要ならcontextDigestから内部関数をexportして再利用してよい。
  ただし既存テストを壊さないこと)。`maxTokens<=0`は空文字。

### 4.2 ContextStore

- `setMeetingState(state: MeetingState | null): void` を追加。
- `promptContext`のセクション順を「議題 → 用語集 → **# 会議の状態** → ここまでの要約 → 直近の会話」
  とし、会議の状態は `renderMeetingState(state, config.context.stateMaxTokens)` の出力を行単位で
  addIfFits(全体上限は従来どおり厳守)。
- `reset()`で`meetingState`もnullへ(S13-1)。

### 4.3 config

`config.context` へ追加(値は定数。後日調整前提):

```ts
/** S36-2: 会議状態セクションの上限 */
stateMaxTokens: 250,
/** S36-2: 抽出LLMへ渡す直近発言の上限(入力側) */
extractInputMaxTokens: 1000,
```

### 4.4 MeetingStateExtractor

```ts
export class MeetingStateExtractor {
  constructor(llm: Llm, store: ContextStore)
  async update(myLang: Lang): Promise<void>  // 例外を外へ出さない
}
```

- 入力: `store.finalSegments()`の末尾を `buildContextDigest(finals, config.context.extractInputMaxTokens, 60)`
  で圧縮した本文+`<previous_state>`(前回の正規化済み状態JSON。初回はなし)。
- LLM呼び出し: `llm.fastModel` / `max_completion_tokens: 400` /
  cloud時のみ `response_format: json_object`(LiveMinutesGenerator.ts:38 と同じ分岐)。
- systemプロンプト(日本語で作成): 「会議の書記として、文字起こしから会議状態をJSONで更新する。
  fields: domain(分野1行)/ people(name/affiliation/role。**発言から根拠のある人物のみ。推測で
  作らない**)/ terms(この会議に特徴的な専門用語・固有名詞。一般語は入れない)/
  flow(${LANG_LABEL[myLang]}で電報体。決定事項と未解決論点を優先し、時系列の流れを2〜4文で)。
  名前・用語は原語のまま。previous_stateを引き継ぎ、新情報で更新せよ」
- 応答は `parseJsonLoose`(llm.tsの既存関数)→`normalizeMeetingState`。`null`なら**旧状態を維持**。
  例外・不正JSONも同様(受入テストが機械判定)。
- 有効な状態が得られたら `store.setMeetingState(state)`。

### 4.5 listen.ts 配線

- `this.meetingStateExtractor` を LiveMinutesGenerator と**同じ2箇所**(listen.ts:167付近と:361付近)で
  同じ`minutesLlm`/`this.llm`から作る(llmが無ければnull)。
- `scheduleLiveMinutes`のtimeout内、`generator.update(...)`成功後に
  `await this.meetingStateExtractor?.update(this.langs.myLang)` を実行(liveBusy区間内=積み上げ防止、
  threadGenerationチェックは既存パターンに従う)。抽出失敗はminutesの成功表示に影響させない。

### 4.6 debugServer `GET /context`

- 既存のS9スタイルで読み取り専用の `GET /context` を追加:
  `{ estTokens: number, context: string, meetingState: MeetingState | null }`
  (contextは`store.promptContext()`の実物)。JIDO_E2E=1のときだけ開く既存挙動に乗る。
- `debugServer.ts:14`の`getStore()`型を必要最小限で拡張。

## 5. 受け入れ条件

- [ ] `npx vitest run tests/meetingState.test.ts` が**テスト無変更で**全緑(現在red)
- [ ] `npm test` 全緑 / `npm run typecheck` 緑 / `npm run check:docs` 緑
- [ ] `tests/debugServer.test.ts`に `/context` の最低1テスト(estTokensが数値・contextが文字列)
- [ ] 翻訳レーンから抽出をawaitする経路が存在しない(listen.tsの変更がscheduleLiveMinutes内に閉じている)
- [ ] E2E 2種(本線+seq)はPM側で受け入れ実行する(あなたは実行しない)
- [ ] git commit / push はしない(PMがレビュー後に行う)

## 6. やらないこと

- 抽出用語の訳語束縛(「訳語はこれに従う」への合流)— 品質検証後にT81後続で判断
- 過去会議蒸留(R13バッチ側)との統合 / 設定UI / 抽出のON/OFF設定
- LiveMinutesのプロンプト・スキーマ変更

## 7. 証跡・rollback

変更ファイル一覧・受入条件ごとの充足・`npm test`/`typecheck`末尾をPMへ報告。
rollback: listen.tsの2配線とContextStoreのセクション1つを外せばT80状態へ戻る(新規2ファイルは独立)。
