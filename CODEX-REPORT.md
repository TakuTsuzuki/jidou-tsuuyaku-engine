# T147 Packet A 実装報告

1. 変更ファイル
- 仕様/helper: `docs/SPECS.md`, `scripts/calendar-apple.swift`
- shared/preload: `src/shared/{minutesRecord,history,calendarEntry}.ts`, `src/preload/index.ts`
- main: `src/main/{calendarSync,history,listen,minutesConfirm,minutesStore,noteOpener,noteQueue}.ts`, `src/main/runtime/UiIpcRegistry.ts`
- tests: `calendarEntry`, `calendarSync`, `listenSessionBoundary`, `minutesConfirm`, `minutesStore`, `noteOpener`, `t146Audit`; `minutesRecord.test.ts` 削除

2. SPECS
- `S73-1(v3)`, `S73-3(v3)`, `S74-0(v3)`, `S74-1(v2)`, `S74-2(v2)`, `S74-3(v2)`

3. 検査
- `npx vitest run <Packet A 12 files>`: 12 files / 123 tests PASS
- `tests/noteOpener.test.ts`: sandbox の loopback listen EPERM で 7 FAIL（実装起因ではない）
- `npm run typecheck`: Packet B renderer 旧契約の 3 errors のみ
- `npm test`: 326 files PASS, 14 FAIL, 1 skipped; 3199 tests PASS, 23 FAIL, 67 skipped
- 全体 FAIL は sandbox Swift cache/socket EPERM、既存 translate-apple 系譜不一致、実機ショートカット権限
- `npm run check:docs`: 既存 23 リンク + worktree pricing checker 欠落のみ。追加行の警告なし
- helper 再ビルド PASS; `vendor/bin/calendar-apple status` = `notDetermined`

4. 未解決・PM/owner 実機確認
- Packet B で ConfirmSheet/MinutesPanel を新 IPC 契約へ合わせるまで typecheck は失敗する。
- TCC 許可 prompt 無し、Google/iCloud 書込み、停止→確定→再停止→削除は実機未実行。
- 旧 `calendarEventId` の `calendarId=null` 削除は現行 target（null なら専用カレンダー作成）で best-effort。

5. PM への質問
- Packet B 統合後、上記実機マトリクスと typecheck を PM 受け入れで実施してください。
