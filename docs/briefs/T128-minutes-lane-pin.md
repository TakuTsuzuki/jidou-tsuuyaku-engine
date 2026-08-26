# T128: 議事録LLMのレーン固定(スレッドリセットでの相乗り防止)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

`refreshProviders()`は議事録用に専用レーン`getLlm('live-minutes', true)`を取得する
(listen.ts:259-264)が、`resetConversationState()`(毎`start()`で実行)は
**字幕レーンの`this.llm`でLiveMinutesGenerator/MeetingStateExtractorを作り直す**(listen.ts:543-545)。

結果、全会議で議事録生成・会議状態抽出が字幕レーンのLLM上で走る。Apple FM縮退時は
字幕翻訳と重い生成(600/400トークン)が**同一llm-appleプロセスで直列化**され、
llm.ts:22-25が明示的に防いだ「翻訳初回トークン0.6秒→19秒」級の既知事故クラス
(consecutive.ts:434-439に実測記録)の再導入になる。「LLMのレーン所属」の正が2箇所にある。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/listen.ts`の`refreshProviders`/`resetConversationState`のLLM保持部**のみ**(setSpeakPhase/強制復帰まわりはT120の領分、変更禁止) |
| テスト | listen系テスト(既存に追記 or 新規) |

## 2. 仕様ID / 関連CORE / 関連AP

S30-13(背景LLMのペース制御)/ S13-1(スレッド初期化)/ S36-2(会議状態抽出=T81)。
CORE-1(レーンは互いをブロックしない——**モード×レーン表の更新が要るかPMへ報告**)/
CORE-0b(resetの意図は「previousを持つ生成器の内部状態破棄」であってレーン変更ではない)。

## 3. 設計指示

1. `refreshProviders`で取得したminutes用LLMをフィールド(例:`this.minutesLlm`)に保持し、
   `resetConversationState`は**そのフィールドから**generatorをnewする(this.llmを使わない)。
2. `refreshProviders`の世代ガード(`providerRefreshGeneration`)との整合を保つ
   (古い世代のminutesLlmで作り直さない)。
3. reset時に「generatorの内部状態(previous)を破棄する」既存意図は維持する。

## 4. 受け入れ条件

- 新規テスト(describeにS30-13/S13-1):
  1. refreshProviders後にresetConversationStateしても、LiveMinutesGeneratorが
     minutesレーンのLLMインスタンスを使い続ける(red→green)
  2. refreshProvidersが未完了(minutesLlm=null)のresetで例外にならない
  3. スレッド初期化で生成器の内部状態が破棄される(非退行)
- `npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にCORE-1モード×レーン表への影響有無と
ANTIPATTERNS追記案(症状: reset経路だけレーンが変わる)を含める。
