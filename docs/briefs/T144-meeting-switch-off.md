---
id: engine/brief-t144-meeting-switch-off
type: design
status: draft
tags: [ui, audio, meeting, ipc]
updated: 2026-09-19
---

# T144 — 会議の切り忘れを構造で防ぐ(検出器の是正・切り忘れの問いかけ・起動中ピルの字幕レール統合)

> **役割**: 2026-09-19 の owner 相談(音声メモ→設計議論)を仕様と実装へ落とす指示書。実装者=Codex CLI。
> worktree `.worktrees/t144`、branch `codex/t144-meeting-switch-off`。3 packet は **A→C→B の順に独立して完成**させる(A だけでも出荷価値がある。C を B より先に置くのは owner の主訴が「背面で気づかない」だから。B の私的会話は A で損失が有界になる)。
> **owner 裁定(2026-09-19)**: 困りごとは利用枠ではなく**会議後の私的会話が記録に残ること**。一人で話し続ける会議はある(相手沈黙を自動停止の条件にしない)。
> 起動中表示は Aqua Voice 型のピル。ピルと発言ログの小窓は**字幕レール一つに統合**し、背面時の初期状態は**畳んだピル**。
> 証拠の正本は本書 §1(実測は owner 端末の `sessions/` ジャーナルから 2026-09-19 に集計)。

## 0. 一文で

**無音の判定が「音量 RMS≥120」だったため、会議が終わっても部屋の音で猶予が延び続け、一度も予告が出なかった。**
判定を「確定発話の到着」に変え(A)、相手が黙ったのに自分側だけ録れている状態を問いかけて相手の最後の発言以降を破棄できるようにし(B)、
起動中であることを背面でも目に入る形にする(C)。

## 1. 事実(前提。消えたら設計を見直す=CORE-0b)

| # | 事実 | 出典 |
|---|---|---|
| F1 | S60-6(右下 36px リング)と S60-7(無音5分→予告3分→自動停止)は 2026-09-10 に master へ入り、owner の /Applications build(9/17)にも入っている | `git log 97381e6`、asar 内 `activity-idle` 29 箇所 |
| F2 | S60-7 の活動判定は `MeetingIdleController.observeInputLevel`: 相手タップ・自分マイク(AEC 入力 raw)・live のいずれかの frame RMS ≥ `SILENT_INPUT_RMS`=120。120 は S7-11 の「マイク死亡」警告用の閾値であり、発話の閾値ではない(S1-11 の VAD 下限 `meVadAbsMinRms` は 500) | `src/main/runtime/MeetingIdleController.ts:19`、`src/shared/micRouting.ts:24`、`src/main/config.ts:309` |
| F3 | 予告・続行・停止のイベントはディスクに残らない(`announceMessage` は renderer への status 送信のみ) | `src/main/listen.ts` `announceMessage` |
| F4 | 2026-09-18 11:01 ノートの再開 run(128 分): 相手レーンの最後の確定発話は開始 11.5 分、以後 116.5 分は相手 final ゼロ。自分レーンは家庭内会話 57 件(2,162 文字)を 128 分まで拾い続けた。どのレーンにも final が無い区間が 31.1 / 30.0 / 11.2 / 6.7 / 5.0 分ある。予告カードを owner は見ていない | owner 端末 `sessions/meeting-20260918-110128/segments.jsonl` |
| F5 | 直近 12 run のうち切り忘れは F4 の 1 件。他 11 run は停止時の尾 0〜1.5 分、final が無い最長区間 5.7 分、相手 final が無い最長区間 7.6 分(自分が話していた区間) | 同上 12 run の集計 |
| F6 | 相手タップは会議音声が無いと RMS 0〜3 のデジタル無音(タップ単独では猶予を延ばさない) | 8 月の `recordings/*.wav` frame RMS p5〜p50 |
| F7 | 字幕レール(S60-2/S60-3)は 420×520・最小 320×180 の floating 小窓で、相手レーンだけを投影し、ショートカットで手動表示。位置・大きさは保存 | `src/main/runtime/UiIpcRegistry.ts createCaptionWindow`、`src/shared/windowSurface.ts` |

## 2. 仕様変更(実装前に文書を先に直す。S60-7 は v2、字幕レールと S60-6 は S73 として採番)

