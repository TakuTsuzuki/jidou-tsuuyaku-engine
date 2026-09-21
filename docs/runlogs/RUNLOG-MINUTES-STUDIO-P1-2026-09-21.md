---
id: engine/runlog-minutes-studio-p1-2026-09-21
type: review
status: active
tags: [minutes, history, native, ui, billing]
updated: 2026-09-21
---

# RUNLOG 議事録スタジオ P1(T146)の統合結果と owner 実機受け入れ手順(2026-09-21)

対象: [T146](../briefs/T146-minutes-studio-p1.md) / 設計 [MINUTES-STUDIO](../design/MINUTES-STUDIO-2026-09-21.md) / 仕様 [S73(v2)・S74-0〜5](../SPECS.md)。
体制: PM=Claude、実装=Codex gpt-5.6-sol を packet 単位で 5 並列(0/1/2/4/5)→ PM 統合 → packet 3 を統合済み branch から実装 → PM 統合。branch `claude/calendar-sync`。

## 1. 統合で PM が直したもの

| 箇所 | 内容 | 理由 |
|---|---|---|
| `listen.ts` / `MinutesGenerator.ts` | 停止時の Markdown と構造化議事録を **1 回の生成**から取る(`generateWithStructure`) | packet 1 は Markdown 用と構造化用で生成を 2 回呼んでいた(キャッシュで chunk は再利用されるが二度手間) |
| `listen.ts` `applyCalendarMeetingContext` | 開始時のカレンダー読み込みを **非同期**にし、届いたときに同じノートでなければ捨てる。OFF 時の警告ログを削除 | packet 0 は helper 応答を await していた(ハングすると開始が最大 120 秒止まる。CORE-1) |
| `ConfirmSheet.tsx` | `entitled` を renderer の事実から渡す(固定 `true` を廃止) | S74-5 の境界を UI 側でも一つにする |
| SPECS | 5 packet が別々に作った `## S74` 節を 1 つに畳み、`暂定`→`暫定` | 統合の作法 |
| テストモック | `MinutesGenerator` のモックに `generateWithStructure` を追加 | 上記 1 の追随 |

## 2. 検査(統合 branch)

- `npm run typecheck`: PASS
- `npm test`: packet 3 統合後 **340 files / 3279 tests PASS**(7 skipped)
- `npm run build`: PASS
- helper: `scripts/build-native-calendar-apple.mjs` 再ビルド、`check-required-native-helpers` 39 OK
- `check-docs`: 追加リンクの警告 0(worktree 由来の既知 23 件と `check:pricing` の相対パス不在は既存)

## 3. owner 実機で確かめること(engine 側では実行しない: 許可ダイアログ・実書き込みを伴う)

前提: `cd engine/.worktrees/calendar-sync && npm run dev`(helper は起動時に自動ビルド)。

| # | 手順 | 期待 | 根拠 |
|---|---|---|---|
| A1 | 設定 > 保存とプライバシー > 「会議をカレンダーに残す」ON → macOS ダイアログで **フルアクセスを許可** | トグルが ON のまま、直下の「書き込み先カレンダー」に Google/iCloud の既存カレンダーが列挙される | S73-6 / S74-2 |
| A2 | 書き込み先に **Google の既存カレンダー**を選び、会議を 1 分以上 Listen → 停止 | Google Calendar(web)にも「📝 <題名> (未確定)」が出る。書き込み不可なら `calendar_unavailable` の通知 1 行(既定へは落ちない=実装どおり。監査 2026-09-21 で訂正) | S74-2 |
| A3 | カレンダーに出席者付きの予定がある時間帯で開始 | 設定の brief を変えずに、その会議の議事録の参加者欄に出席者名が入る。`history-meta.json` の該当 stamp に `candidateEvent`(eventId・attendees の name/email/isCurrentUser)が入る | S74-0(attendees の実データ形は未確認) |
| A4 | 履歴でそのノートを開き「確定」→ 確定シート | 先頭に開始時の候補予定、次に重なり順、「新しい予定を作成」「紐付けない」。「確定して終了」で同じ予定の題名から「(未確定)」が消え、紐付けなら題名が予定名に変わる。予定は増えない | S74-3 / S73-3 v2 |
| A5 | Calendar.app の予定の URL(`jido://note/<id>`)を押す | アプリが前面に来て履歴の該当ノートが開く(未起動なら起動して開く) | S74-4 |
| A6 | Google Calendar(web)の説明欄の `http://127.0.0.1:47831/note/<id>` を押す(アプリ起動中) | ブラウザーに小さなページが出て、アプリがノートを開く | S74-4 |
| A7 | 未課金(月額パワーアップなし)の状態で履歴を開く | 「確定」の代わりに「パワーアップで使えます」導線。停止時の自動保存と暫定予定は従来どおり | S74-5 |
| A8 | 履歴から会議を削除 | 選んだカレンダーの予定も消える | S73-1 v2 / S74-2 |
| A9 | Calendar.app の検索欄に議事録内の語 | 予定が当たる(当たらなければ D4 を「要約+リンク」に縮める) | CALENDAR-SYNC D4 |

