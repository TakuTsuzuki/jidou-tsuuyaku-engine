---
id: engine/minutes-studio
type: design
status: active
tags: [minutes, history, ui, ipc, native, billing]
updated: 2026-09-21
---

# 議事録スタジオ — エディタ・ビューアー・カレンダー確定の実装設計

> **役割**: [CALENDAR-JOURNEY](CALENDAR-JOURNEY-2026-09-21.md) の J-11 を、owner 裁定(2026-09-21、§1)に従って**実装できる形**へ落とす。
> 画面、状態機械、データ、話者アノテーションの伝播規則、カレンダーの結び方、有料化の境界、段階と検査を定める。
> 挙動が固まった行は SPECS(S74 案)へ移し、本書は設計意図と前提だけを持つ。
> **更新条件**: 状態機械、正本の置き場、伝播規則、有料境界を変えるとき。
> **状態**: active(2026-09-21 owner 裁定済み = §10。P1 から実装に入る)。

## 0. 一文で

**文字起こしはノートとして常に手元で管理され(ビューアー)、議事録は AI が作って人が最小の注釈で仕上げ(エディタ)、
「確定」の一手でカレンダーの予定に結ばれ(既存に紐付ける / 新しく作る)、以後は Apple / Google どちらのカレンダーからも一押しでこのビューアーに戻ってくる。**

## 1. owner 裁定(2026-09-21)と、それが変える前提

| 裁定 | 設計への帰結 |
|---|---|
| 確認のタイミングは**議事録生成時** | 開始時の非モーダル確認(旧 J-11a)は作らない。停止→生成→エディタ→**確定シート**で紐付け先を選ぶ。停止時の自動 upsert(S73-1)は**暫定版として残す**(owner: ノートを消してしまうことがあるので放り込んでおく)。確定は同じ予定を確定版へ更新する |
| 専用エディタでタグ・参加者・話者を触ると議事録に反映される | 議事録は Markdown 直編集ではなく**構造化データ(minutes.json)+注釈ログ**から再描画する。人が触るのは注釈、本文の再生成は AI |
| 話者不明箇所に注釈を付けると、未確定箇所がそれを元に更新される | 伝播は**決定的規則+AI 提案(推定印)**の二段。確定は人(§5) |
| ある程度仕上げたら「確定」→ 紐付け先を聞く → 紐付ける or 新しい予定を作って終わり | 状態機械 generated → editing → confirmed → linked(§3)。確定は凍結ではなく「この版を外へ出した」印 |
| 議事録一覧は Apple Notes 型のビューアーで、関係先などで階層管理 | 既存の履歴サイドバー(S26 フォルダ)を**関係先(カウンターパート)を第一階層とする Notes 型ビューアー**へ拡張。正本は今までどおり `sessions/<stamp>/` |
| Apple / Google どちらのカレンダーからも議事録を開け、押すとビューアーで見える | 併記予定を**利用者が選んだカレンダー**(Google の既存カレンダーを含む)へ書き、リンクは `jido://` と loopback `http://127.0.0.1` の二本立て(§6) |
| 完全有料機能。有料の目玉 | ビューアー・エディタ・確定・カレンダーを**一つの entitlement**で囲う。無料は現行の自動保存・簡易閲覧のまま(§7) |

## 1a. 時系列: いつ何を読み、何に使い、終了時に何をするか(owner 指摘 2026-09-21)

「確認は生成時」は**紐付けの確定**の話であり、**読み込みは開始時**に黙って行う。読み込んだ文脈は会議中の翻訳・通訳・議事録に効き、
生成時には話者の提案と関係先の文脈に効き、確定で結び目になる。

