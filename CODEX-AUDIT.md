---
id: engine/codex-audit-t146
type: review
status: active
tags: [minutes, security, billing]
updated: 2026-09-21
---
# T146 独立監査

## ① 結論
**出荷不可。具体的に壊れる経路がある。** 並行確定で二重作成要求、新版を旧版で上書き、再開後の会議文脈の巻き戻りを再現した。カレンダー変更・削除との競合には外部に議事録を残す経路もある。
対象は `codex/t146-audit` / `ce5396beebe79e99943d95aadfef4be5e4f32fb8`。開始時 clean。src・仕様は変更せず、tests と本報告だけを変更した。
役割は S73(v2)/S74-0〜5 と指定設計・brief・runlog の監査記録。更新条件は該当反例の修正・再検証。関連 CORE-0/0b/1/5/6/7、AP-94/105。
「観測」は実 TS/React/ファイル境界での再現（EventKit は fake runner）。「静的」は具体的経路をコードから導出したが実機未実行。実カレンダーへ書き込んでいない。

## ② 所見表
| ID / severity | file:line | 反例の入力と状態 → 利用者への誤結果 | 証拠 | 最小の直し方 |
|---|---|---|---|---|
| F1 Blocker | `scripts/calendar-apple.swift:133` | target=null、既存の共有カレンダーが「自動通訳くん」と同名 → 名前だけで自動採用し議事録本文を送る。アプリ所有・公開範囲の保証がない | 静的。共有先への実送信未実行 | アプリが作った calendarId を保存。同名既存を所有物とみなさず、既存先は明示選択時のみ使用 |
| F2 Major | `src/main/minutesConfirm.ts:155` / `src/main/calendarSync.ts:260` | 未同期ノートに並行 confirm、双方が eventId=null を読む → upsert 2 本、保存 ID は最後の 1 本だけ。停止時 upsert と確定も同じ競合 | 観測（並行 confirm） | ノート単位で自動同期・確定・削除を直列化し、削除済みを実行前後に検査 |
| F3 Major | `src/main/minutesConfirm.ts:193` / `src/main/minutesStore.ts:70` | rev1 確定が helper 待ち中に rev2 保存 → rev1 で全ファイル上書き。さらに同一 ms の 2 write は同じ tmp を共有し片方が ENOENT | 両方観測 | 同じノートの生成保存も F2 の所有者へ。保存時に revision を検査、tmp は UUID |
| F4 Major | `src/main/history.ts:412` / `scripts/calendar-apple.swift:249` | A に書いた後、設定を B へ変更して削除 → B 所属チェックで削除拒否、ID は既にメタから消失。再停止なら B に新規作成して A の予定を孤児化 | 静的 | 予定と保存先 ID を組で保持。設定は新規ノートの既定値に限定し、既存予定の移動は明示処理 |
| F5 Major | `src/main/history.ts:408` / `src/main/calendarSync.ts:268` | 初回 upsert 待ち中に履歴削除（ID 未保存）→ delete なし。その後 helper 成功で予定とメタだけ復活。通常削除でも失敗後の ID を捨てる | 静的 | 削除意図と対象 ID を cleanup 完了まで保持。遅延成功なら補償削除、失敗は再試行可能にする |
| F6 Major | `src/main/minutesConfirm.ts:186` / `src/main/calendarSync.ts:95` | EventKit commit 後 ACK 前の timeout → ID 未保存で再試行が新規作成。commit 成功後 minutes 保存が ENOSPC → IPC reject、editing 終端もない | 後半観測、ACK 消失は静的 | meetingId による作成済み照合と外部効果の結果保存。ローカル保存失敗も明示結果へ。helper timeout=120s、開発 swiftc 待ちは期限なし |
| F7 Major | `src/main/listen.ts:531` | 同一ノートで停止→再開、新 run の候補到着後に旧 run の候補到着 → stamp/listening guard が通り旧文脈へ巻き戻る | 観測 | stamp に加え run 世代を捕捉。開始窓も await 前に固定 |
| F8 Major | `src/main/listen.ts:513` | カレンダー参加者 Alice を合成後、設定の議題等を保存 → setBrief が合成済み参加者・用語集を全消去、以後の生成へ届かない | 観測 | 利用者 brief と現在候補を保持し、設定変更時も同じ合成関数から導出 |
| F9 Major | `src/main/minutesConfirm.ts:172` | 題名を編集して確定 → ノートには題名を保存しない。同期 OFF は入力消失、link は linkedTitle 優先で予定題名にも編集が効かない。選択予定の出席者も取り込まない | OFF の消失を観測、他は静的 | 題名は既存 history の表示名所有者へ保存。選択予定の参加者を確定本文へ反映、題名の優先規則を一本化 |
| F10 Major | `src/renderer/src/billing/useMinutesStudioEntitlement.ts:10` | 未ログインで mount→有料ログインして再描画しても false。逆に有料 mount→logout 後も true | 両方観測 | auth/課金の既存変更通知を購読して再導出（mount 時 1 回だけの複製を削除） |
| F11 Major | `src/main/listen.ts:3397` / `src/main/listen.ts:3426` | 確定後、同一入力で再停止 → NoteRecord は confirmed/linked 維持、予定だけ再び「未確定」にして上書き。新入力でも linkedEvent が残り UI は「紐付け済み」優先 | 静的 | 確定版・現在版・外部公開版を区別し、変更なしは再公開不要。S73「毎停止暫定」と設計§3「最新確定版のみ」を先に整合 |
| F12 Major | `src/renderer/src/components/ConfirmSheet.tsx:35` / `src/main/minutesConfirm.ts:179` | 候補読取だけ失敗し設定 B の取得は成功 → Promise.all の catch で表示は既定 A のまま、confirm は設定 B に本文送信。request.calendarId は検証するだけで無視 | destination 無視を観測、UI 失敗結合は静的 | 各読取を独立させ、main が確定時に表示済み送信先との一致を検査。画面と違う先へ黙って書かない |
| F13 Major | `src/renderer/src/components/ConfirmSheet.tsx:44` | 候補応答待ちに「紐付けない」を選択 → 遅延応答が先頭候補 link へ上書き。未操作でも設計§2.3 の既定 new と異なり自動選択 | 静的 | 初期 new を保持し、候補到着は一覧更新のみ。利用者の選択を変更しない |
| F14 Minor | `src/main/minutesConfirm.ts:133` / `src/main/minutesConfirm.ts:158` | 不正 link の eventId 欠落 → TypeError（invalid にならない）。保存済み confirming は再確定しても永久 invalid | 観測。後者は現行 writer が保存しない状態を注入 | 境界で文字列型を確認。confirming を永続 enum から除去、既存値は回復して読む |
| F15 Minor | `scripts/calendar-apple.swift:99` | 設定 ON のまま TCC リセット→停止 upsert または候補取得 → notDetermined で許可要求。S73-6 の「ON 操作時だけ」に反する | 静的 | request-access 以外は fullAccess の有無だけ検査。writeOnly/denied は拒否、回復導線は設定へ |