## 3a. 実機で通したもの(2026-09-21 夜、owner 同席・PM が操作)

| # | 結果 | 事実 |
|---|---|---|
| A1 | **OK** | 設定 ON → macOS のフルアクセス許可 → 書き込み先に Google(2 アカウント)・iCloud の既存カレンダー 34 件が列挙された |
| A4(新規予定) | **OK** | 合成ノートを `minutes:confirm`(新しい予定)で確定 → iCloud に「自動通訳くん」カレンダーが自動作成され、予定「📝 カレンダー連携テスト(削除予定)」が 9/21 18:30 に入った(Calendar.app で目視) |
| A8 | **OK** | 履歴から合成ノートを削除 → 予定も消えた(Calendar.app で目視) |
| A2(Google) | **OK(書き込み)/ 監査で欠陥検出** | 書き込み先を Google 個人アカウントの「雑務」に変更して確定 → EventKit の読み戻しで `calendar: 雑務` の予定が返った。削除も連動。**ただし返った予定は自分の暫定予定そのもの**(候補から自分の予定を除外していなかった = 監査所見 B)。T147 で是正。Google web 側への同期は CalDAV の同期待ちで未確認 |
| A3 / A5 / A6 / A7 / A9 | 未 | 音声経路(下記)と deep link、未課金導線、検索一致は次回 |

**開発環境の罠(runlog 限り)**: `npm run dev` の Electron は (1) `node_modules/electron/dist/Electron.app` の Info.plist に `NSCalendarsFullAccessUsageDescription` が無く、(2) シェル(=Claude/Terminal)から spawn されると TCC の responsible process が親アプリになるため、許可ダイアログが出ずに拒否される。
今回は Info.plist に key を足し(`Info.plist.bak-before-calendar` を残置)、`open -n -a Electron.app --args <engine> --remote-debugging-port=9222` で LaunchServices 起動し、`tccutil reset Calendar com.github.Electron` で未決定に戻してから通した。
同じ理由で **システム音声録音の許可も開発識別子には無く、Listen が「音声入力に問題があります」で止まる**(配布 build では既存の許可が効く)。P1 の音声経路 A3 は配布 build か、許可を付けた開発識別子で行う。
IPC の直接呼び出しは DevTools protocol(`scratchpad/cdp-eval.cjs`)で行った。合成ノートは `sessions/meeting-20260921-183000`(削除済み)。設定は `calendarSync=false / calendarTargetId=null` に戻した。

## 3b. T147(引き算と是正)後の配布ビルド実機(2026-09-21 深夜、owner 同席)

体制: 2 系統の独立監査([Astra](../audits/T146-ASTRA-AUDIT-2026-09-21.md)、Claude 系別エージェント)→ PM 統合([T147](../briefs/T147-minutes-studio-p1b-subtraction.md))→ Codex 2 packet 並列 → PM 統合 → 配布ビルド。
統合後の unit: 342 files / 3294 tests PASS、typecheck PASS。

