# RUNLOG — 字幕翻訳ベンチ(T141)Apple側の実測(2026-09-12)

- 実行: `npm run bench:translate -- --apple-only --directions ja:en,ja:zh-Hans,en:ja`(owner Mac、macOS 26、Apple Translation導入済みpairのみ)
- 結果: 36件(12文×3方向)エラー0。first delta p50 = ja→en 42ms / ja→zh-Hans 46ms / en→ja 51ms(非streamingなのでfinalと同値。初回のみ208msの起動込み)
- 品質判定(OpenAI側とblind pairwise)は**未実施**: `OPENAI_API_KEY` がowner環境にしか無い。ownerが `OPENAI_API_KEY=... npm run bench:translate` を実行すると同じディレクトリに `summary.md` が出る
- 生データ: `test-results/bench-translate/2026-09-12T11-59-17-301Z/results.json`(原文と訳文のみ。キー・秘密は無い)
- 判定規則と次の手順: [T141](../briefs/T141-translate-quality-benchmark.md)。結論は [LANGUAGE-COVERAGE](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md) §4へ