- `docs/SPECS.md`
  - **S60-7(v2)**: 「入力音声が既存無音閾値未満のまま5分」→「**確定発話(`gateSttEvent` を通り `isFinal` でジャーナルへ upsert された segment)がどのレーンにも5分届かない**」。逐次通訳の busy と sleep 復帰の扱いは不変。予告・続行(利用者/発話)・停止・停止失敗を `segments.jsonl` の meta に記録する。
  - **S73-1 切り忘れの問いかけ**(packet B)。**S73-2 起動中ピル=字幕レールの折りたたみ状態**(packet C)。**S73-3 背面時の自動表示**(packet C)。
  - **S60-6 → 廃止(S73-2 へ置換)**: 36px リングと `MeetingActivityBar` を撤去。設定 `showMeetingIndicator` はキーを維持し意味を「背面時に起動中を表示」へ(移行不要)。
  - S60-2/S60-3 に「折りたたみ状態」「ヘッダー」「自動表示」を追記。S60-4 は不変(字幕表示は Listen を開始しない)。
- `docs/PRINCIPLES.md`: 変更なし(CORE-7 の「typed state と単一 presentation selector」を A/B/C とも守る)。
- `docs/ANTIPATTERNS.md`: 実装完了時に PM が追記(「デバイス死亡用の閾値を無音判定に流用した」)。
- `docs/HANDOVER.md` §5 に 1 行、`docs/TASKS.md` の T144 行を更新。

## 3. Packet A — 検出器を確定発話ベースにする(S60-7 v2)

**変更**: `MeetingIdleController.observeInputLevel(rms)` を `observeSpeech(lane)` に置き換え、呼び出し元を `listen.ts` の final upsert(ジャーナル書き込みと同じ地点。`gateSttEvent` 通過後)に移す。RMS の配線(`speak.onInputLevel` / `listen.onInputLevel` / mic `onFrame`)は S7-11 の `SilentInputDetector` のために残し、idle には渡さない。閾値 5 分+3 分は F5 により据え置き(11 run で予告 1 回・自動停止 0 回、F4 では 31 分区間で停止)。

**ジャーナル**: meta `{event:'idle_warning', id}` / `{event:'idle_continue', id, by:'user'|'speech'}` / `{event:'idle_stop', id}` / `{event:'idle_stop_failed', id}`。旧 reader は未知 meta を無視する(S35-6)。

**対象**: `src/main/runtime/MeetingIdleController.ts`、`src/shared/meetingIdle.ts`(型のみ)、`src/main/runtime/AudioRuntime.ts:112,302-303,874`、`src/main/listen.ts`(final upsert 地点にフック)、`src/main/sessionLog.ts` / `src/shared/meetingLog.ts`(meta 語彙)。
**関連CORE**: CORE-2(捨てるのは判定であって音声ではない)、CORE-7。**関連AP**: AP-21(閾値の凍結)、AP-94(操作不能状態の終端。`failed` の再試行経路は維持)。

## 4. Packet B — 切り忘れの問いかけ(S73-1)

**直感**: 「相手が黙ってから 10 分、自分側だけ録れている」は、会議が終わって席の会話を拾っている形。止めるのは人、消すのは構造。

**条件**(すべて run 単位。純関数 `src/shared/switchOff.ts` に置く):
1. この run で相手レーンの確定発話が 1 件以上あった(対面や独り言の run では出ない)。
2. 相手レーンの最後の確定発話から `quietMs`=10 分(F5 の最長 7.6 分より上)。
3. その間に自分レーンの確定発話がある(無ければ A が先に予告する)。
4. 「続ける」後は `quietMs` を倍にして再武装(10→20→40、上限 60 分)。一人で話し続ける会議で連打しない。

**表示**(C のレールヘッダーに展開。C 未着手の間は既存 activity window に同じ 3 択を出す): 「切り忘れていませんか? 相手の発言が 10 分ありません」。
主ボタン「**終了して、相手の最後の発言より後の自分の発言を削除**」/「終了(すべて残す)」/「続ける」。**自動停止はしない**(owner 裁定)。

**破棄**: `listen` に `discardMyLaneAfter(cutoffMs)` を足す。cutoff=相手レーン最後の final の `endMs`。該当 segment に `remove` を発行し(S35 の既存 `remove` 種別)、meta `{event:'switch_off_discard', cutoffMs, count}` を残す。その後は通常停止(S47-4 の owner)へ渡し、派生物は S72-3 の再生成で消える。
**[OPEN] 実装者が確認**: ノート単位で保つ `ContextStore` / `LiveMinutes` / 議事録 cache(S72-4)に破棄区間の内容が残らないこと。残るなら cutoff 以降を再構築する経路を足し、受け入れ条件 RM-12 で固定する。

**ジャーナル**: `switch_off_prompt {id, cutoffMs}` / `switch_off_response {id, action:'discard'|'keep'|'continue'}`。

