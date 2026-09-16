---
id: engine/runlog-note-lifecycle-2026-09-15
type: review
status: active
tags: [ui, session, e2e]
updated: 2026-09-15
---

# 2026-09-15 実機3件の修正記録: APIキー保存(AP-87)・Dock消失(AP-88)・ノート再開(S72)

> **役割**: OWNER実機報告3件を同日に直した記録。原因・修正・検証・残り。
> **更新条件**: 配布buildで挙動が変わったとき、または残り項目が閉じたとき。

## 1. APIキー保存が「設定を保存できませんでした」になる(AP-87)

- 原因: credential workerの親executable検査が`lsof -Fn`の出力を比較していたが、Finder起動(LANG無し=C locale)では日本語app pathが`\xNN`に逃がされ必ず不一致→exit 65。terminal起動では通るため開発機で再現しなかった。
- 修正: `src/main/credentialWorkerParent.ts`(両edition共通)。`LC_ALL=C`固定+`\xNN`復号。[SPECS S55-2](../SPECS.md)/[AP-87](../ANTIPATTERNS.md#ap-87-親executableの同一性検査が起動元のlocaleで文字化けした経路名を比較していた)。
- 検証: `credentialWorkerParent.test.ts`(実lsof出力fixture)。配布.appをLANG無しで起動し製品IPCで保存: 旧build=`personal_credential_worker_failed`(再現)、新build=親検査通過(次はKeychain ACLダイアログ=S55-2の5秒期限で`worker_aborted`。「常に許可」後の再試行で通る想定)。OWNER実機では13:03に`openai-api-key.bin`が更新され保存成功。

## 2. 開始した瞬間に本体windowがDock/Cmd+Tabごと消える(AP-88)

- 原因: overlay 3窓(字幕・インジケーター・発話補助)の`setVisibleOnAllWorkspaces(true,{visibleOnFullScreen:true})`が、Electron既定でprocessをUIElementApplicationへ`TransformProcessType`する(公式docの`skipTransformProcessType`)。`false`で呼ばないので戻らない。`lsappinfo`で`type="UIElement"`を実測。
- 修正: 3箇所に`skipTransformProcessType: true`。[SPECS S60-6](../SPECS.md)/[AP-88](../ANTIPATTERNS.md#ap-88-overlay-windowの全spaces表示がアプリ全体をuielementdock無しへ変換していた)。`captionSurfaceIntegration.test.ts`が3件すべてskip付きを固定。
- 検証: Electron 41.7.1単体probe(before: `app.dock.isVisible()=false` / after: true、`isVisibleOnAllWorkspaces()=true`)。配布.appで字幕表示後に old=`dockVisible:false` / new=`true`。

## 3. 停止→開始でセッションが新規になる → ノート再開(S72)

owner裁定3点(推奨どおり): 停止のたびに派生物を最終化し再開後の停止で同じノートを更新 / 再開は起動内だけ / 「リセット」を「新しいノート」に改名し開始ボタン横へ。

- 設計: [SPECS S72](../SPECS.md#s72-ノート-停止再開を跨ぐ会議の単位2026-09-15-owner裁定)。ノート=`sessions/<stamp>/`。開始=開いているノートがあれば再開、停止=ジャーナルflushのみ(writerは開いたまま、seq/at連続、meta `run_stopped`/`run_resumed`)、閉じるのは「新しいノート」と終了。run単位(録音opt-in・Boost・cloud縮退・assembler等)とノート単位(確定セグメント・ContextStore・LiveMinutes・議事録cache)を`resetRunState()`/`resetConversationState()`に分離。rendererのノート境界は`AppStatus.note.stamp`の変化(listening edgeではない)。逐次通訳は開いているノートへ追記、無ければ従来の独立記録(S60-9維持)。
- 全体整合で確認した点: kakigori relayの`meeting_id`は「relay再接続を跨ぐ安定ID」で同一IDの複数sessionを契約上許容(再開でBoostを再有効化しても衝突しない)。`relay.stopMeeting()`はrunごとにmeetingId/runwayを消す。`currentMeetingId()`は稼働runの印のまま(録音認可・通知dedupe・Boost入場の意味を変えない)。履歴一覧は開いているノートを除外し続ける(停止中も本体が正)。Listen中の「新しいノート」は旧ノートの派生物(transcript/minutes)を生成してから閉じる(旧: 議事録なし)。
- 置換した旧規則: S43-3(v1 停止→開始=完全リセット)・S43-5(v1 listening false→true)。テストは`listenSessionBoundary.test.ts`(S72 6件)、`experienceConnection.test.ts`、`rendererResync.test.tsx`、`recordingOptIn.test.ts`(同一ノート内でWAVが残り、再opt-inまで増えない)、`translationRetryPipeline.test.ts`(S72-7)、`headerPerformanceMode.test.tsx`(S72-6)、`headerMenu.test.ts`、locales 10言語(`uiCopyCoverage`)。
- 検証: `npm test` 313 files / 2999 tests PASS(7 skip)、typecheck PASS、engine docs check OK(rootは他セッションの未索引`docs/research/BOOST-CONTEXT-INJECTION-2026-09-15.md`で1件FAIL=本変更外)。配布.appをPlaywrightで開始→停止→再開(UIボタン「● Resume」)→停止→「新しいノート」(UIボタン)→開始: 同一stamp/meetingId・runs=2、journal seq 1..5に`run_stopped/run_resumed/run_stopped`、履歴は開いているノートを除外→閉じた後に掲載、新しいノートは別stamp。`/Applications`へ導入・起動済み(14:09)。
- 未実施: 実音声でのstop→resume(議事録の再生成品質)、字幕窓を出した状態での再開、`lint:design`(ヘッダーの新ボタン)。E2E `run.ts`のV11 zh区間は停止→開始が同一ノート再開になるが、監査reducerはnote規則へ更新済み(実走未)。

## 4. 同日のNinjaMic

`vendor/drivers/NinjaMic.pkg`のlineageをdrivers `codex/ninjamic-lifecycle`(dff6bea、0.1.3/build4=導入済みdriverと同版)から再生成し、driversローカル`main`をdff6beaへff(未push、PR #3 draft)。実機: `cargo test` 50/50、SDK lifecycle harness ok、loopback 44.1k/48k mismatch 0・dropout 0、engine `test:e2e:audio-self-test` ok。**所見**: `ninjamic-verify --multi 3/4`で親に1回の不連続(896/1408 frames)と reader 1本FAILが決定的に再現(multi 1/2はPASS)。0.1.0との比較は未実施(driver再導入にsudoが要る)。