| # | 経路 | 結果 | 事実 |
|---|---|---|---|
| B0 | 配布ビルドでカレンダー許可 | **AP-106 を検出→修正** | Hardened Runtime の helper に `personal-information.calendars` entitlement が無く、ダイアログなしで拒否。entitlement 追加後 `request-access` → fullAccess |
| B1 | Personal 配布ビルド: 実音声で Listen → 停止 | **OK** | Apple 端末内で議事録生成・自動命名 → 専用カレンダーを**作成して ID を settings に保存** → 暫定予定 `{eventId, calendarId}` を履歴メタに保存 |
| B2 | 確定(新しい予定) | **OK** | `confirmedAt` 保存、題名は履歴の表示名へ保存(rename 経路)、同じ予定を更新 |
| B3 | 候補から自分の予定を除外 | **OK** | `calendar:candidates` に自分の暫定予定が出ない |
| B4 | 再開 → 再停止 | **OK / 1 件検出→修正** | `confirmedAt` が消え、予定 ID は不変(複製なし)。ただし**開始時の候補読み取りが自分の暫定予定を候補にしていた**(candidateEventId = 自分の eventId)→ S74-0(v3) 自分の eventId を除外(d52e355) |
| B5 | 書き込み先を Google「雑務」へ変更 → 再停止 | **OK** | 予定は元のカレンダーに留まり ID 不変(孤児なし) |
| B6 | 履歴から削除 | **OK** | 開いているノートは `active-meeting` で拒否(S26 の既存規則)→「新しいノート」後に削除 → 予定も消えた(同じ窓の候補読み取りで残存なし) |
| B7 | Commercial edition(compile 済み out/ を dev Electron で起動) | **OK** | 権限取得 → 合成ノートを確定(紐付けない)→ 専用カレンダー作成・予定作成 → 削除で消えた。Commercial module 18 本を含む bundle で共通経路が動く |
| B9(A3) | 出席者付き予定(Google「雑務」に Alice/Bob を招待)がある時間帯に Personal 配布ビルドで Listen → 停止 | **OK / Minor 1 件** | 開始時にその予定が候補になり(`candidateEventId`)、議事録の「参加者」に Bob Acme・Alice Acme が入り、担当者推定にも効いた。確定シートの候補にも出席者付きで出る。**Minor**: 主催者(Google 側で名前が「雑務」=カレンダー名、`isCurrentUser` が立たない)が参加者として混入 → 後続で「主催者/自分アカウント」を除外する規則を足す |
| B10 | 空の専用カレンダー 3 件の削除 | 完了 | Calendar.app の AppleScript は iCloud カレンダーの削除を拒む(-10000)。EventKit の一時ツールを許可済み識別子で走らせて削除(removed=3) |
| B11(T148) | 専用カレンダーを消してから確定(Personal 配布ビルド) | **OK / 欠陥 1 件検出→修正** | 専用カレンダーは青緑(#2FB4B0、iCloud 側の量子化後)で作成され、消すと次の確定で新 ID で作り直され `appCalendarId` が更新される。**初回は予定の更新が「消えたカレンダーの予定 ID」で失敗**(`calendar_unavailable`)→ 保存先が消えていたら現在の書き込み先へ作り直す規則を追加(76d4d89)。修正後は予定も新カレンダーに作り直された |
| B8 | Commercial 配布パッケージ | **未** | `JIDO_COMMERCIAL_{ROOT,SERVER}_AUTHORITY_{PATH,SHA}` と `JIDO_COMMERCIAL_SUPABASE_ANON_KEY` は owner 保持のリリース入力で手元に無い |

配布ビルドの注意: worktree の `node_modules`/`vendor/drivers`/`data` が symlink だと electron-builder の asar 整合性検査で落ちる(実体コピーで通した)。drivers 側の未コミット変更があると NinjaMic 系譜検査で止まるので、パッケージを作った commit(0dae7c2)のクリーン worktree を `JIDO_DRIVERS_SOURCE_ROOT` に指定した。
テスト中に作った予定・ノートはすべて削除済み。設定は `calendarSync=false / calendarTargetId=null` に戻した。**iCloud に空の「自動通訳くん」カレンダーが 3 つ残っている**(テストのたびに ID を null へ戻したため新規作成された。Calendar.app のサイドバーから削除してよい。通常運用では 1 つだけ作られ ID が保存される)。

## 4. Codex 報告に残った要確認・後続

- STT への語彙ヒント: `stt-apple.swift` に SpeechAnalyzer の contextualStrings を渡す口が無い(P2 以降の候補。関係先の用語集を固有名の認識に効かせる経路)。
- `MinutesFactKinds.ts` の action/decision 判定は日英語彙中心で zh の action を落とし得る(packet 1 報告。別 packet 候補)。
- loopback 固定ポート 47831 が使用中のときの実機挙動(warn のみで継続)は未確認。
- 開始時の出席者取り込みで主催者(自分のアカウント。Google では名前がカレンダー名になり `isCurrentUser` が立たない)を参加者から除外する規則(B9 の Minor)。
- 開発 Electron に calendar / system-audio の usage description を配る手順(postinstall か `scripts/dev-electron-plist.mjs`)。
- 実画面検査(320〜1280px・200%・dark/light・keyboard・RTL・両 edition)は確定シートについて未実施(design-lint 対象へ追加する)。