```mermaid
sequenceDiagram
    autonumber
    actor U as 利用者
    participant App as engine(main)
    participant Cal as calendar-apple(EventKit)
    participant Ledger as 関係先台帳(ローカル)
    participant Ctx as 会議コンテキスト(brief+用語集)
    participant STT as STT(Apple SpeechAnalyzer)
    participant MT as 翻訳/通訳(Apple MT | LLM | Realtime)
    participant Min as 議事録生成(LLM)
    U->>App: ● 開始
    App->>Cal: overlapping(開始時刻を含む予定。許可済みのときだけ)
    Cal-->>App: 候補予定 {題名, 出席者(mailto), カレンダー}
    App->>Ledger: 出席者のドメイン・名前で照合
    Ledger-->>App: 関係先 {名前, 用語集, 既定の議題/役割} または「未知」
    App->>Ctx: 合成(利用者の brief を上書きせず、会議 1 回分として重ねる)
    Note over App,Ctx: 候補はメタに「候補」として保存。紐付けはまだしない
    App->>STT: contextualStrings(用語集・固有名) [要確認: stt-apple 未配線]
    App->>MT: promptContext(brief+用語集+要約) — LLM 翻訳・逐次・Realtime にだけ効く。Apple MT には入らない
    loop 会議中
        STT-->>App: 確定発話(話者 S1/S2 匿名)
        App->>MT: 訳(文脈付き or Apple MT)
        App->>Min: Live 議事録(brief 付き)
    end
    U->>App: ■ 停止
    App->>Min: 詳細議事録(brief+用語集+出席者候補)
    Min-->>App: 構造化議事録 + 参加者 + 話者→出席者の提案(推定)
    App->>App: minutes.md / minutes.json / 注釈ログ(提案は by:ai)
    App->>Cal: upsert 暫定版「📝 題名 (未確定)」+ 議事録本文 + リンク
    Note over U,Cal: ここまで無操作。消しても暫定の予定は残る
    U->>App: (あとで)エディタで注釈 → 確定
    App->>Cal: overlapping(確定シートの候補。開始時の候補を先頭に)
    U->>App: 紐付ける / 新しい予定 / 紐付けない
    App->>Cal: upsert 確定版(紐付けた題名・出席者。同じ予定 ID)
    App->>Ledger: 出席者・関係先・用語集の追記(学習)
    Note over Ledger: 次回の開始時に効く
```

| 時点 | 読む | 使う | できないこと(理由) |
|---|---|---|---|
| 開始 | 開始時刻を含む予定(題名・出席者)、台帳(関係先・用語集) | brief の合成(議題=題名候補、参加者=出席者、用語集=全体+関係先)。LLM 翻訳・逐次通訳・Realtime の文脈、Live 議事録 | Apple 端末内翻訳に文脈は入らない(Translation.framework に API が無い)。STT への語彙ヒントは **stt-apple に未配線**(SpeechAnalyzer 側の contextualStrings 対応を実機で確認 [OPEN]) |
| 会議中 | — | 上記の文脈で訳と Live 議事録 | 話者は匿名ラベルのまま(声で人物同定しない) |
| 停止 | 開始時の候補・出席者 | 詳細議事録の参加者・帰属、話者→出席者の提案(推定印)、題名候補、暫定予定の書き込み | 紐付けの確定(利用者の選択が要る) |
| 確定 | 候補予定(再読)、台帳 | 予定の確定版更新、台帳の学習(次回に効く) | 既存予定への書き込み(F2) |

## 2. 体験(画面は 3 つ + 開き口 1 つ)

### 2.1 ビューアー(Apple Notes 型 3 カラム)

- **左**: 関係先(カウンターパート)を第一階層、その下に「すべて」「未確定」「今週」「タグ」のスマート項目。利用者フォルダ(S26-6)は関係先の下に残す。
- **中**: ノート一覧(題名・日時・出席者チップ・確定/未確定の印)。検索欄は題名+本文(P3 で全文)。
- **右**: 本文。既定は議事録、切替で文字起こし(話者チップ付き)。読み取り専用。「編集」でエディタへ。
- 会議中もビューアーは開ける(閲覧モード S26-4 と同じ規則。パイプラインを止めない)。

### 2.2 エディタ(議事録と文字起こしの 2 ペイン + 右レール)

- **左ペイン**: 構造化議事録(議題ごとの要約・決定・アクション・未解決)。各項目に根拠 ID(S49)があり、クリックで右ペインの発話へ飛ぶ。本文は AI 生成。人が書き換えたい箇所は「メモ」として追記(生成本文と分けて保持し、再生成で消えない)。
- **右ペイン**: 文字起こし。話者チップ(自分 / 相手 1 / 相手 2 / 不明)。チップをクリック→出席者名を選ぶ or 入力 = **注釈**。不明(`S?`)の発話にも個別に付けられる。
- **右レール**: 出席者(カレンダー候補+台帳+手入力)、関係先、タグ、紐付け状態。
- 「再生成」: 注釈(出席者名・関係先の用語集)を入力にして議事録本文を作り直す(S49 のキャッシュ規則で変わらない chunk は再利用)。
- 「確定」: 確定シートへ。

