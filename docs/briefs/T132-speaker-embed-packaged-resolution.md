# T132 — speaker-embedヘルパーのパッケージ版モジュール解決(J-3)

## 背景(監査所見J-3、静的解析・高確度)

話者分離ヘルパーは `Resources/scripts/speaker-embed-helper.cjs`(extraResources経由、
`src/main/config.ts:169` 付近で解決)を `ELECTRON_RUN_AS_NODE` 子プロセスとして起動し、
ヘルパー内で `require('sherpa-onnx-node')`(scripts/speaker-embed-helper.cjs:13)する。
パッケージ版では同モジュールが `app.asar/node_modules`(ネイティブ部は `app.asar.unpacked`)に
あり、`Resources/scripts` からのNode解決パスでは到達できない。結果、helperが ready にならず
`EmbedClient.disable()` → 全発話が話者「S?」へ**無言デグレード**し、同梱71MBのspeakerモデルが
無意味化する。開発ツリーでは engine/node_modules に解決できるため隠蔽される。

## 対象ファイル(これ以外の変更禁止)

- `src/main/pipeline/diarize/embedClient.ts`
- `src/main/config.ts`(パス解決)
- `scripts/speaker-embed-helper.cjs`
- 新規/既存テスト(`tests/` 配下)

## 関連CORE / AP / 仕様

- CORE-0(T130と同クラス: 「配布レイアウトでの実行時解決」を開発機レイアウトで検証しない罠)
- 話者分離仕様(SPECS該当節)。挙動仕様自体は変えない

## 実装要求

1. ヘルパー起動時に `sherpa-onnx-node` の解決起点を明示的に渡す。推奨:
   `EmbedClient.ensureStarted` のspawn envに `NODE_PATH` を追加し、dev では
   `<appRoot>/node_modules`、packaged では `<Resources>/app.asar/node_modules` を指す
   (ELECTRON_RUN_AS_NODE 子プロセスはasar fsパッチが有効で、ネイティブ .node は
   electron-builder の asarUnpacked へ自動リダイレクトされる)。ヘルパー側は
   `module.paths` 追加や `require.resolve(…, {paths})` 方式でもよいが、**dev/packaged両方で
   同一コードパス**になる形にすること。
2. パス計算は純関数に切り出し、dev/packaged両レイアウトをユニットテストで固定する。
3. ヘルパーが解決失敗した場合のエラーメッセージに解決起点(探索したパス)を含め、
   無言デグレードの診断可能性を上げる(既存の disable() 挙動は維持)。

## 受け入れ条件(TDD)

1. unit: dev/packaged両レイアウトでのNODE_PATH(または解決起点)計算が期待値に固定される
2. unit または `npm run test:listen` 相当: devレイアウトでhelperがreadyになる既存挙動が緑のまま
3. `npm run typecheck` / `npm test` 全緑(worktree既知環境失敗3件を除く)
4. パッケージ版実機での ready 確認はPM(統合側)が実施する。実装はそれを可能にする
   ログ(ready/解決起点をJIDO_DEBUGで観測可能)を含めること
5. コミットは対象ファイルのみ明示add。push禁止。docs変更禁止
