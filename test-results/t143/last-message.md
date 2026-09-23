`c8c3480` にコミット済み。pushなし、作業ツリーcleanです。

- 変更: 仕様2文書、価格JSON・parser・共通selector、プラン／メーターUI、preview IPC、10言語、テスト・キャプチャ。全ファイル一覧と受け入れ詳細は [acceptance.json](/Users/taku/自動通訳くん/engine/.worktrees/t143/test-results/design-lint/acceptance.json)。
- S71-1: `pricingPresentation.test.ts`「モデルは正本のデータ」
- S71-2: `pricingModel.test.ts`「単一selector」
- S71-3: `billingSurface.test.tsx`「縦radio3行・launch gated」
- S71-4: 同「未計測は上限のみ・計測済みは2.1/4.5」
- S71-5: `tipNudge.test.ts`「おねだり資格の入口」
- S71-6: `flexiblePricing.test.ts`「小数の端末内月次上限」
- 関連105テスト・typecheck通過。`lint:design` 3件通過・違反0。両edition／12言語／1280・320幅／200%／明暗を確認。
- captures: `test-results/design-lint/`。doorsの5画面は対象部分の画素一致。ヘッダーE2Eは2件通過。
- 全体: **2908通過・5失敗・9skip**。失敗は `acousticEcho` 2件、`packaging` 2件、`speakerReleaseAssets` 1件。いずれもvendor／モデル資産不在。
- `check:docs`: 変更外のroot／server参照・metadata等 **24件**で未通過。
- CORE-0: 価格の全consumer、扉Bの両入口、両editionのメーター、おねだりの入口／表示、preview境界を確認。関連APは78・79。
- 文言提案なし。月次計測・停止は指定どおりT144に留保。