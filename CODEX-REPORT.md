# Packet 4 完了報告
1. 変更ファイル
- 仕様/配布: `docs/SPECS.md`, `package.json`
- deep link: `src/shared/noteLink.ts`, `src/main/noteOpener.ts`, `src/main/config.ts`
- カレンダー: `src/shared/calendarEntry.ts`, `src/main/calendarSync.ts`, `src/main/listen.ts`
- 履歴表示: `src/main/history.ts`, `src/main/index.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/App.tsx`
- 文言: `src/shared/locales/{ar,de,es,fr,hi,id,ko,pt-BR,vi,zh-Hans}.json`
- テスト: `tests/noteLink.test.ts`, `tests/noteOpener.test.ts`, `tests/calendarEntry.test.ts`, `tests/calendarSync.test.ts`, `tests/historyMain.test.ts`
2. 追加した SPECS 行 ID
- `S74-4`(併せて旧 `S73-4` を v2 に整合)
3. 実行した検査
- `npx vitest run` 対象検査: 8 files / 81 passed、堅牢化追加後 9 files / 86 passed
- `npx vitest run tests/noteOpener.test.ts`: 5 passed(loopback listen のため sandbox 外)
- `npm run typecheck`: PASS
- `npm test`: 331 files / 3234 passed / 7 skipped
- `npm run check:docs`: FAIL(worktree既知23リンク + worktree外 pricing checker不在)。`specsTestColumn.test.ts` は PASS、追加リンク警告なし
4. 未解決・要確認
- PM/owner実機: protocol 登録/TCC、Calendar.app の `jido://`、Google Calendar(web) の loopback リンクから該当 stamp が開くこと
- 固定ポート 47831 使用中は warn のみで起動継続。実機の競合プロセスでは未確認
5. PM への質問
- なし。Packet 4 外のファイルへの追加要望なし
