# T146 — 議事録スタジオ P1: 確定シートとカレンダー(暫定→確定)、deep link、有料境界

> **役割**: owner 裁定(2026-09-21)を受けた [MINUTES-STUDIO](../design/MINUTES-STUDIO-2026-09-21.md) の第 1 段の実装指示書。
> 設計の正は同文書、既存挙動の正は [SPECS S73](../SPECS.md)(v2: 停止時は暫定版、題名の自動借用なし)。
> 関連 CORE: CORE-7(typed state と単一 selector を先に作る)、CORE-0b(前提を書く)、CORE-5(zh 含む非既定ペアのテスト)。
> 関連 AP: AP-94(公開した側が終端を持つ。確定中の失敗は editing へ戻す)、AP-105(議事録の未完了は事実として扱う)。

## 目的(利用者が得るもの)

停止で暫定の予定が入り(実装済み)、エディタ相当の最小画面から**「確定」→ 既存予定に紐付ける / 新しい予定にする / 紐付けない**を選ぶと、
同じ予定が確定版(題名・出席者)へ更新され、以後 Calendar.app と Google Calendar のどちらからも一押しでこのアプリのそのノートが開く。
エディタの注釈(話者・タグ)は P2。P1 の「エディタ」は閲覧モード(S26-4)に確定ボタンと右レール(出席者・紐付け状態)を足した最小形。

## Packet 1 — 状態機械と構造化議事録の永続化

- 対象: `src/shared/minutesRecord.ts`(新設: `NoteRecordState = generated|editing|confirming|confirmed|linked`、遷移純関数、`revision`)、
  `src/main/minutesStore.ts`(新設: `sessions/<stamp>/minutes.json` を tmp+rename)、`src/main/pipeline/minutes/DetailedMinutesGenerator.ts`(構造化結果を返す口を足す。既存の Markdown 描画は変えない)、
  `src/main/listen.ts` `saveAutomaticMinutes`(minutes.md と同時に minutes.json を書く)。
- 前提: 構造化議事録(sections/actions/decisions/questions/participants + evidenceIds)は今はメモリ上にしか無い。
- 受け入れ: 遷移表テスト(不正遷移は no-op)/ minutes.json の往復 / 既存 `minutesGeneratorEvidence` 系テストが緑 / S72-3 の再停止で revision が進まない(生成入力ハッシュ同一なら同 revision)。

## Packet 2 — helper の `calendars` と書き込み先の選択

- 対象: `scripts/calendar-apple.swift`(`calendars`: 書き込み可能なカレンダー一覧 `{id,title,source,sourceType}`。`upsert` / `delete` に `calendarId` を受ける。`calendarTitle` は互換で残す)、
  `scripts/build-native-lib.mjs`(behaviorMarkers は据え置き。source SHA が変わるので全 helper 再ビルド)、`src/main/calendarSync.ts`(`listCalendars`、`calendarId` の受け渡し)、
  `src/shared/types.ts` / `src/main/settings.ts`(`calendarTargetId: string | null`。null = アプリ所有カレンダーを作る)、`SettingsModal.tsx`(保存とプライバシー: 書き込み先カレンダーの select)。
- 受け入れ: helper を実機で `calendars` 実行し Google の既存カレンダーが列挙されること / `upsert` が選んだ `calendarId` に書くこと(Google source への書き込み可否は**実機で確かめて runlog に残す**。不可なら既定に落として 1 行通知)/ 設定 patch の検証。

## Packet 3 — 確定シートと確定の効果

- 対象: `src/renderer/src/components/ConfirmSheet.tsx`(新設: 題名、紐付け先 = 重なる既存予定(候補は `listOverlappingEvents`、並びは `pickMatchingEvent` の重なり順)/ 新しい予定 / 紐付けない、書き込み先カレンダー)、
  閲覧モードに「確定」ボタンと右レール(紐付け状態)、`src/shared/ipc.ts`(`minutes:confirm` / `calendar:candidates` / `calendar:calendars`)、`src/preload/index.ts`、`src/main/runtime/UiIpcRegistry.ts`、
  `src/main/calendarSync.ts`(`syncMeetingNoteToCalendar` を `state:'confirmed'` + `linkedTitle` で呼ぶ。出席者をメモ先頭に)、`history-meta` に `linkedEvent{eventId,title,calendar}`。
- 規則: 既存予定は読むだけ(F2)。確定の失敗は editing へ戻し 1 行通知(AP-94)。「紐付けない」は confirmed(予定は暫定版のまま更新せず、題名の「(未確定)」だけ外す)。
- 受け入れ: 確定の 3 経路の表駆動テスト / IPC oracle 更新(`uiIpcRegistry.test.ts`)/ 実画面: 幅 320〜1280・zoom 200%・dark/light・keyboard・ar(RTL)・Personal/Commercial。

## Packet 4 — deep link(`jido://` + loopback)

- 対象: `src/main/noteOpener.ts`(新設: `app.setAsDefaultProtocolClient('jido')`、`open-url` → `note/<meetingId>` をビューアーで開く。loopback HTTP は `127.0.0.1` 固定ポートで `GET /note/<uuid>` のみ受理し、`jido://` へのリダイレクト HTML を返す。内容は返さない)、
  `src/main/helperProcesses.ts`(宣言表に載せる。ownership=`single`、exempt 理由)、`src/shared/calendarEntry.ts`(メモ先頭にリンク 3 本: `jido://`、`http://127.0.0.1:<port>/note/<id>`、`file://`。URL 欄は `jido://`)、
  `package.json` `build.mac`(`protocols`)。
- 境界: meetingId は UUID 形式だけ受理。未知 ID は無視。loopback 以外・GET 以外は 404。
- 受け入れ: URL 解析の純関数テスト(不正・パストラバーサル・非 UUID)/ loopback のリクエスト検査テスト / 実機: Calendar.app の URL、Google Calendar(web)の説明欄リンクの両方からノートが開く。

## Packet 5 — 有料境界

- 対象: `src/shared/entitlements.ts`(新設: `minutesStudioEnabled(paidFacts, edition)`。暫定 = 月額パワーアップ `monthlyActive`。Commercial は plan から導く)、renderer の入口(確定ボタン・右レール・deep link 受け口の表示)、main の IPC(`minutes:confirm` / `calendar:*` は entitlement なしで拒否。renderer が渡す fact を信頼する = 端末内機能で損失は有界)。
- 無料に残す: 停止時の自動保存と暫定予定の書き込み(S73)、現行の閲覧モード、書き出し。
- 受け入れ: 純関数テスト(Personal 月額あり/なし、Commercial plan 別)/ 未課金で確定ボタンが「パワーアップで使える」導線になること(文言は 12 言語 catalog)。root pricing-policy の改版は owner(Q8 暫定)。

## 仕様行(実装開始時に SPECS へ S74 として追加する。テスト列は実在ファイルを指す)

- S74-1 状態機械と revision(Packet 1)/ S74-2 書き込み先カレンダー(Packet 2)/ S74-3 確定シートの 3 経路と失敗の終端(Packet 3)/ S74-4 deep link の受理境界(Packet 4)/ S74-5 有料境界(Packet 5)。

## 完了条件

`npm test` / `npm run typecheck` / `npm run check:docs` / helper 全再ビルド(`scripts/build-required-native-helpers.mjs`)/ 実機: Calendar.app と Google Calendar からの open、Google 既存カレンダーへの書き込み可否の runlog。
SPECS S74 と S73(v2)の整合、HANDOVER の現在地更新、root USER-JOURNEYS への J-11 追加は完了時に PM が行う。
