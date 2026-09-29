---
id: engine/calendar-sync
type: design
status: active
tags: [minutes, history, settings, native]
updated: 2026-09-21
---

# 会議ノートを macOS カレンダーへ残す(S73)

> **役割**: owner 企画(2026-09-21)「議事録の検索性が悪い。あの会話はいつ・どこでやったかをカレンダーから辿りたい。
> Google カレンダーか Mac のカレンダーの予定に紐付けて、勝手に議事録を貼っておいてほしい」の設計と、
> 実装した形の記録。挙動の正は [SPECS S73](../SPECS.md#s73-会議ノートを-macos-カレンダーへ残す2026-09-21-owner企画)。
> **更新条件**: 書き込み先・一致規則・本文の決め方・許可の取り方を変えるとき。
> **状態**: active(2026-09-21 実装済み。owner 実機での受け入れ = §7 が残)。
> **位置づけ**: ジャーニー全体([CALENDAR-JOURNEY](CALENDAR-JOURNEY-2026-09-21.md))の P0。owner 方針「勝手に紐付けない」により、
> 題名の借用(D3)は外した(S73-3 v2、2026-09-21)。停止時の書き込みは**暫定版**(題名に「(未確定)」)で、確定シート(MINUTES-STUDIO)が同じ予定を確定版へ更新する。
> **v2(監査後、2026-09-21)**: 書き込み先はアプリ専用カレンダー固定ではなく設定で選ぶ(既定は作成して ID 保存)。予定の識別はカレンダー ID + 予定 ID(題名一致は使わない)。リンクは `jido://` + loopback + file。本文の現行仕様は [SPECS S73(v3)/S74](../SPECS.md) と [MINUTES-STUDIO §3/§4/§6](MINUTES-STUDIO-2026-09-21.md) が正で、本書 §2〜§4 は最小形の設計記録。

## 0. 一文で

停止のたびに確定する議事録を、**アプリ所有の「自動通訳くん」カレンダー**の予定 1 件(会議の時間帯・題名・議事録本文・ファイルへのリンク)として
EventKit 経由で書き、Calendar.app / iPhone の検索で「その会話」へ辿り着けるようにする。既存の予定は読むだけで、決して書き換えない。

## 1. 流れ

```
Listen 停止(S72-3)
  └─ saveAutomaticMinutes … minutes.md を書く(既存)
       └─ syncNoteToCalendar(設定 calendarSync=ON のときだけ。停止処理を待たせない)
            ├─ calendar-apple overlapping {startMs,endMs}   … 会議の時間帯に重なる他カレンダーの予定を読む
            ├─ buildCalendarEntry(純関数, @shared/calendarEntry)
            │     題名 = 「📝 」+ (最も重なる既存予定の題名 | 履歴の表示名)
            │     時間帯 = ノート開始 t0WallMs 〜 この停止(最小 1 分)
            │     メモ = 見出し + 議事録本文(上限 8,000 文字) + minutes.md のパス
            │     URL  = file://…/sessions/<stamp>/minutes.md
            ├─ calendar-apple upsert {eventId(履歴メタに保存済みなら), …}
            │     「自動通訳くん」カレンダーが無ければ作る(既定 source → iCloud → ローカルの順)
            │     eventId がそのカレンダーの予定を指すときだけ更新、それ以外は新規
            └─ history-meta.json sessions[stamp].calendarEventId に予定 ID を保存
履歴から会議を削除(S35-1) → 保存済み予定 ID があれば calendar-apple delete(best-effort)
```

## 2. 決定と前提(CORE-0b。前提が消えたら再検討する)

| # | 決定 | 前提 |
|---|---|---|
| D1 | **EventKit を Swift helper(`scripts/calendar-apple.swift`)から使う**。Google Calendar API・AppleScript は持たない | macOS にアカウント登録済みの Google / iCloud / Exchange は EventKit から同じに見える。直結 API は OAuth クライアント・トークン保管・同期の 3 概念を足す。AppleScript は Calendar.app の起動と Automation 権限に依存し遅い |
| D2 | **既存の予定を編集しない。アプリ所有カレンダーに併記の予定を作る** | 招待された予定の変更(メモ・URL)は主催者・他参加者へ同期し得る = 秘密漏洩の上限が書けない(PRINCIPLES「上限のない損失は構造で塞ぐ」)。併記なら一致判定の誤りも題名の取り違えに有界 |
| D3 | 一致した既存予定からは**題名だけ**借りる(重なりが短い方の 1/2 以上、終日予定は除外、最大重なりを採用) | 検索で元の予定と並ぶ・題名で探せる。時間帯は実際の録音区間(t0WallMs〜停止)を正とし、予定の時刻へは寄せない |
| D4 | メモ本文に議事録を入れる(上限 8,000 文字、超過は省略注記+ファイル参照) | Calendar.app の検索はメモ本文にも一致する(§7 で実機確認)。上限は同期先(iCloud/Google)の制限より十分小さく、表示が壊れない大きさ |
| D5 | 予定 ID は `history-meta.json` の session エントリに持つ(表示名・フォルダと同じ場所) | 予定 ID は会話の事実(segments.jsonl)ではなく表示・連携のメタ。meeting.json は 1 回書き(S35-1)なので触らない |
| D6 | ~~設定は既定 OFF~~ **2026-09-23 owner 裁定で既定 ON へ変更**(現行は [SPECS S73-6](../SPECS.md) v3、[R28-3](../REQUIREMENTS.md))。当初案: ON の操作に OS の許可要求を紐づけ、拒否なら OFF のまま案内だけ出す | 端末外(iCloud/Google)へ議事録が同期される選択は明示 opt-in。停止時に初めて許可ダイアログが出る驚きを避ける。カレンダーの選択 UI は置かない(概念を増やさない。要望が出たら足す) |
| D7 | 失敗は停止処理を待たせず、既存の「議事録の自動保存に失敗」と同じ 1 行通知に有界化する | カレンダーは派生物。会議・保存・履歴の経路を巻き込まない(CORE-1 の精神。ただし音声レーンではないのでモード×レーン表の対象外) |
| D8 | 過去会議の一括同期(移行バッチ)は作らない | S31-4 の自動命名移行と同じ教訓: 起動のたびに全履歴へ外部効果を出す常設バッチは求められていない。必要なら履歴のコンテキストメニューに「カレンダーへ送る」を足す([OPEN]) |

## 3. helper の契約(`scripts/calendar-apple.swift` → `vendor/bin/calendar-apple`)

1 コマンド = 1 短命プロセス(S33-2 の instance)。入力は stdin の JSON 1 個、出力は stdout の JSON 1 行。失敗は `{"error":code,"message"}` + exit 1。

| コマンド | 入力 | 出力 |
|---|---|---|
| `status` | — | `{"authorization":"fullAccess"\|"writeOnly"\|"denied"\|"restricted"\|"notDetermined"}` |
| `request-access` | — | `{"granted":bool,"authorization"}`(notDetermined のときだけ OS ダイアログ) |
| `overlapping` | `{startMs,endMs,excludeCalendarTitle}` | `{"events":[{title,startMs,endMs,calendar,allDay}]}` |
| `upsert` | `{eventId\|null,calendarTitle,title,startMs,endMs,notes,url\|null}` | `{"eventId","calendar","created":bool}` |
| `delete` | `{eventId,calendarTitle}` | `{"deleted":bool}` |

不変条件: `upsert`/`delete` が触る予定は `calendarTitle` のカレンダーにあるものだけ。他カレンダーの予定 ID を渡されても書かない。
`embeddedInfoPlist` に `NSCalendarsFullAccessUsageDescription` を持つ(stt-apple と同じ方式。開発起動でも許可ダイアログが出る)。
配布 app の Info.plist にも同じ key を `package.json build.mac.extendInfo` で載せる。系譜は `NATIVE_HELPERS`(build-native-lib.mjs)で管理し、
`check-required-native-helpers` の対象になる。**`build-native-lib.mjs` を変えたので既存 11 helper の系譜 manifest(`buildLibSha256`)は全て stale になる**。
配布 build は `scripts/build-required-native-helpers.mjs` が署名前に全 helper を作り直すので手順は変わらないが、開発ツリーでは同スクリプトを 1 回流す(本 branch の worktree では実施済み)。

## 4. 変更箇所

| 層 | ファイル | 内容 |
|---|---|---|
| 方針(純関数) | `src/shared/calendarEntry.ts` | 時間帯の整形、一致予定の選択、題名、メモ本文、file URL |
| 実行 | `src/main/calendarSync.ts` | helper 呼び出し(swiftc リビルド含む)、upsert、削除、許可要求 |
| 停止フック | `src/main/listen.ts` `saveAutomaticMinutes` → `syncNoteToCalendar` | minutes.md 書き込み後に非同期で実行。ノートの時間帯は停止時点で固定 |
| 履歴メタ | `src/shared/history.ts` / `src/main/history.ts` | `calendarEventId`、`historyDisplayTitle`、削除時の予定片付け |
| 設定 | `src/shared/types.ts` / `src/main/settings.ts` / `SettingsModal.tsx` | `calendarSync`(当初は既定 OFF、現行は既定 ON=S73-6 v3)。「保存とプライバシー」節のトグル+拒否時の案内 |
| IPC | `src/shared/ipc.ts` / `src/preload/index.ts` / `UiIpcRegistry.ts` | `calendar:request-access`、`settings:open-privacy` に `calendars` pane |
| native | `scripts/calendar-apple.swift` / `scripts/build-native-calendar-apple.mjs` / `build-native-lib.mjs` | helper と系譜 |
| 配布 | `package.json` extendInfo | `NSCalendarsFullAccessUsageDescription` |
| 文言 | `src/shared/locales/*.json` | 10 言語分 |

## 5. 検査

- `tests/calendarEntry.test.ts` — 時間帯・一致・題名・本文の切り詰め(サロゲート)・file URL・history-meta。zh-Hans を含む(CORE-5)
- `tests/calendarSync.test.ts` — upsert の呼び順と保存、再停止の同一予定更新、読み取り失敗の有界化(access_denied だけ伝播)、ID 欠落、許可結果の型畳み、削除、設定 patch
- 既存(更新): `helperProcesses.test.ts`(宣言表の完全性)、`uiCopyCoverage.test.ts`(10 言語の文言)、`settingsStore.test.ts`、`uiIpcRegistry.test.ts`(登録 channel の oracle に `CALENDAR_REQUEST_ACCESS`)、`packaging.test.ts`(P23 の系譜 helper 一覧に `calendar-apple`)、`specsTestColumn.test.ts`(S73 行)

## 6. 省いたもの(足す前に省いた場合の最悪を問うた結果)

- Google Calendar API 直結(D1)。macOS にアカウント未登録の利用者が出たら再検討。
- 既存予定へのインライン編集(D2)。安全に閉じられる案が出るまで作らない。
- 書き込み先カレンダーの選択・複数カレンダー(D6)。
- 過去会議の一括同期(D8)。
- アプリ内から予定を開く URL scheme。file:// で minutes.md を開く経路で足りる(履歴の閲覧はアプリ内が主)。

## 7. owner 実機での受け入れ手順([OPEN]。engine 側の実装・単体検査は完了)

1. `npm run dev` → 設定 > 保存とプライバシー > 「会議をカレンダーに残す」を ON → macOS の許可ダイアログで「フルアクセスを許可」。
2. 会議を 1 分以上 Listen → 停止。Calendar.app に「自動通訳くん」カレンダーと `📝 <題名>` の予定が出る。メモに議事録、URL に minutes.md。
3. 同じノートを再開 → 停止(S72)。予定が増えず、終了時刻とメモが更新される。
4. 同じ時間帯に既存の予定(例: Google の「週次同期」)があるとき、題名がその予定から借りられ、既存予定は変更されていない。
5. Calendar.app の検索欄に議事録の中の語を入れて、その予定が出る(D4 の前提確認)。
6. 履歴から会議を削除 → 予定も消える。
7. 許可を拒否した場合: トグルは OFF のまま、案内と「権限設定を開く…」が出る。停止時に通知が 1 行出るだけで保存・履歴は影響を受けない。
