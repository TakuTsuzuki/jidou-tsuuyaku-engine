# T148 — 専用カレンダーの作り直しと専用色(P1 の後続 2 点)

> **役割**: [runlog §4](../runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md) の後続 2 点の実装指示書。owner 2026-09-21「残りはあなたがやって PR まで」。
> 設計の正は [MINUTES-STUDIO §4(v2)](../design/MINUTES-STUDIO-2026-09-21.md)。関連 CORE: CORE-0b(前提を書く)、CORE-5。関連 AP: AP-106。

## 事実の分離(これが正)

`settings.calendarTargetId` は「利用者が選んだ書き込み先」(null = アプリ専用カレンダーを使う)。**アプリが作った専用カレンダーの ID は別の事実**なので `settings.appCalendarId: string | null` に持つ。
`ensureAppCalendar(run, settings)` の規則:
1. `calendarTargetId` があればそれを返す(利用者の選択。無効なら `calendar_unavailable` のまま通知 1 行。勝手に別へ落とさない)。
2. 無ければ `appCalendarId` を `calendars` 一覧で実在・書き込み可能か確かめて返す。
3. 実在しなければ `create-calendar` で作り直し、`appCalendarId` を保存して返す(利用者が専用カレンダーを消しても次の停止で復活する)。
既存の予定は保存済み `{eventId, calendarId}` にあり、作り直しの影響を受けない(消したカレンダーの予定は消えている。それは利用者の意思)。

## 専用色

`create-calendar` は EventKit の `EKCalendar.cgColor` に固定色(青緑 `#2AA7A0` 相当。owner: 自分の予定と混ざって見えないように)を設定する。既存の専用カレンダーの色は変えない(利用者が変えた可能性)。helper の `create-calendar` 入力に `colorHex`(任意)を足し、TS 側の定数 `APP_CALENDAR_COLOR_HEX` から渡す。

## 対象

`src/shared/types.ts`(`appCalendarId`、DEFAULT、KEY_PRESENCE)、`src/main/settings.ts`(patch 検証)、`src/main/calendarSync.ts`(`ensureAppCalendar` の 3 段規則、`listCalendars` の再利用)、`scripts/calendar-apple.swift`(`create-calendar` の `colorHex`)、`src/main/listen.ts` / `src/main/minutesConfirm.ts` / `src/main/history.ts` の呼び出し(引数は変えない想定)、SettingsModal の「自動通訳くん(自動作成)」表示はそのまま。
テスト: `tests/calendarSync.test.ts`(3 段規則の表駆動: target あり / app あり実在 / app あり消失→作り直し保存 / 何も無し→作成)、`tests/settingsStore.test.ts`(patch)、SPECS S74-2 を v3(規則 3 段と色)へ。helper 再ビルドと `status` 実行のみ(実カレンダー操作はしない)。

## 完了条件

`npm test` / `npm run typecheck` / 対象 SPECS 行。実機(専用カレンダーを Calendar.app で消してから停止→復活)は PM が配布ビルドで行う。
