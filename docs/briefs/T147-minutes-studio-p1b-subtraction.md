# T147 — 議事録スタジオ P1b: 引き算(状態の一本化)と壊れる経路の是正

> **役割**: 2 系統の独立監査([Astra](../audits/T146-ASTRA-AUDIT-2026-09-21.md)、Claude 系別エージェント=本書 §0 に要約)を PM が統合した是正指示書。
> 方針は owner 2026-09-21「足し算でなく引き算。同じことを 2 つの状態で定義しない。SSOT」。設計の正は [MINUTES-STUDIO §3/§4(v2)](../design/MINUTES-STUDIO-2026-09-21.md)。
> 関連 CORE: CORE-0(同じ性質の箇所を全部直す)、CORE-0b、CORE-1(派生物が会議を止めない)、CORE-5、CORE-7(typed state と単一 selector)。関連 AP: AP-94(公開した側が終端を持つ)、AP-26(権限の扱い)。
> 監査の再現テスト(`tests/t146Audit.test.ts`、`tests/t146EntitlementAudit.test.tsx`、`listenSessionBoundary` / `noteOpener` の追加分)は**誤挙動を期待値にしている**。本 packet で期待値を安全な結果へ反転する。

## 0. 統合した所見(両監査の一致点)

| # | 所見 | 出典 |
|---|---|---|
| A | 確定状態が minutes.json の NoteRecord・history-meta の linkedEvent・予定題名「(未確定)」の 3 箇所に散り、再停止で食い違う | 両者(F11 / ④-1) |
| B | 書き込み先が既存カレンダーのとき、自分の暫定予定が候補に返り既定選択される → 「📝 📝 …」 | Claude ④-2 |
| C | 確定シートを開く・停止時 upsert が TCC 未決定で許可ダイアログを出す(S73-6 違反) | 両者(F15 / ④-3) |
| D | 予定 ID と一緒に書いたカレンダーを覚えていないので、書き込み先変更後に削除が空振り・再停止で孤児 | 両者(F4 / ④-4) |
| E | 停止 upsert・確定・削除がノート単位で直列化されておらず、並行で予定 2 件・旧版上書き・削除後の復活 | Astra F2/F3/F5 |
| F | 同名の既存(共有)カレンダーを題名一致で「自分のもの」とみなして本文を送る | Astra F1(Blocker) |
| G | 旧ノート/破損 minutes.json は確定できない | Claude ④-5 |
| H | 設定 brief の保存で合成した出席者・用語集が消える。再開後に旧 run の候補で巻き戻る | Astra F7/F8 |
| I | 確定シートで編集した題名が保存されない。候補の遅着が利用者の選択を上書きする。表示した送信先と違う先へ書く | Astra F9/F12/F13 |
| J | 有料判定が mount 時のスナップショットで、ログイン/ログアウトに追従しない。request.entitled を main が信じるのは検査ではない | 両者(F10 / ②-7) |
| K | 5 状態(generated/editing/confirming/confirmed/linked)と revision/inputHash/confirmedRevision に読み手が無い | 両者 |

## 1. 縮約後のモデル(これが正。SPECS へ S74 v2 として反映する)

**事実の置き場は 2 つだけ**:

1. `sessions/<stamp>/minutes.json` = **議事録の内容**: `{formatVersion:2, structured, generatedAt}`。NoteRecord は持たない。`minutes.md` は派生描画。
2. `history-meta.json` `sessions[stamp]` = **ノートと外の世界の結び目**(既存の title/folderId/autoTitle に加えて):
   - `calendarEvent?: {eventId, calendarId}` — 自分が公開した予定(どのカレンダーに書いたか込み)
   - `candidateEventId?: string` — 開始時に読んだ候補の ID(題名・出席者は確定時に再取得)
   - `linkedEvent?: {eventId, title, calendar}` — 利用者が確定シートで紐付けた既存予定
   - `confirmedAt?: string` — **現在の版**を確定した時刻。再停止で議事録を作り直したら消す(linkedEvent は残す)

**派生(保存しない)**: 未確定 = `!confirmedAt`、紐付け済み = `!!linkedEvent`。予定の題名 = `📝 <履歴の表示名>` + (`未確定` なら ` (未確定)`)。**既存予定の題名は借りない**(紐付けは参照であり、題名の正は履歴の表示名。確定シートで題名を編集したら履歴の表示名へ保存する = 既存の rename 経路)。

**予定の所有**: `settings.calendarTargetId` は「新規ノートの既定の書き込み先」。null なら初回にアプリ専用カレンダーを**作成して ID を settings に保存**する(題名一致で既存を採用しない)。既存の予定は `calendarEvent.calendarId` にある。更新・削除は保存済み `{eventId, calendarId}` だけを使い、設定変更で既存予定を動かさない。

**権限**: 許可ダイアログを出すのは helper `request-access` だけ。`status`/`calendars`/`overlapping`/`upsert`/`delete` は fullAccess でなければ `access_denied` を返し、決して prompt しない。

**直列化**: ノート(stamp)単位の in-memory キューを main に 1 つ置き、停止時 upsert・確定・削除・(将来の)再生成保存はそのキューで順に走る。削除は「削除意図」を先に記録し、進行中の upsert が終わってから予定を消す。

**有料**: renderer の入口(確定ボタン)だけで判定し、`MinutesConfirmRequest.entitled` は削除。判定 hook は課金・認証の変更に追従する(既存の account state 通知と `storage` を購読)。設計 §7 の「main の IPC で拒否」を削除する(端末内機能、損失は有界)。

## Packet A — main / shared / helper(状態の一本化・直列化・権限・カレンダー所有)

