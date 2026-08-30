# T134 — 破棄済みwindow生send排除+main最終防衛線(J-6)

## 背景(監査所見J-6)

`src/main/ipcSend.ts` は「破棄済みwindowへのsendがmainの未捕捉例外→Electronエラーダイアログで
アプリ全死」という実地事故を記録してガード付き `sendToWindow` を用意しているのに、
`src/main/index.ts` の5箇所(192, 206, 494, 862, 870)が生の `cockpit?.webContents.send` の
まま残っている(CORE-0未完)。しかも `cockpit` は 'closed' イベントでnull化されないため
`?.` では破棄後アクセスを防げない。発火源はすべて非同期コールバック(relay/billingイベント、
言語設定購読、通知クリック)。さらにmainプロセスには uncaughtException / unhandledRejection の
最終防衛線が無く、将来の任意の未捕捉例外が即ダイアログ全死になる構造が残っている。

## 対象ファイル(これ以外の変更禁止)

- `src/main/index.ts`
- `src/main/ipcSend.ts`(必要な範囲)
- テスト(`tests/` 配下)

## 関連CORE / AP / 仕様

- CORE-0(自作ガードの適用漏れ=インスタンス残り)
- ipcSend.ts冒頭に記録された実地事故(この修正で同クラスを閉じる)

## 実装要求(最小形)

1. index.ts の生send 5箇所(192, 206, 494, 862, 870。通知クリックの
   `cockpit?.isMinimized()` 等、破棄後に投げ得る同型があれば同時に)を `sendToWindow`
   またはguard付きアクセスへ置換する。
2. `cockpit` を 'closed' でnull化する(既存のrevoke処理 index.ts:319-321 と整合させる)。
3. last-resortハンドラを1組追加: `process.on('uncaughtException')` /
   `process.on('unhandledRejection')` で「console.errorへ記録して継続」(ダイアログ全死の回避)。
   終了処理中の例外で無限ループしないこと。**握り潰し拡大はしない**: 既存のcatch構造は変えず、
   本ハンドラはあくまで最後の網。
4. macOSのwindow-all-closed→quit挙動(index.ts:1332)は変更しない。

## 受け入れ条件(TDD)

1. unit(ソース検査テスト可): `src/main/index.ts` に `webContents.send` の直接呼び出しが
   残っていないことを機械検査で固定(既存のhelperProcesses.test.ts流の突合方式に倣う)
2. unit: sendToWindow(または置換後のガード)が destroyed window で例外を出さない
   (既存テストがあれば拡張)
3. unit: last-resortハンドラが登録されること(登録関数を切り出してテスト)
4. `npm run typecheck` / `npm test` 全緑(worktree既知環境失敗3件を除く)
5. コミットは対象ファイルのみ明示add。push禁止。docs変更禁止
