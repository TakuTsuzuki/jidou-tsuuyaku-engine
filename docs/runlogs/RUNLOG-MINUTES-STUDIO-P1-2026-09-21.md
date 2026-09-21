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
- `npm test`: 338 files / 3267 tests PASS(packet 3 統合後の再走は本 runlog 更新時に追記)
- `npm run build`: PASS
- helper: `scripts/build-native-calendar-apple.mjs` 再ビルド、`check-required-native-helpers` 39 OK
- `check-docs`: 追加リンクの警告 0(worktree 由来の既知 23 件と `check:pricing` の相対パス不在は既存)

## 3. owner 実機で確かめること(engine 側では実行しない: 許可ダイアログ・実書き込みを伴う)

前提: `cd engine/.worktrees/calendar-sync && npm run dev`(helper は起動時に自動ビルド)。

| # | 手順 | 期待 | 根拠 |
|---|---|---|---|
| A1 | 設定 > 保存とプライバシー > 「会議をカレンダーに残す」ON → macOS ダイアログで **フルアクセスを許可** | トグルが ON のまま、直下の「書き込み先カレンダー」に Google/iCloud の既存カレンダーが列挙される | S73-6 / S74-2 |
| A2 | 書き込み先に **Google の既存カレンダー**を選び、会議を 1 分以上 Listen → 停止 | Google Calendar(web)にも「📝 <題名> (未確定)」が出る。出なければ通知 1 行と、既定(自動通訳くんカレンダー)へ落ちる | S74-2(**Google source への書き込み可否は未確認**。結果を本節に追記) |
| A3 | カレンダーに出席者付きの予定がある時間帯で開始 | 設定の brief を変えずに、その会議の議事録の参加者欄に出席者名が入る。`history-meta.json` の該当 stamp に `candidateEvent`(eventId・attendees の name/email/isCurrentUser)が入る | S74-0(attendees の実データ形は未確認) |
| A4 | 履歴でそのノートを開き「確定」→ 確定シート | 先頭に開始時の候補予定、次に重なり順、「新しい予定を作成」「紐付けない」。「確定して終了」で同じ予定の題名から「(未確定)」が消え、紐付けなら題名が予定名に変わる。予定は増えない | S74-3 / S73-3 v2 |
| A5 | Calendar.app の予定の URL(`jido://note/<id>`)を押す | アプリが前面に来て履歴の該当ノートが開く(未起動なら起動して開く) | S74-4 |
| A6 | Google Calendar(web)の説明欄の `http://127.0.0.1:47831/note/<id>` を押す(アプリ起動中) | ブラウザーに小さなページが出て、アプリがノートを開く | S74-4 |
| A7 | 未課金(月額パワーアップなし)の状態で履歴を開く | 「確定」の代わりに「パワーアップで使えます」導線。停止時の自動保存と暫定予定は従来どおり | S74-5 |
| A8 | 履歴から会議を削除 | 選んだカレンダーの予定も消える | S73-1 v2 / S74-2 |
| A9 | Calendar.app の検索欄に議事録内の語 | 予定が当たる(当たらなければ D4 を「要約+リンク」に縮める) | CALENDAR-SYNC D4 |

## 4. Codex 報告に残った要確認・後続

- STT への語彙ヒント: `stt-apple.swift` に SpeechAnalyzer の contextualStrings を渡す口が無い(P2 以降の候補。関係先の用語集を固有名の認識に効かせる経路)。
- `MinutesFactKinds.ts` の action/decision 判定は日英語彙中心で zh の action を落とし得る(packet 1 報告。別 packet 候補)。
- loopback 固定ポート 47831 が使用中のときの実機挙動(warn のみで継続)は未確認。
- 実画面検査(320〜1280px・200%・dark/light・keyboard・RTL・両 edition)は確定シートについて未実施(design-lint 対象へ追加する)。