### 2.3 確定シート

1. 上段: 題名(編集可。既定は議事録の自動命名)。
2. 中段: **紐付け先** — (a) 時間帯が重なる既存予定(カレンダー名・出席者付き)、(b) **新しい予定を作成**(開始〜終了は録音区間、既定選択)、(c) 紐付けない。
3. 下段: 書き込み先カレンダー(設定の既定を表示。ここで変更可)。
4. 「確定して終了」→ 予定を upsert、ノートの状態を linked に、ビューアーへ戻る。

### 2.4 カレンダーからの開き口

- Calendar.app: 予定の URL(`jido://note/<meetingId>`)を押す → アプリが前面に来てビューアーがそのノートを開く。
- Google Calendar(web/iPhone): 説明欄の `http://127.0.0.1:<port>/note/<meetingId>` を押す → 起動中のアプリが応答し、ビューアーを開く。未起動なら「自動通訳くんを起動してください」の 1 ページ(§6)。

## 3. ノートの状態(v2、2026-09-21 監査後の縮約)

> v1 は generated / editing / confirming / confirmed / linked の 5 状態と revision / inputHash / confirmedRevision を持っていたが、
> 2 系統の独立監査([Astra](../audits/T146-ASTRA-AUDIT-2026-09-21.md)、Claude 系)で「利用者の結果と回復に効くのは 2 事実だけで、状態が 3 箇所に散って再停止で食い違う」と一致した。
> owner 方針「同じことを 2 つの状態で定義しない」に従い、**保存する事実を 2 つ、残りは派生**にする。

保存する事実(history-meta の `sessions[stamp]`):
- `confirmedAt?` — 現在の版を確定した時刻。停止で議事録を作り直したら消える(新しい版)。
- `linkedEvent?` — 利用者が確定シートで選んだ既存予定 `{eventId, title, calendar}`。参照であり、消えない。

派生(保存しない):
- 未確定 = `!confirmedAt`、確定済み = `!!confirmedAt`、紐付け済み = `!!linkedEvent`。
- 予定の題名 = `📝 <履歴の表示名>` + (未確定なら ` (未確定)`)。**既存予定の題名は借りない**(題名の正は履歴の表示名。確定シートで編集した題名は履歴の表示名へ保存する)。

```
 停止(S72-3) ──▶ 未確定 ──確定(link|new|none)──▶ 確定済み ──再停止(版が変わる)──▶ 未確定
                  linkedEvent は「紐付ける」で付き、以後の版でも残る(参照)
```

「確定中」は永続状態ではなく、ノート単位の直列キュー(§4)の中の進行中処理。失敗は何も変えず理由を返す(AP-94: 公開した側が終端を持つ)。

## 4. データ(正本を増やさない。v2)

| ファイル | 役割 | 書き方 |
|---|---|---|
| `sessions/<stamp>/segments.jsonl` | 会話の事実(既存) | 追記専用(S35-2) |
| `sessions/<stamp>/minutes.json` | **議事録の内容**: `{formatVersion:2, structured, generatedAt}`(S49 の構造化出力。状態は持たない) | 生成のたび全書き換え(tmp+rename) |
| `sessions/<stamp>/minutes.md` | 派生描画(既存) | 全書き換え |
| `history-meta.json` `sessions[stamp]` | **ノートと外の世界の結び目**: `title`/`folderId`(既存)+ `calendarEvent {eventId, calendarId}`(自分が公開した予定と**どのカレンダーに書いたか**)+ `candidateEventId`(開始時の候補)+ `linkedEvent` + `confirmedAt` | 既存の meta 書き込み |
| `settings.json` | `calendarSync`(既定 OFF)、`calendarTargetId`(**新規ノートの既定の書き込み先**。null なら初回にアプリ専用カレンダーを作成して ID を保存。同名の既存カレンダーは採用しない) | 既存 |
| `userData/counterparts.json` | 関係先台帳(P2 で育つ) | 全書き換え |

