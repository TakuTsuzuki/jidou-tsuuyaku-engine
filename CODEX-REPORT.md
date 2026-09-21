# Packet 2 実装報告
1. 変更ファイル
- 仕様/helper: `docs/SPECS.md`, `scripts/calendar-apple.swift`
- main: `src/main/calendarSync.ts`, `src/main/settings.ts`, `src/main/listen.ts`, `src/main/history.ts`, `src/main/runtime/UiIpcRegistry.ts`
- shared/preload/UI: `src/shared/types.ts`, `src/shared/ipc.ts`, `src/preload/index.ts`, `src/renderer/src/components/SettingsModal.tsx`
- 翻訳: `src/shared/locales/{ar,de,es,fr,hi,id,ko,pt-BR,vi,zh-Hans}.json`
- テスト: `tests/calendarSync.test.ts`, `tests/settingsStore.test.ts`, `tests/settingsCalendarTarget.test.tsx`, `tests/uiIpcRegistry.test.ts`
2. 追加仕様: `S74-2`
3. 検査
- `npx vitest run tests/settings*.test.ts tests/settings*.test.tsx tests/calendarSync.test.ts tests/uiCopyCoverage.test.ts tests/uiIpcRegistry.test.ts tests/helperProcesses.test.ts tests/specsTestColumn.test.ts`: 12 files / 86 tests PASS
- `npm run typecheck`: PASS
- `node scripts/build-native-calendar-apple.mjs`: PASS (source SHA `81345cb9…`)
- `vendor/bin/calendar-apple status`: PASS, `authorization=notDetermined` (許可ダイアログなし)
- `npm test`: 316 files / 3144 tests PASS; 13 files / 14 tests FAIL; 67 tests SKIP
- 全体失敗は sandbox の Swift module cache/Unix socket `EPERM`、OS hotkey・署名環境に限定。Packet 2 対象は PASS。
- `npm run check:docs`: worktree 合成ルートの既知 23 件+外部 pricing checker 欠落で FAIL。S74-2 追加リンク警告は 0。
4. 未解決・PM/owner 実機確認事項
- Calendar TCC 許可後の `calendars` 一覧、Google 既存カレンダーへの upsert/delete は未実行。
- Google source が書き込み可能かは実機 runlog で確認が必要。
5. PM への質問
- なし。Packet 3 は `calendarTargetId` を確定シートの既定値に使えます。