**対象**: `src/shared/switchOff.ts`(新)、`src/main/runtime/MeetingIdleController.ts`(同居か兄弟。`tick` は同じ 1 秒 timer)、`src/main/listen.ts`(remove 発行・cutoff 取得)、`src/shared/ipc.ts`(応答 IPC は既存 `respondToIdleWarning` を action 拡張で流用)。
**関連CORE**: CORE-0(A と同じ tick・同じ応答経路。別の timer を作らない)、CORE-7。**関連AP**: AP-93/94(prompt の終端: 応答・停止完了・停止失敗のいずれかに必ず落ちる)。

```mermaid
stateDiagram-v2
    [*] --> inactive
    inactive --> monitoring: listening=true
    monitoring --> inactive: listening=false
    monitoring --> idle_warning: 確定発話なし 5分 (A)
    monitoring --> switch_off_prompt: 相手final あり ∧ 相手沈黙 quietMs ∧ 自分final あり (B)
    idle_warning --> monitoring: 続ける / 確定発話到着
    idle_warning --> stopping: 3分無応答 / 今すぐ終了
    switch_off_prompt --> monitoring: 続ける (quietMs×2) / 相手final到着
    switch_off_prompt --> discarding: 終了して削除
    switch_off_prompt --> stopping: 終了(すべて残す)
    discarding --> stopping: remove発行+meta
    stopping --> inactive: 停止完了
    stopping --> failed: 停止失敗
    failed --> stopping: 再試行
    failed --> inactive: 外部停止が完了
```

`idle_warning` と `switch_off_prompt` は排他(先に条件を満たした方。両方満たすなら A)。

## 5. Packet C — 起動中ピル=字幕レールの折りたたみ状態(S73-2)と背面時の自動表示(S73-3)

**直感**: 128 分間出ていた 36px リングは効かなかった(F4)。目に入る場所に、経過時間・拾っている音・停止ボタンを一つの窓で出す。窓を増やさず、既存の字幕レールに畳む/広げるを足す。

**S73-2 レールの状態**: `expanded`(今の発言ログ)/ `collapsed`(ヘッダーだけ=ピル)。ヘッダーは左から **アプリのロゴ**、「議事録 進行中 47:12」(現在 run の経過。main が `AppStatus.runStartedAtMs` を足す)、**拾っている音声の波形**(main→レール `MEETING_LEVEL` 10 Hz `{remote, me}` の RMS。Reduce Motion では静止バー)、**赤い停止ボタン**(既存 `LISTEN_STOP` を coordinator 経由で呼ぶ。S60-6 の「停止は本体で」を撤回)。畳む/広げるボタン。
**視認性の要件(owner 2026-09-20)**: 「リングは気づかない。彩度と動きが無いと分からない」。collapsed は **彩度のある accent 色の面**(S60-5 の単一 blue accent を面で使う。graphite の地に溶かさない)に、**常時動く波形**(音が無くても低振幅で呼吸するアニメーション。Reduce Motion のみ静止)と **赤の録音ドット**を置く。灰色・輪郭線だけ・静止の 3 つは禁止。大きさの目安は高さ 44〜56 px、幅 320 px 前後(Aqua Voice のピルと同程度)。A/B の問いかけは **このヘッダーが展開して出す**(問いかけ中はレールを必ず表示=S73-3 の focus 条件より優先)。
状態と bounds は `expanded`/`collapsed` 別に保存(`caption-window-bounds.v1.json` を v2 へ。旧 v1 は expanded の bounds として読む)。

**S73-3 自動表示**: `listening ∧ 本アプリのどの window にも focus が無い`(`app.on('browser-window-blur')` + 300 ms debounce で自窓間の切替を無視)なら、レールを **collapsed** で `showInactive`。本体が focus を取り戻したら、**自動で出した場合だけ**隠す(ショートカットで手動表示したレールは今どおり残す)。停止で隠す。設定 `showMeetingIndicator`(既定 ON)が OFF なら自動表示しない(問いかけは OFF でも出す=S60-7 と同じ)。
collapsed の既定位置: 画面下中央の**左**(`x = workArea.x + workArea.width/2 - width - 120`、`y = 下端 - 16 - height`。Aqua Voice のピルが下中央に出るので、その**左隣**に置く=owner 2026-09-20 の指示。**[OPEN] 実機で owner と位置を合わせる**。利用者がドラッグした位置は保存する)。work area 内に clamp、全 Space・fullscreen 可視、`skipTransformProcessType: true`(AP-88)、content protection は本体と同じ。

**撤去**: `bootActivityWindow` と `MeetingActivityBar.*`、`activityBounds`、IPC `MEETING_IDLE_STATE` の宛先を activity window→レールへ。E2E `meetingActivity.e2e.ts` はレールの collapsed に置換。