- 対象: `src/shared/minutesRecord.ts`(NoteRecord・transition・MinutesConfirmRequest.entitled/calendarId を削除。残すのは `LinkedEvent`、`MinutesConfirmChoice`、`MinutesConfirmRequest {stamp,title,choice}`、`MinutesConfirmResult`)、`src/shared/history.ts`(`calendarEvent`/`candidateEventId`/`linkedEvent`/`confirmedAt` と純関数 `metaSetCalendarEvent({eventId,calendarId})`/`metaSetCandidateEventId`/`metaSetLinkedEvent`/`metaSetConfirmedAt`/`metaClearConfirmedAt`。`calendarEventId` と `candidateEvent` は撤去、既存値は読み込み時に `calendarEvent`(calendarId 不明= null → 削除時は保存済み null なら現行設定で試す)へ移行)、`src/main/history.ts`(setter/getter、trashSession は保存済み calendarId で削除、削除意図をキュー経由で)、`src/main/minutesStore.ts`(formatVersion 2 = structured のみ。v1 は structured だけ読む)、`src/main/noteQueue.ts`(新設: `runForNote(stamp, fn)`)、`src/main/minutesConfirm.ts`(entitled 検査を削除、minutes.json 不要、題名は `renameHistoryItem('session', …)` 相当で保存、候補から自分の `calendarEvent.eventId` を除外、候補読取は `status`=fullAccess のときだけ、link/new/none は同じ upsert(差は linkedEvent の保存だけ)、confirmedAt を保存、失敗は何も変えず理由を返す)、`src/main/calendarSync.ts`(`calendarId` 必須化・保存済み calendarId 優先、runner の catch で helper の error code を潰さない、`ensureAppCalendar`= 作成して ID を settings に保存)、`scripts/calendar-apple.swift`(prompt は request-access のみ。`upsert` は `calendarId` 必須、`calendarTitle` 経路は `create-calendar` コマンド(題名で新規作成し id を返す)へ置換。`overlapping` の `excludeCalendarTitle` を `excludeEventIds` に)、`src/main/listen.ts`(停止時 upsert は履歴メタの linkedEvent/confirmedAt を読んで題名を作る。再停止で `metaClearConfirmedAt`。`applyCalendarMeetingContext` は run 世代と startedWallMs を await 前に捕捉。`setBrief` は userBrief と現在候補から再合成)、`src/main/runtime/UiIpcRegistry.ts`(handler の引数整理)、SPECS S73/S74 の v2/v3 行、`tests/*` の反転と追加。
- 受け入れ: `t146Audit.test.ts` / `listenSessionBoundary` / `noteOpener` の監査テストが**安全な期待値**で緑(並行確定で予定 1 件、旧版で上書きしない、削除後に復活しない、再開後の旧候補を捨てる、setBrief で候補が残る)/ `calendarEntry.test.ts`(題名借用なし・保存済み calendarId)/ `minutesConfirm.test.ts`(minutes.json 無しで確定できる、title 保存、自分の予定を候補から除外、OFF/notDetermined で候補読取なし)/ typecheck / `npm test`。

## Packet B — renderer(確定シート・パネル・有料判定)

- 対象: `src/renderer/src/components/ConfirmSheet.tsx`(初期選択は常に `new`。候補は一覧を増やすだけで選択を変えない。候補・設定・カレンダー一覧の読取を独立させ、失敗はその項目だけ既定。候補を選んだら題名 input にその題名を**提案として**入れる(利用者が編集可)。`calendarId` state と request の `calendarId`/`entitled` を削除。送信先表示は設定値)、`src/renderer/src/components/MinutesPanel.tsx`(record state を持たず `minutesRecordGet` の `{confirmedAt, linkedEvent}` から表示 2 事実を導出。「確定」は entitlement の入口のみ)、`src/renderer/src/billing/useMinutesStudioEntitlement.ts`(mount 時 1 回の複製をやめ、`window` の `storage` と account state 変更(App の `onAccountStateChanged` と同じ通知源)で再導出)、`tests/confirmSheet.test.tsx` / `tests/minutesStudioEntitlement.test.tsx` / `tests/t146EntitlementAudit.test.tsx`(期待値反転)、文言 catalog。
- IPC 契約(Packet A が提供、B はこれを前提に先行してよい): `minutes:record-get(stamp) → {confirmedAt: string|null, linkedEvent: LinkedEvent|null, calendarEvent: {eventId,calendarId}|null}`、`calendar:candidates(stamp) → {window, candidates}`(自分の予定は除外済み。calendarSync OFF / 未許可なら `{window, candidates: []}`)、`minutes:confirm({stamp, title, choice}) → {ok:true, confirmedAt, linkedEvent} | {ok:false, reason:'invalid'|'calendar_failed', message?}`。
- 受け入れ: 上記テスト緑 / 実画面(320〜1280px・200%・dark/light・keyboard・RTL・両 edition)は PM が統合後に design-lint で確認。

## Packet C — 文書(PM)

- SPECS: S73-1(v3)・S73-3(v3)・S74-0(v3)・S74-1(v2)・S74-2(v2)・S74-3(v2)・S74-5(v2)。設計 §3/§4/§6/§7 を縮約モデルへ書き換え、CALENDAR-SYNC の旧記述(題名借用・file URL・カレンダー固定)を S73/S74 へのリンクに置換。runlog A2 の「既定へ落ちる」を実装どおりに訂正。

## 完了条件

`npm test` / `npm run typecheck` / `npm run check:docs` / helper 再ビルド / 統合後に配布ビルド(Personal・Commercial)で実機: 停止→暫定、確定(link/new/none)、再停止、書き込み先変更後の削除、TCC 未決定で確定シートを開いてもダイアログが出ない、deep link 2 経路。