- 既存の予定の更新・削除は保存済み `{eventId, calendarId}` だけを使う。設定の変更で既存予定を動かさない(孤児にしない)。
- 停止時 upsert・確定・削除は **ノート単位の直列キュー**(`src/main/noteQueue.ts`)を通す。削除は意図を先に記録し、進行中の upsert 完了後に消す。
- 許可ダイアログを出すのは helper `request-access`(設定 ON の操作)だけ。読み書きの各コマンドは fullAccess でなければ `access_denied` を返し、prompt しない。
- 注釈(P2)は `sessions/<stamp>/annotations.jsonl`(追記専用)。P1 では作らない。

## 5. 話者アノテーションの伝播(決定的規則 → AI 提案 → 人の確定)

1. **ラベル命名**(`speaker_named S1→山田`): `S1` の全発話に名前が付く。会議内で一貫(S10-1 の前提)。
2. **不明発話の個別注釈**(`segment_speaker u42→Smith by:user`): その発話だけ確定。
3. **決定的伝播**: 同じ連続ターン(前後 2 秒以内・同じ `S?`・間に他話者なし)の未確定発話は、人が付けた名前を引き継ぐ(`by:'rule'`)。
4. **AI 提案**: 未確定が残れば、確定済みの名前・出席者・直近の流れを入力に LLM が候補を出し、`by:'ai', confidence` を付けて**推定印**で表示する。人が承認するまで議事録の帰属には「(推定)」を付ける。声紋は使わない(DIARIZATION 前提)。
5. **再生成**: 名前が確定した発話は議事録の根拠帰属に名前で現れる(S5-3 の `displaySpeakerLabel` を注釈込みへ拡張)。
- 損失の上限: 誤伝播は議事録の帰属だけに効き、根拠 ID は不変。打ち消し行で戻せる。

## 6. カレンダーとの結び方(S73 からの差分)

| 項目 | S73(実装済み) | 本設計 |
|---|---|---|
| いつ書くか | 停止時に自動 | 停止時に**暫定版**を自動(題名に「(未確定)」)、**確定時**に同じ予定を確定版へ更新 |
| 既存予定との関係 | 題名を自動借用 | **題名は借りない**。紐付けは `linkedEvent` の参照として保存し、確定シートは選んだ予定の題名を入力欄に提案するだけ(利用者が編集し、履歴の表示名へ保存)。既存予定は変更しない(F2) |
| 書き込み先 | アプリ所有「自動通訳くん」カレンダー固定(題名一致) | **設定で選べる**(書き込み可能な既存カレンダー一覧。Google の既存カレンダーを選べば Google Calendar からも見える)。既定はアプリ専用カレンダーを**作成して ID を保存**(同名の既存を採用しない=共有カレンダーへ誤送信しない)。設定は新規ノートにだけ効く |
| リンク | `file://…/minutes.md` | `jido://note/<meetingId>`(Calendar.app)+ `http://127.0.0.1:<port>/note/<meetingId>`(Google/web)+ `file://`(最後の保険)。メモ本文の先頭に 3 本 |
| 設定「会議をカレンダーに残す」 | 停止時自動の ON/OFF | 残す(暫定版の自動書き込みの ON/OFF)。加えて「書き込み先カレンダー」 |

- **URL scheme**: `app.setAsDefaultProtocolClient('jido')` + `open-url` → ビューアーを該当ノートで開く。未知の ID は無視。
- **loopback opener**: 起動中だけ `127.0.0.1` の固定ポートで `GET /note/<meetingId>` を受け、`jido://` へのリダイレクト HTML を返しつつビューアーを開く。ノートの内容は**返さない**(開くだけ)。既存 debugServer とは別の最小サーバ(S33-2 の宣言表に載せる)。境界: loopback 以外は拒否、GET のみ、ID は UUID 形式だけ受理。
- helper 契約の追加: `calendars`(書き込み可能なカレンダー一覧: id・title・source)、`upsert` に `calendarId` を受ける(title 指定は互換のため残す)。

## 7. 有料の境界