```mermaid
stateDiagram-v2
    [*] --> hidden
    hidden --> shown_manual: ショートカット/字幕表示
    hidden --> shown_auto: listening ∧ app blur (debounce) ∧ 設定ON
    hidden --> shown_auto: 問いかけ発生
    shown_auto --> hidden: 本体focus ∧ 問いかけ無し
    shown_auto --> hidden: listening=false ∧ 問いかけ無し
    shown_auto --> shown_manual: 利用者が広げる/動かす
    shown_manual --> hidden: 閉じる/ショートカット
    shown_manual --> shown_manual: 畳む/広げる (bounds保存)
```

**対象**: `src/main/runtime/UiIpcRegistry.ts`(activity 撤去、focus 追跡、auto show/hide、`MEETING_LEVEL` 送出)、`src/shared/windowSurface.ts`(collapsed bounds・既定位置の純関数)、`src/shared/captionRail.ts` + `src/renderer/src/components/CaptionRail.tsx`(ヘッダー・折りたたみ・問いかけ)、`src/shared/ipc.ts` / `src/preload/index.ts`(LEVEL、stop、respond)、`src/shared/types.ts`(`runStartedAtMs`)、`src/renderer/src/components/SettingsModal.tsx:321`(文言)、`src/shared/locales/*.json`(12 言語)、`src/main/listen.ts`(level 送出は既存 RMS 配線から 10 Hz に間引く)。
**関連CORE**: CORE-7(typed state `RailSurfaceState` と単一 selector。全 edition・幅・zoom・theme・keyboard・言語を実画面で検査)、CORE-0(全 overlay の `setVisibleOnAllWorkspaces` 規則)。**関連AP**: AP-88、AP-97④(表示 action↔renderer command の配線)、AP-98(状態変化が表示へ届かない)。

## 6. 受け入れ条件

| ID | 条件 | 検査 |
|---|---|---|
| RM-9 | F4 の run を再生すると、相手沈黙開始から 8 分以内に `idle_stop` が記録される(A) | `meetingIdleController.test.ts`(F4 相当の final 時刻列を fixture 化) |
| RM-10 | F5 の 11 run 相当の final 時刻列では `idle_stop` が 0 回、`idle_warning` は 1 回以下(A) | 同上 |
| RM-11 | RMS だけの入力(final なし)は猶予を延ばさない。sleep 復帰・逐次通訳 busy は延ばす(A) | `meetingIdleController.test.ts` |
| RM-12 | 「終了して削除」後、`segments.jsonl` の再読込・`transcript.md`・`minutes.md`・履歴のいずれにも cutoff 以降の自分レーン文言が無い(B) | `switchOff.test.ts` + `listenSessionBoundary.test.ts` |
| RM-13 | 相手 final が無い run では問いかけが出ない。続ける後は倍の沈黙まで出ない(B) | `switchOff.test.ts` |
| RM-14 | 本体 blur から 300 ms 後に collapsed レールが `showInactive` され、focus 復帰で隠れる。手動表示は隠れない。問いかけ中は focus に関わらず表示(C) | `windowSurfaceState.test.ts` + `captionRail.e2e.ts` |
| RM-15 | ヘッダーの経過時間は現在 run の開始からで、再開時に 0 から数え直す。停止ボタンで `LISTEN_STOP` が 1 回だけ通る(C) | `captionRail.test.tsx` + `captionSurfaceIntegration.test.ts` |
| RM-16 | 12 言語 × light/dark × 200% × collapsed/expanded/問いかけ の実画像に横 overflow と文字切れが無い(C) | `captionRail.e2e.ts` screenshot |

共通: `npm test` / `npm run typecheck` / `npm run check:docs` / `node scripts/design-check.mjs docs/briefs/T144-meeting-switch-off.md`。
実機: owner 端末で会議を 1 本、途中で本体を背面へ回し、ピルの位置・波形・停止を確認(CORE-8 の実音声 gate は音声経路に触れないため不要。A の final フックが STT 経路に触れる場合のみ `test:listen` を回す)。

## 7. やらないこと(今回の範囲外。理由つき)

- 意味的なトピック変化の検出(owner 元案): A+B で F4 は防げる。A/B のジャーナルが溜まってから「自分側だけ話し続けて相手沈黙」が問いかけで拾えない run がどれだけ残るかを見て判断する。
- カレンダー連携(EventKit): Electron から直接使えず Swift helper+TCC が要る。切り忘れの主因ではない。
- 自動終了後の継ぎ直し(stitch back): 猶予中の裏録音は F4 の事故そのもの。採らない。
- 会議アプリのプロセス監視: F6 によりタップの無音で足りる。
