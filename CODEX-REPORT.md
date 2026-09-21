# T148 CODEX REPORT

## ① 変更ファイル
- `docs/SPECS.md`
- `src/shared/types.ts`
- `src/main/settings.ts`
- `src/main/calendarSync.ts`
- `scripts/calendar-apple.swift`
- `tests/calendarSync.test.ts`
- `tests/settingsStore.test.ts`

## ② 追加・改定仕様
- `S74-2(v3)`: 利用者選択→専用ID実在確認→作り直し保存の3段規則、新規作成色 `#2AA7A0`。

## ③ 検査
- RED: 対象2ファイル35件中5件失敗を確認。
- `npx vitest run tests/calendarSync.test.ts tests/settingsStore.test.ts tests/specsTestColumn.test.ts`: 38/38 PASS。
- `npm run typecheck`: PASS。
- `node scripts/build-native-calendar-apple.mjs`: PASS。
- `vendor/bin/calendar-apple status`: PASS (`notDetermined`)。許可要求・実カレンダー操作なし。
- `npm test`: 3214 PASS / 21 FAIL / 67 SKIP。sandboxのSwift cache書込・socket/listen・OS shortcut制限と既存packaging検査で失敗。
- `npm run check:docs`: worktree既知の23リンク違反とpricing checker欠落でFAIL。追加リンクなし。

## ④ 未解決・要確認
- PM/owner実機: 専用カレンダー削除後の停止で復活し、新規作成時だけ青緑色になること。
- CORE-0列挙: `ensureAppCalendar` の3呼出元は共通関数経由のため追加修正不要。

## ⑤ PM への質問
- なし。