- **entitlement `minutes_studio`**(名前は仮): ビューアー(関係先階層・検索)・エディタ・確定・カレンダー書き込み・deep link の受け口を囲う。
- **無料に残す**: 停止時の自動保存(transcript.md / minutes.md / 簡易議事録パネル)、現行の履歴サイドバーと閲覧モード、登録フォルダへの書き出し(S5-1/S5-2)。利用者のデータは常に持ち出せる(P-05)。
- **強制の置き場**: renderer の入口(確定ボタン・エディタ・ビューアーの表示)だけ。main は renderer が渡す真偽値を検査できない(事実が renderer 側にしか無い)ので、形だけの検査は置かない(監査 2026-09-21)。端末内機能なので server は計量しない。改造クライアントによる無償利用は有界(TAMPERED-CLIENT 監査の結論と同じ扱い)。deep link の受け口は無料の履歴閲覧を開くだけなので囲わない。
- **価格への束縛**: **暫定で月額パワーアップ(¥500)に含める**(owner 2026-09-21)。root の pricing-policy を先に改版し、engine は追従する(二重正本にしない)。改版時に再確認(Q8)。

## 8. 変更箇所(engine)

| 層 | 追加 / 変更 |
|---|---|
| shared | `minutesRecord.ts`(状態機械・revision・純関数)、`annotations.ts`(ログの畳み込み・伝播規則)、`counterparts.ts`(台帳の照合)、`calendarEntry.ts`(リンク 3 本・選んだ予定の取り込み)、types に `NoteRecordState` / `Annotation` |
| main | `annotationLog.ts`(追記・畳み込み)、`minutesStore.ts`(minutes.json)、`counterpartStore.ts`、`calendarSync.ts`(確定時 upsert・`calendars`)、`noteOpener.ts`(URL scheme + loopback)、`pipeline/minutes/*`(注釈・用語集を入力に再生成)、IPC(`minutes:annotate` / `minutes:regenerate` / `minutes:confirm` / `calendar:calendars` / `note:open`) |
| renderer | `viewer/`(3 カラム)、`editor/`(2 ペイン+レール)、`ConfirmSheet`、entitlement gate |
| native | `calendar-apple` に `calendars` コマンド、`upsert` の `calendarId` |
| docs | SPECS S74(案)、REQUIREMENTS R28 改版、root USER-JOURNEYS J-11、root pricing-policy |

## 9. 段階と検査(各段が単独で価値を出す)

| 段階 | 入るもの | 検査 |
|---|---|---|
| **P1 確定とカレンダー** | 状態機械、minutes.json、確定シート、書き込み先カレンダー選択、`jido://` + loopback、停止時の暫定版(S73 v2、実装済み)→確定版への更新、entitlement gate | 純関数(状態遷移・リンク生成)、helper `calendars`、IPC oracle、実機: Calendar.app と Google Calendar の両方から開く |
| **P2 エディタと注釈** | annotations.jsonl、話者チップ、伝播規則、AI 提案(推定印)、出席者・関係先・タグ、再生成 | 伝播の表駆動テスト(CORE-5: zh 含む)、根拠 ID 不変、打ち消し行、`displaySpeakerLabel` 拡張の回帰 |
| **P3 ビューアーと台帳** | 関係先第一階層、スマート項目、台帳の登録導線、題名+本文検索 | 一覧の純関数(階層・フィルター)、台帳照合、E2E(DP 実画面) |
| **P4 全文検索・エージェント** | 索引、質問→検索→回答 | 索引の再構築、回答の根拠 ID 検証 |

見積りは P1 を一周してから更新する(未知: EventKit の Google カレンダーへの書き込み可否は source ごとに実機で確かめる)。

## 10. 裁定待ち([OPEN])

| # | 問い | 推奨 |
|---|---|---|
| Q8 | 価格への束縛 | **裁定(2026-09-21、暫定)**: 月額パワーアップに含める。root pricing-policy への反映時に再確認 |
| Q9 | 無料でビューアーの閲覧だけ許すか | **裁定**: 推奨どおり。許さない。自動保存 md と現行閲覧モードは残す |
| Q10 | 既存予定に「紐付ける」を選んだとき、その予定自体には何もしない(併記予定だけ作る)でよいか | **裁定**: 推奨どおり。よい(F2) |
| Q11 | 停止時の自動カレンダー書き込み(S73-1)を廃止するか | **裁定: 廃止しない**。owner はノートを消すことがあるので、暫定版でも停止時に放り込む。確定で同じ予定を更新(S73-1 v2 / S73-3 v2 として実装済み) |
| Q12 | AI 提案の話者割当を既定で表示するか | **裁定**: 表示する。承認までは帰属に「(推定)」 |
