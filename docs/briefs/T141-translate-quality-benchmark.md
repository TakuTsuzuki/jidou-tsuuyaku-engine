# T141 — 字幕翻訳のベンチマーク: Apple Translation(端末内) vs OpenAI LLM

> **役割**: 「差が小さければ字幕翻訳はApple MTにする」(owner 2026-09-12)の判定材料を作る。
> 対象=Core 12の22方向(ja→11、en→11)。harness=`npm run bench:translate`(`scripts/bench-translate-quality.ts`)。
> **実行はowner**(`OPENAI_API_KEY` が要る。engineはキーを保持・出力しない)。Apple側は事前にSettings > 言語で対象pairを導入(installed)しておく。未導入のpairはskipとして記録される。

## 何を測るか

- 遅延: first delta(最初の訳語まで)と final(全文まで)のp50。字幕の体感はfirst deltaが支配する
- 品質: 同一原文(数値・否定・固有名詞・日付を含む会議文12文×2言語)に対するblind pairwise判定(A/Bをランダム化してLLM判定: adequacy/fluency 1〜5、誤り列挙、preference)
- 既知の偏り: OpenAIの判定器はOpenAIの訳を好む可能性がある。summary.mdの`human`列はbilingual reviewerが上書きするために空けてある。判定モデルは`--judge`で変えられる(別ベンダーが使えるならそちらを推奨)

## 判定規則(事前に決めておく)

- 「差が小さい」=adequacy平均差≤0.3かつopenai winsがapple winsの2倍未満、かつ数値・否定・固有名詞の誤りがAppleで有意に多くない、を全方向で満たす → 字幕翻訳=Apple MT(T1/T2の19言語)
- 一部方向だけ劣る → その方向だけGPT(言語×処理系の表に行として書く。edition差は無い)
- 結果はrunlog(`docs/runlogs/RUNLOG-TRANSLATE-BENCH-<date>.md`)に要約し、[LANGUAGE-COVERAGE](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md) §4へリンクする

## 関連

仕様=S68/S69(予定)、CORE-5(zh含む非既定ペアを含む=ja→zh-Hansは対象)、CORE-8(実データの証拠なしに完了しない)、T140(BoostのSTT/翻訳の規則)。
