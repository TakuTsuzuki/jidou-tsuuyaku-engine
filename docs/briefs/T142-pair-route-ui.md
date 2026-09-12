# T142 — どの言語ペアがBoostになるかを、一目で分かる高品質なUIで明記する

> **役割**: owner裁定(2026-09-12)「ペアごとにベンチで最適な構成を選び、Boostになるペアはちゃんと明記する。分かりやすく高品質に」の実装指示書。
> 型と単一selector([S69-1](../SPECS.md): `src/shared/pairRoute.ts`)は着地済み。本書はUI配線と、判定データの流し込み。
> 制約: [LANGUAGE-SETTINGS-V2 §7](../../../docs/product/LANGUAGE-SETTINGS-V2.md)(native select 2つ、capability matrix禁止、12言語以下で検索なし)、CORE-7(一画面一目的・一文一action・段階開示)、PRINCIPLES CORE-1(edition差なし)。

## 設計の原則(Jobs基準の「明記」とは何か)

1. **言葉は3種類だけ**: 「このMacの中だけで動く」「Boostで聞き取り強化」「Boostで利用」。providerの名前(Apple / Whisper / OpenAI)は出さない。表・マトリクス・脚注を作らない。
2. **選ぶ場所で分かる**: selectのoption末尾に接尾辞(`pairRoutePresentation.optionSuffix`)。Boost必須の言語は選べる(グレーアウトでなく選択可)が、選んだ瞬間に下の一文が「この言語はBoostで使えます」に変わり、Boostボタンが次の一手になる。**選べない状態を作らない**(選んで理由を知る方が、灰色で理由が分からないより良い)。
3. **一文は状態から自動で出る**: `pairRoutePresentation(route, uiLanguage).sentence` を Settings > 言語 のpair直下と、Headerの相手言語select直下(表示中のみ)に置く。文言生成器は他に持たない。
4. **Boostの説明側にも同じ事実**: Boostの入場ボタン近くの一文(S66-1 `boostAvailability`)に、現在のペアが `boost_enhances_speech` なら「この言語の聞き取りがより正確になります」、`boost_required` なら「この言語はBoostで使えます」を、既存の理由文と同じselectorから足す。

## Packet 1 — 判定データの流し込み(前提: T141の結果)

- 対象: root `docs/contracts/language-target-catalog.seed.json`(pair×path×modeのstatus。T141で「端末内で十分」と出たペアは `local` を `release_available`、劣るペアは `suspended`)、root `scripts/generate-language-catalog.mjs`(言語ごとの `apple_speech_supported` を [LANGUAGE-COVERAGE](../../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md) の実測から載せる)、engine `src/shared/generated/languageCapabilities.ts`(再生成)
- 受け入れ: 生成物のdiffがT141の判定表と一致 / `serverContractParity` と `languageProfile` のテストが緑

## Packet 2 — UI配線

- 対象: `src/renderer/src/components/language/HeaderLanguageControls.tsx`(option接尾辞を `(現在利用できません)` から `pairRoutePresentation` へ)、`SettingsLanguageEditor.tsx`(readiness文の下に route の一文。`unsupported` の既存文「クラウドを使用してください」は route 文に統合)、`src/shared/processingState.ts` / `boostAvailability`(Boost側の一文)、`src/main/language/LanguageController.ts`(`PairRouteFacts` の供給: catalogの局所pair status + Apple speech支持 + cloud pair status)
- 受け入れ: 4状態×全UI言語のsnapshot(`headerPerformanceMode` / `settingsLanguageEditor` 系テスト) / 幅320〜1280・zoom 200%・dark/light・keyboard・RTL(ar)の実画面 / Personal・Commercialで同一表示 / `legalCopyViolations` 0

## 完了条件

`npm test` / `npm run typecheck` / `npm run check:docs` / 実画面検査。SPECS S69 に配線行を追加し、AP追記は完了時にPMが行う。
