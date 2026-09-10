---
id: engine/runlog-caption-rail-ux-2026-09-03
type: design
status: active
tags: [ui, ipc, e2e]
updated: 2026-09-10
---

# 字幕レールとwindow surface再構成

> **役割**: S60の設計前提、実装範囲、RED/GREEN、実画面証拠を1箇所へ残す。
> **更新条件**: S60の実装・検証・残課題が変わったとき。
> **仕様の正**: [SPECS S60](../SPECS.md#s60-session非依存surfaceと字幕レール2026-09-03ユーザー決定)。

## AuditPlan

- Subject: engine `ec8d13374479984eed88dcbdef00c222099c2bcc` からのS60差分
- User loss: 会議中に大きいコクピットが画面を占有する、Zoom/資料の背後へ隠れる、相手の直前発話を
  保持できない、window closeがsession終了と結合する、操作を足すほどheaderが壊れる
- K0 freeze: branch `codex/caption-rail-reframe`、repo内worktree、開始時clean
- K2 critical path: explicit launch / Dock activate / global hotkey → window manager → main or caption renderer →
  existing status/transcript stream。音声capture・meeting coordinatorは変更対象外
- K4 delta: main window lifecycle、closed IPC、renderer caption route、caption projection、theme token、tests/docsのみ
- K5 oracle: unit mutation、actual Electron 2-window/focus/background E2E、dark/light/compact screenshot、full regression
- K6: 実装完了後、固定commitの差分だけを独立再監査する

## 設計判断

1. 標準は「本体1枚+必要時だけ字幕レール1枚」。自分用の第2字幕windowは初版へ入れない。
2. sessionとsurfaceを別state machineにする。window close/openは音声への副作用0。
3. 字幕レールはtranslation-first、original-second、remote-only。高さを増やす行為を履歴量の増加にする。
4. hotkeyは逐次通訳の`Option+Space`と分離し、衝突時は登録を奪わない。
5. dark/lightはOS追従。質感は低彩度の面差・余白・文字階層で作り、装飾を足さない。

## 実装・検証記録

- 2026-09-03: 設計確定。通常本体を標準面、always-on-top字幕レールを補助面、sessionとsurfaceを
  独立stateとして実装した。window 0枚でもmacOS app/sessionを終了しない。
- 2026-09-03: caption専用APIを同一self-contained preloadから分離公開した。複数preload entryを使う案は
  Rollup共有chunkがsandbox preloadで読めないactual Electron REDとなったため破棄し、surface argumentで
  main APIとcaption APIを相互排他的に公開する構成へ収束した。
- 2026-09-03: headerから「音声保存」「同時通訳」の常設switchを除き、実行中indicatorとnative overflowへ
  集約した。相手/自分の言語、唯一のprimary Start、plain status、overflow、icon-only補助操作の順に固定した。
- 2026-09-03: system dark/light、Increase Contrast、Reduce Motionをtoken化した。graphite/warm-neutralの
  canvas/surface/raised、低彩度blue 1色、hairline、限定shadowで階層を作り、紫青gradient・glow・glass・
  過剰pillを導入していない。
- 2026-09-03: unit 13 files / 81 tests、TypeScript typecheck、visual token WCAG検査9/9をGREEN化。
  actual Electronではcaption 420×520 dark/light、360×720 resize、非focus表示、常時前面、close後app生存、
  Dock activate相当のmain復元までGREEN。Commercial main 1440/934/320、Personal main 1280もactual rendererでGREEN。
- 2026-09-03: component参照を一時的にexact rootへ束縛したNode 20.19.3 full regressionは
  203 files / 1825 tests PASS。root docs checker、TypeScript、diff checkもPASS。engine worktree単体のdocs checkerは
  product rootのprovider原価証拠をworktree相対で解決できない既存4件だけREDで、同じ文書を検査するroot checkerはPASS。

## 最終画面証拠

- caption dark 420×520: `test-results/ui-ux/caption-rail/caption-rail-dark-420x520.png`
  SHA-256 `f540aaabfaf0363b2518633e8ffc3f999c6a0bb9d83d53443eabc9539daed423`
- caption light 420×520: `test-results/ui-ux/caption-rail/caption-rail-light-420x520.png`
  SHA-256 `73029cc0519a3d2ddad7147cd5cfc8c92a166cdba7bd7840a02d2180b68a65e4`
- caption dark 360×720: `test-results/ui-ux/caption-rail/caption-rail-dark-360x720.png`
  SHA-256 `c8ef85301a1b26e6594bc0bbfd28cd64bc9e364d5a53ffedeb339863607f4d1a`
- Commercial main dark 1440×900: `test-results/ui-ux/commercial-header/desktop-1440x900.png`
  SHA-256 `b453bd710c4334d4d3e8a0bdfe8c9624b40216f7480963d6361e0beddd24f45a`
- Commercial main light 1440×900: `test-results/ui-ux/commercial-header/desktop-light-1440x900.png`
  SHA-256 `a32bf4366fa5e8aa9c205096b82bd646593e40533ce1802a4f56efec82dfea9b`
- Personal main 1280×640: `test-results/ui-ux/commercial-header/personal-owner-window-1280x640.png`
  SHA-256 `828a7758582ca7db5214395d0b369fa530beb518f776a75e40b5ac581083bbce`

## 2026-09-10 — S60-6 議事録活動バー

ユーザーの「ウィンドウを閉じると取得中か分からず切り忘れる」という依頼に対応。
仕様の正は[S60-6](../SPECS.md)。既存Listen状態を100ms周期で投影し、RMS計算結果だけを
表示用meterへ渡す。キャプチャ・STT投入・録音保存の条件や音声内容は変えない。
無音による自動終了は今回は対象外。関連CORE=1/2/7、surface lifecycleはS60-1を維持。

- Node 20.19.3、macOS、engine baseline `11312db`で作業。
- `meetingActivity.test.ts` 3件、`meetingActivityBar.test.tsx` 1件、既存window/hardening 8件PASS。
- typecheck、Personal/Commercial compile PASS。
- `meetingActivity.e2e.ts`をPersonal実ElectronでPASS。音声保存OFF、無音中表示、非focus、
  always-on-top、本体close後も継続、バーから停止、Dock復帰、再開始後の停止を確認。
  ja/en・light/dark・Reduce Motionの画像は`test-results/meeting-activity/`へ保存。
- worktree全体テストは2196 PASS/5 FAIL/6 SKIP。音声helper・言語設定の3失敗は低並列再実行39件PASS。
  残るpackaging 2件はworktreeの配布資産不足と同梱helper receipt不一致。通常treeでの最終結果は下記。
- 実音声のSTT品質を変更する作業ではなく、今回はI/OなしUI fixtureで表示とlifecycleを検証。
  実会議の音量反応・macOS fullscreen Space・画面共有アプリ上の表示保護は実利用確認が残る。
  配布package・インストール済みアプリは更新していない。

### 統合後の検証

`bab27c9`をローカルmasterへ統合。通常treeのPersonal build/typecheckとroot文書チェックはPASS。
`npm test -- --maxWorkers=4`は241 files中239 PASS、2202 tests PASS/2 FAIL/4 SKIP。
失敗は既存packaging P23の5秒timeout、既存speakerEmbedLifecycleの子PID待ちで、変更ファイル外。
speaker testはworktree低並列でPASSしたが、通常tree単独でも再現し、未解消として残す。
今回追加の純ロジック・renderer計4件は統合後にもPASS。
Commercial compileはPASS、実ElectronはfirstWindowが30秒でtimeoutし検証不能
（既存handoverにもCommercial起動の未解消がある。今回その原因切り分けは行っていない）。
Personal実画面の結果をCommercial実画面へ外挿しない。
worktree文書checkerのserver参照12件FAILは合成tree上の結果で、通常root checkerはPASS。

### 同日追記 — 折りたたみと回転リング

ユーザーの追加依頼により、折りたたみ・横線クリックでの展開を追加し、AquaVoiceに似た水色の点を
淡いベージュの低速回転リングへ変更した。×は終了ではなく折りたたみ、赤い四角だけが議事録終了。
仕様の正はS60-6。mainがcollapsed状態を所有し、専用surfaceからのboolean要求だけを受け付ける。

- 新規2受入テストをREDで確認後、既存を含むfocused 10 tests PASS、typecheck・Personal build PASS。
- Personalの`meetingActivity.e2e.ts` PASS（7.6s）。native幅260→64→260、折りたたみ中listening継続、
  折りたたんだまま本体から終了→次回展開、既存stop/restartを検証。
- ja/en・light/dark・Reduce Motionの実画像とcollapsed画像を`test-results/meeting-activity/`へ保存して目視確認。
- インストール済みアプリは未更新。Commercial実画面の前述の制約は継続。

折りたたみ統合`1679799`の通常tree全体回帰は2204 PASS/2 FAIL/4 SKIP（47.81s）。
失敗は前述の既存packaging P23 timeoutとspeakerEmbedLifecycle子PID待ちの2件で、追加失敗なし。
統合後Personal build/typecheck、root文書checkerはPASS。

### 同日追記 — 参考UIの操作配置と多言語

ユーザーの明示指示で「×｜回転リング＋波形｜停止」の3領域へ揃え、×を左端、停止を右端に置き、
両境界に全高の縦線を追加。常時テキストをアクセシブル名へ移し、180×38に縮小した。
既存表示言語（ja/en）に従い、tooltip・読み上げ名・折りたたみの案内が同時に切り替わる。

- focused 6 tests、typecheck、Personal build PASS。
- Personal実Electron E2E PASS（8.5s）。両言語で展開/折りたたみのaccessible nameとtooltipを検証。
- 180px native幅、ja/en/light/darkの画像を目視確認。×の左配置、リング、2本の縦線、右端停止を確認。
- 動作はS60-6のまま。インストール済みアプリ未更新、Commercial実画面の既知制約は継続。

配置更新`35c9438`統合後はPersonal build/typecheckとroot文書checker PASS。
全体回帰2204 PASS/2 FAIL/4 SKIP（41.47s）。失敗は既存packaging P23とspeakerEmbedLifecycleで追加失敗なし。


### 両版の同期とインストール準備

engine PR #19は`6a3903577402528d837905eb6393c5e19170beb2`へマージ済み、Personal PR #2は
`54848ece061be101719201613a70983fcc21da40`へsquashマージ済み。GitHub CIは両リポジトリでPASS。
Personalの抽出元は`363084d33cdf1bdf2c711c6cee50cc3044b70aef`、同名prefixの同期タグをマージ先に固定。
Personal source boundary、typecheck、20 files/197 tests、build、bundle-only preflightはPASS。

コーパスgate設定は失われた作業用フォルダを参照していたが、同意済み原本4件は残っており、
既存manifestの全SHA一致を確認して通常rootへ復旧した。経緯と設定手順はrootコーパス監査記録に集約。
現在起動中のappは`engine/dist/personal/mac-arm64/`側であり、`/Applications/自動通訳くん.app`は非稼働。
自動承認審査が会議終了の明示許可を要求したため、通常終了要求は未実行。別出力へ候補を作り、
インストール先だけを更新する方針とする。起動中セッションの終了/再起動はユーザー許可を待つ。

必須実音声gateは再試行でも翻訳遅延でRED（詳細はrootコーパス復旧記録）。
候補パッケージ作成と`/Applications`への更新は未実施。既存アプリの終了/再起動も未実行。
UIの実装・両版のsource同期/merge/pushは完了しているが、インストール完了とは扱わない。


### 同日追記 — 右下のインジケーターと表示設定

ユーザーがAquaVoiceとの重なりを避けるため、下中央のバーから右下の小さな回転表示への変更と、設定でのON/OFFを明示承認した。
仕様の正はS60-6。既定ONで切り忘れへの気づきを残し、クリックで本体を開いて既存の停止操作へ戻れる。
作業ブランチは`codex/meeting-corner-indicator`、基点は`8578c5d`。

- 展開/折りたたみ、波形、両レーンの表示専用meter、周期的なactivity IPCを撤去した。
  Listenの取得・STT投入・無音検知・録音条件は変更せず、表示専用observerの呼出だけを削除した。
  一般設定とListenの稼働状態からmainがnative窓の表示を決定する。
- Settingsの一般ペインで永続切替。Core 12のラベル/補足/アクセシブル名を確認した。
- TDDの初回は新期待に対して5 FAIL。関連24 tests、設定関連42 tests、TypeScriptがPASS。
  最終全体回帰は254 files / 2290 PASS / 7 SKIP（13.70秒）。
- Personal/Commercialともcompile、全資産preflight、実Electronの同一E2EがPASS（各8.5秒）。
  隔離されたI/Oなしfixtureで、会議中の切替でも取得継続、旧設定の既定ON、設定の再起動保持、
  非focus表示、workArea右下36px、main close後の継続、keyboardでの本体復元、停止/再開、Reduce Motionを検証。
  12言語×light/darkの設定画像を`test-results/meeting-corner/{personal,commercial}/`へ保存し、
  ja/enとRTLのarを目視確認した。画面の位置は言語の書字方向にかかわらず物理的な右下。
- 独立した差分レビューで追加所見なし。window準備中にOFF/停止してもready後に表示条件を再判定し、
  遅着showに至らないこと、bridge撤去後の残参照がないことを確認した。
- 初回全体試験のSwift cache/ローカルsocket拒否は通常権限で解消。
  実Electron起動で作業用native helperのmtime rebuildが走り2つのreceiptが不一致になったため、
  正規builderでaudio-setup/llm-appleを再生成して一致を確認してから最終試験とpackageを行った。
  最初のentitlement検査は引数形式を誤りexit 64となったが、正規の`--edition=personal`で検査を完了した。
- Personalローカルpackageはad-hoc署名・deep strict・必須entitlementをPASS。
  app.asar SHA-256=`d4939c710b1101da3cab1b686909f819693046d97fa53180396430338c957feb`。
  既存のS63実コーパス遅延gateと配布公証gateを変更しておらず、今回のlocal buildを配布readyとは扱わない。
  実Spaces/fullscreen、ディスプレイ着脱、共有先アプリのcontent protectionは今回の実機検証範囲外。

- `/Applications/自動通訳くん.app`を同じSHAのローカルpackageへ更新。直前にGUIで会議停止中を確認し、
  旧版は`/Applications/自動通訳くん.app.before-corner-20260910`へ退避した。

### 同日追記 — 無音が続いた会議の終了予告

ユーザーが切り忘れによる利用枠消費を防ぐため、無音後の予告、即時終了/続行、無応答3分後の入力終了を依頼した。
初回予告までの無音時間は暫定5分（5分/10分の任意確認を提示）。仕様の正はS60-7。
作業ブランチは`codex/meeting-idle-stop`、基点は`70046dd`。

- 既存PCMの音量だけをmainで観測し、純粋な無音期限状態と既存会議停止ownerへ接続した。
  相手・自分・liveの入力を含み、無音フレームの継続送出を「活動」と取り違えない。
  発話/続行/sleep復帰で猶予をリセットし、古い警告の応答・停止結果は次の会議へ反映しない。
  音楽や一定以上の環境音が継続するケースは終了しない。会議終了を意味的に推論する機能ではない。
- 通常の右下リングと同じnative windowを警告時だけ拡大する。通常表示OFF、本体closeでも予告を出す。
  期限はmainで警告を発行した時点から3分であり、rendererの受領待ちでは期限を延長しない。
  初回window loadの所要時間を差し引かない厳密な「画面に見えてから3分」の保証ではない。
  非focus表示、残時間、停止/続行、失敗時再試行を全Core 12で提供する。
- 初回の純粋状態7件、main制御4件、入力observer3反例、renderer6反例はRED→GREENで確認した。
  初回全体回帰は257 files / 2317 PASS / 7 SKIP、typecheck PASS。
  両editionの実Electron E2E（隔離profile、音声/外部I/Oなし）はPersonal 42.0秒、Commercial 39.4秒でPASS。
  全12言語の続行、古い停止命令拒否、表示設定OFF、本体close中の自動終了を確認した。
  12言語×警告/停止失敗×通常/200%相当viewportの48描画で操作到達を確認し、英/日/阿の実画像も目視した。
- 独立レビューで、終了時のassembler失敗がprovider/relay停止を飛ばす点と、cleanup失敗後の再試行が
  旧generation破棄により空振りする点を発見した。保存・翻訳の未完了は入力停止と分け、
  終了effectの失敗を成功へ変換しないため、既存停止ownerとprovider closeの再試行を補強した。
- 検証証跡は`test-results/meeting-idle/`へ保存する。server/driverのAPI、課金条件、音声保持条件は変えない。
- rootの文書検査はserver `7dfdc32`の既存anchor不一致1件で停止した：
  `server/docs/v2/BASIC-DESIGN.md`から`DETAILED-DESIGN.md#56-区間確定write_usage_facts_batchmodeclose`。
  server作業ツリーはcleanで、今回の変更外。engine/rootの今回の追加リンクに違反は報告されていない。
- 停止の再試行で回復するのは入力/resourceの終了だけであり、初回停止で書いた履歴・議事録の未完了記録は再生成しない。
  provider close成功時もflush/翻訳/保存の問題は残す。metadata/log close例外もartifact issueとして保持する。
- ユーザー確認で、独立した終了カードにアプリ名/アイコンがなく主体を識別できない欠点を指摘された。
  デスクトップの他アプリと並んでも分かるよう、予告・終了中・失敗の全状態に既存ブランドの識別ヘッダーを付ける。
- アラビア語でのアイコン配置についてユーザー確認があり、読書方向に従う配置変更とロゴ絵柄の鏡像反転を区別した。
  実カードではアイコン→アプリ名を右から並べ、ロゴ画像と日本語のブランド名は反転しない。
  通知windowの画面右下固定も維持する。一般的なRTL方針はGoogle Materialの公式Bidirectionality指針で確認した（2026-09-10）。
- 実音声E2Eの初回はV1だけfinal不達、後続en/ja/zh・同時発話・speaking中の取得はPASSだった。
  初回STT開始とモデルreadyの再開始が重なり、旧catchが新セッションへready=falseと再試行を公開する
  既存競合を2つの制御された反例（remote、my言語変更）で再現し、初回成功/失敗の反映を現在のgenerationへ限定した。
  修正後の同一ローカル実音声E2Eは全件PASS。remote 497 + me 191 = 688 frames、dropped=0、finals=6。
  同時発話remote finalは3,011ms（既存5,000ms gate内）、表示監査の違反0。待機条件・閾値は変更していない。
- アイコン付きの実Electron E2EはCommercial 33.6秒、Personal 42.0秒でPASS。
  全12言語でアイコン読込、アプリ名を含むアクセシブル名、200%拡大時の操作到達を確認した。
  日本語/英語/アラビア語を目視し、RTLでは配置のみ変わりロゴ自体が反転しないことを確認した。
- 最終全体試験でtranslate-appleのreceipt不一致2件を検出した。実音声起動でmtime rebuildされたためであり、
  正規builderで再生成して資産とreceiptを一致させる。その他の2,345 testsはその時点でPASS（7 SKIP）。

- 最終全体回帰は258 files / 2347 PASS / 7 SKIP、typecheck PASS。両版compileと全資産preflightもPASS。
  Personalのローカルpackageはad-hoc Hardened Runtime署名・deep strict・必須entitlementをPASS。
  app.asar SHA-256=`2259ee9ff39c2f0b85ab3a72ebe2415f9049b1f5f7601ebc08b73ba121c0f975`。
  配布公証・S63実コーパスのrelease gateは今回変更していない。ローカル利用用であり配布readyとは扱わない。