無効/読み取り専用 target は helper が `calendar_unavailable` で拒否し自動縮退しない（S74-2 通り）。runlog A2 の「既定へ落ちる」は実装と異なる。予定を利用者が消した後は ID 検索不在→再作成する経路がある（実 EventKit 未検証）。
helper が exit 1 で返す詳細コードは runner の catch で `spawn` に上書きされる（`calendarSync.ts:103`）。拒否自体は成立するが原因別回復の材料を失う。

## ③ SSOT 重複表
| 事実 | 現在の置き場 | 唯一の所有者（提案） | 消せるか |
|---|---|---|---|
| 元予定への紐付け | minutes.json.record.linkedEvent / history-meta.linkedEvent | P1 は minutes.json | history 側を削除可能。現在の読取 getMinutesRecord も minutes 側 |
| 自分が作った予定 | history-meta.calendarEventId / 元予定 linkedEvent.eventId | ノートの外部公開記録（eventId+calendarId） | 元予定 ID と公開予定 ID は別の事実、統合不可。欠落した保存先を補う |
| 開始時の候補 | history-meta.candidateEvent / 合成 brief | 候補スナップショット | 確定先と別事実。brief は派生値として保持可、書き手を一本化 |
| 確定状態 | state / confirmedRevision / 題名「未確定」 | current revision と confirmedRevision | state の同義値を削除、題名は表示投影のみ。外部同期成功は別の事実 |
| 内容版 | revision / inputHash / confirmedRevision | minutes.json | 3 つは版番号・入力同一性・承認済み版で役割が違う。単なる重複ではない |
| 本文 | structured / sessions/minutes.md / userData/minutes/*.md | 構造化生成結果＋生成失敗/未完了の事実 | Markdown は派生。現状 confirm は md を直接読むため、再描画経路なしで削除不可 |
| カレンダー識別 | calendarTitle / calendarId | ID（タイトルは表示専用） | 名前による探索を初回作成以外から削除。F1 の所有誤認も消える |
| 書込先 | settings.calendarTargetId / request.calendarId / 実予定の所属 | 新規の既定=settings、既存=公開記録 | request は選択していないなら削除可。ただし表示済み先の一致検査は残す |
| 利用権 | Personal paidFacts / Commercial auth.plan / hook / request.entitled | edition ごとの課金事実から共通 selector | hook の古い snapshot を削除。main に独立した有料ルールを再定義しない |
| 利用者 brief | settings.meetingBrief / userBrief / ContextStore.brief | 永続 settings、会議候補と合成した派生 context | settings を会議候補で上書きしない点は良い。userBrief は実行中 snapshot として必要 |

## ④ 状態機械の縮約案
P1 の永続状態は **未確定 / 確定**で足りる。generated と editing はどちらも編集内容を保持せず表示も未確定。confirmed と linked は承認結果が同じで、linkedEvent の有無から表示できる。
confirming は永続状態ではなくノート単位の進行中処理とする（現状も保存していない）。ただし「外部成功・ローカル失敗」は消せず、外部公開記録と再照合で回復する。
```text
ER: Note 1 → 1 minutes.json；Note 1 → 0..1 公開予定；Note 1 → 0..1 元予定参照（現実は F2/F4 で公開予定が複数）
状態: 未確定 ─confirm成功→ 確定 ─入力変更→ 未確定；linkedEvent は属性。外部未確認→再照合→成功/再試行
列/時間: 停止→md/json→upsert ┐ 並行 → EventKit commit → ACK → history ID → minutes確定（原子境界なし）
列/時間: confirm→旧版読取 ──┘；120s timeout/削除/再生成がこの間に割り込む → F2〜F6
権限/DFD: 設定 opt-in → main → helper → EventKit → 選択カレンダー読者；名前一致は所有証明にならない(F1)
lock: 停止生成 ∥ confirm ∥ trash（ノート排他なし）。循環待ちはないが最後の書き手勝ち → F2/F3/F5
配備: Personal/Commercial alias → 共通main/preload/UI → calendar-apple → EventKit；loopbackは固定47831の単一入口
```
構造解析: 1 ノート=1 公開予定の多重度と外部成功→永続記録の連続性が強制されていない。修正は共通のノート所有者で行い、各 UI に lock を足さない。
資金図: `renderer.entitled → ローカル確定` のみで請求・残高・provider 支出への辺なし。改造による損失は当該利用者のスタジオ利用料逸失（暫定 ¥500/月相当）、累積期間全体の固定上限ではない。外部カレンダーへの情報流出はこの金銭上限とは別。

## ⑤ 引き算リスト（9行）
- history-meta.linkedEvent の二重保存を削除し minutes.json から読む。
- 永続 generated/editing を未確定へ畳む（P2 注釈を理由に現時点の区別を残さない）。
- 永続 linked を削除し confirmed＋linkedEvent から表示する。
- 永続 confirming を削除し進行中操作で表す。回復記録は別途必要。
- 使用されない request.calendarId を、送信先確認の契約整理後に削除する。
- new/none の同一 upsert 分岐は内部で統合する（利用者の選択肢は残す）。
- 有料判定用に作る billing gateway を edition 識別の既存値へ置換する。
- state と別に linkedEvent を持つ MinutesPanel の重複 state を record から導出する。
- CALENDAR-SYNC の旧題名借用・file URL・カレンダー固定の現行扱いを削除し S73/S74 へリンクする。

## ⑥ 追加した再現テストと結果
- `tests/t146Audit.test.ts` 9 件: 並行確定、保存失敗、題名消失、送信先無視、不正 IPC、confirming 固着、旧版上書き、tmp 衝突、破損 JSON/meeting 不在。
- `tests/listenSessionBoundary.test.ts` に 2 件: 同一ノート再開後の旧応答、設定 brief 保存による候補消失。zh-Hans を使用。
- `tests/t146EntitlementAudit.test.tsx` 2 件: Commercial ログイン/ログアウト後の非追従。
- `tests/noteOpener.test.ts` に 2 件: 外部 Origin GET を受理するが本文は返さない、ポート競合で EADDRINUSE。
- 追加 15 件は全通過。**誤挙動を期待値にした観測テスト**であり、修正時は期待を安全な結果へ反転する。
- 関連既存を含む Vitest **16 files / 103 tests PASS**。最初の sandbox 内実行は既存 loopback 5 件が EPERM、制限外再実行で全通過。全リポジトリ suite は未実行。
- `npm run typecheck` PASS。`build:compile:personal` / `build:compile:commercial` PASS。manifest の Commercial module 数は Personal の main/preload/renderer 全て 0、Commercial は 18/1/4。共通 T146 経路は両版に包含。
- `npm run check:docs` FAIL：既存文書の参照欠落 23 件と worktree の `check-pricing-policy.mjs` 相対パス不在（runlog §2 にも同じ制約）。本報告への診断なし。`git diff --check` PASS。

## ⑦ 未確認・境界の判定
- 実 TCC/120秒 hang/commit 後 ACK 消失/Google 同期/共有先への漏洩/実予定削除・移動は未実行。runlog §3a の既往実機証跡を今回の実測とは扱わない。
- 配布 `build:personal`/`build:commercial` は未実行。`build-edition.sh` の owner corpus→helper系譜→preflight→署名 gate は静的確認のみ。compile 成功を配布成功へ読み替えない。
- deep link の不正 ID・パストラバーサルは厳密 regex、未知 UUID は stampOfMeetingId で無視。外部 Origin からの GET は既知 UUID のノートを開けるが本文・存在判定を返さないため情報取得欠陥とはしない。
- ポート競合は boot 側 catch/warn で継続（server の EADDRINUSE は実測）。未起動の loopback はサーバー不在なので設計§2.4 の「起動してください」ページを返せない。jido:// の cold start と両 edition 共存時の登録競合、実画面検査は未確認。
- 無料 IPC は confirm の entitled=false を拒否するが calendar:candidates/list と deep link に entitlement gate はない。brief Packet5/設計§7 と S74-5 の範囲差を整理する。trustedIpcMain がアプリ自身の mainFrame を検査し、外部ページが entitled を自由に送れる構造ではない。
- Personal は localStorage.monthlyActive、Commercial は free 以外の任意非空 plan を許可。plan 許可集合・購入から Personal 事実更新までの実結線は未確認。T146 内に外部課金/残高増加経路はなく、renderer fact 信頼だけを Blocker にはしない。
- 破損 minutes.json は警告＋null、meeting.json 不在は invalid、同期 OFF は外部効果なし、link/new/none と再確定の直列正常系は既存テストで確認。破損後に利用者が画面から再生成できる回復導線は未確認。
