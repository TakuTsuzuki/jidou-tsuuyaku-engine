---
id: engine/runlog-hotkey-claim-2026-09-08
type: review
status: active
tags: [ui, ipc]
updated: 2026-09-10
---

# キー取得・競合解除 — 2026-09-08

> **役割**: S60-5の対応表、実測と未確認境界を記録する。
> **更新条件**: 対応アプリ・保存形式・解除手順・取得証拠が変わったとき。

OWNER要求は、初回同意後の既存割り当て変更、設定変更時の確認省略、顧客環境での自動検索。
追加裁定により、競合相手・件数・対応表は顧客画面へ出さず内部記録とする。顧客はキーを選び、結果だけを見る。
顧客に競合アプリ名の特定を要求せず、インストール済み/起動中アプリをOSから列挙し設定を照合する。
通常の組み合わせキーは先の登録が優先される。Fn/右修飾キーのlisten-only監視には排他取得保証がない。

## 対応表と判断の境界

| 対象 | 検出・解除 | 限界 |
|---|---|---|
| macOS Fn/Globe | HIToolboxのAppleFnUsageTypeを0にする | 音声入力のダブルタップ・任意のevent tapの解除保証ではない |
| macOS標準shortcut | AppleSymbolicHotKeysのenabled、keyCode 49、完全一致する修飾maskだけ無効化 | activateSettingsはbest-effort。設定保存成功とOS登録成功を分ける |
| KeyboardShortcuts保存形式 | インストール済みアプリのキー名だけを列挙し、KeyboardShortcuts_接頭辞、carbonKeyCode/carbonModifiersだけを持つJSON文字列を照合。無効値falseを保存 | 公開ライブラリの保存形式を確認。未知形式は無変更で内部記録。起動中は保留し終了後再取得 |
| Aqua Voice 0.19.12 / schema87 | bundle ID、app版、settings.json版、hotkeys配列のkeys/action構造を照合し、一致entryのkeysだけ空にする | 設定をcacheする実装を確認したため起動中は変更しない。他版は未対応 |
| Raycast / Alfred / BetterTouchTool / Karabiner / Claude / ChatGPT / superwhisper / Wispr Flow / ⌘英かな | アプリ名・検証済みbundle IDの候補表で検出し、共通形式が見つかれば照合 | 個別保存形式の自動解除は未実装。存在だけで競合/解除済みとしない |

対応表はfn-listener.swiftのhotkeyAppCatalog/hotkeyAppCandidateNamesと各形式のdecoderが所有する。
ユーザーフォルダと/Applicationsのapp bundle、1段のサブフォルダ、実行中アプリを探索し、
既知bundleはLaunch Servicesにも問い合わせる。ディスク全体・全プロセスのキー所有者を完全列挙する機能ではない。
設定の初回同意結果を保存し、通常起動ごとの既存設定書換えはしない。
通常起動で失敗した組み合わせキー登録と、明示的な取得操作で保留した対応済みアプリの設定変更は5秒間隔で再試行する。
バックグラウンド再試行はPTT監視を再起動せず、長押し中の操作を切断しない。復元操作で再試行と自分のキーを止める。
変更前の項目をuserData/hotkey-preferences-backup.jsonへ保存してから変更する。
復元時は後続編集・起動中アプリを保持する。音声・資格情報・会議内容は検索/backup対象に含めない。

## 確認した実装・実測

Electron公式資料は登録済みの他アプリのキーにregisterが失敗し、unregisterが自分の登録だけを解除することを確認。
KeyboardShortcutsの公式ソースはJSON文字列と無効値false、carbonKeyCode/carbonModifiersを確認。
外部資料の入口は[root source register](../../../docs/sources/SOURCE-REGISTER.md)。
Aqua VoiceはこのMacにある0.19.12の設定schema87と配布コードを読み、空keysが監視対象から除外されること、
設定がメモリcacheされることを確認した。第三者コードは本repoへ複製していない。

12:25の読み取り専用実走で124アプリを列挙。
Aqua Voiceは検証済み形式の対象キーに競合0件、Claudeと⌘英かなは個別形式未対応として検出。
実際のホットキー設定・他アプリ設定の変更、強制終了、配布appの置換は行っていない。
この実走は自動検出の証拠であり、顧客環境での排他取得の証拠ではない。

修正前のnativeテストは未実装commandで失敗。修正後は一時macOS設定ドメインと合成Aquaファイルで、
read-only scan、完全一致だけの解除、未知形式の保持、backup失敗時の無変更、再実行の冪等性、
後続編集を保持した復元を確認。実ユーザーの設定ドメインへ試験値を書いていない。
命名復旧を含む最終全体回帰は237 file / 2183 test PASS、4 skip。並列4で確認した。
それ以前の全体並列実行のpackaging1件は5秒timeout、単独24/24 PASSだった。
最後の検出候補表調整はnative隔離テストで再検証した。型検査とPersonal/Commercial compileはPASS。
競合一覧を表示しない最終UIの関連22件PASS。Personalの実Electron設定画面は日本語・通常幅・200% zoomでPASS。
Commercialは初回ウィンドウが30秒以内に作られず、変更前748ba85でも同じ失敗を再現した。
従ってCommercialの実画面、初回の同意ダイアログ操作、実外部アプリの終了→再取得は未実走。
設定画面操作とnativeの変更/復元をそれぞれ隔離テストで確認した範囲に限定する。
成果物はengine/dist/hotkey-claim/{personal,commercial,evidence}に置く（compile-only）。
稼働中の配布appは置換していない。配布packageは既存のS63実音声コーパス未配置により未更新。

文書チェッカーは今回のリンク追加を含めて実行したが、serverのlanes/v2-build.md参照欠落5件でFAIL。
server文書は変更していない。統合後の製品ルートで再実行した検査は335 Markdown / 236 metadata ID / 2 manifestでPASS、既存の深さ警告84件。
worktree合成ルートでのFAILと、統合後ルートのPASSを区別する。

## 2026-09-10 — カスタムショートカットと独立ウィンドウの相談・承認

以下の相談案は同日のOWNER返答で承認された。境界条件のテストを先行し実装する。現行仕様の正はS60-8/S60-9で、自由配置コクピットはnice-to-haveとして範囲外。
今回の要求は、キーの直接入力による登録、競合の検知、発話補助と会議記録の開始/終了への割り当て。
カスタムコクピットはnice-to-haveとして意見を求められた範囲に留める。

### 確認した現状

- `src/main/config.ts`のショートカットは発話操作Alt+Spaceと字幕Control+Alt+Spaceの固定2件。
  `src/main/runtime/UiIpcRegistry.ts`が登録し、`UserSettings.pttKey`はFn/右修飾キーの有限選択である。
- `src/main/speak.ts`の発話操作は待機中に収録開始、収録中に翻訳・送話、翻訳/再生中に取り消し。
  ショートカット設定を増やす際、この状態依存の動作も明示して受け入れ検証する必要がある。
- 字幕は既に独立BrowserWindowで、位置・大きさを保存し、main所有の会議処理を共有する。
  現行の字幕ショートカットは未開始なら記録も開始するため、「表示だけ」と同義ではない。
- macOSでは全ウィンドウを閉じてもアプリは動作を継続する。完全終了したアプリを
  自身のglobalShortcutだけで起動する機能と、バックグラウンド操作を区別する。
- Electron公式globalShortcut資料を2026-09-10に再確認した。registerは成功可否を返し、
  他アプリの先行登録で失敗する。isRegisteredは自アプリの登録の確認であり、
  全アプリの任意のキー監視・メニューショートカットを列挙するAPIではない。
  情報源の正は[root source register SRC-HK-01](../../../docs/sources/SOURCE-REGISTER.md)。

### 推奨する最初の範囲

「設定 > ショートカット」に、発話補助、会議記録の開始/終了、字幕表示をまとめる。
発話補助は「押して話す → もう一度押して翻訳を送る」を基本とし、長押し方式も選べる案。
翻訳先は「相手の言語」であり英語へ固定しない。マイク遮断と復元は既存の
[CORE-3](../PRINCIPLES.md#core-3)の経路・前提を共有し、翻訳失敗時は原文を自動送話しない。
会議記録の開始/終了は同じキーで切り替え、キーリピートや処理中の連打で重複開始・停止させない。
開始・終了の結果はアプリ名とアイコンを伴う既存の状態表示へ反映する。

登録欄を押し、実際のキーを入力して候補を表示する。Escで中止、明示した解除ボタンで割り当てを消す。
登録中は候補キーで音声操作を実行しない。自アプリ内重複、既知の予約キー、OS登録失敗をその場で示し、
新しいキーが使えなければ以前の有効な割り当てを保つ。
文字キー単独は通常入力を奪うため受け付けず、組み合わせキーとFn/右修飾キーの専用操作を扱う案。
Fn等は「1回押し/2回押し/長押し」を明示的に選び、同じキーに即時1回押しと2回押しを重ねない。
入力監視の準備状態と、OSへの組み合わせキー登録結果はそれぞれ実際の可用性に従って表示する。

競合については「登録成功=全アプリと競合なし」とは表示しない。
他アプリのメニュー内だけの割り当てや独自event tapまで完全検知する保証はできない。
既知競合と確認できない範囲を分け、必要な場合だけ試し押しの導線を出す。
新しい登録操作は、競合時に別キーを選ぶ方式を推奨する。
これは従来の「初回同意後に対応アプリの割り当てを自動変更する」OWNER裁定から変わるため、
当初は未裁定としたが、その後OWNERがこの仕様での実装を承認した。新規登録の自動claimを廃止し、旧backupの明示復元は保持する。

習慣化には、任意のログイン時起動とバックグラウンド待機を組み合わせる案が適する。
待機だけでは収録もクラウド利用も始めず、ショートカットによる明示開始と既存のクラウド同意を守る。

### 独立ウィンドウの段階案

優先順はカスタムショートカット、発話補助の小窓、字幕/議事録との独立表示、自由配置の順とする。
必要な窓だけを開いて位置を記憶する構成で、まず日常の使い分けを満たす。
窓を増やしても会議sessionと音声処理の所有者は一つに保ち、二重収録・二重課金を作らない。
「発話補助だけ」の利用は、単に字幕を隠すこととは区別し、不要な相手音声処理を開始しない構成を検討する。
自由なドッキングやレイアウト編集を先行実装する必要性は、独立窓で解けない利用場面を確認して判断する。

実装時の受け入れ観点は、再起動後の復元、登録失敗時の旧キー維持、アプリ内重複、キーリピート、
設定中の誤発火防止、入力監視なし、別アプリ前面、発話の取り消し/失敗時のマイク復元、
会議停止中の再開始防止、Core 12の文字・キー表記・RTLと非既定言語ペアを含める。

この相談段階では文書追記だけを行い、コード・インストール済みアプリ・ユーザー設定は変更していない。
rootと本worktreeの文書検査は同じ既存エラー1件(server BASIC-DESIGNからDETAILED-DESIGNへの
見出し参照切れ)でFAIL。今回の追記に起因する追加エラーはなく、`git diff --check`はPASS。

## 2026-09-10 — 承認仕様の実装と境界検証

対象は`codex/shortcut-design`（基点`3ecb959`）、root契約は`codex/shortcut-contract`。
実装の正はS60-8/S60-9。新しい依存packageは追加せず、既存Swift helperのCarbon登録、
共通Speak、既存journal、限定preloadを再利用した。旧自動claimの起動・設定経路は撤去し、
バックアップからの明示復元だけ残した。

### 受入境界と修正

- キーを押して候補を作り、主キーと修飾キーをすべて離してから保存できる。設定中は音声操作を
  抑止する。IME/repeat、無効キー、予約キー、アプリ内重複、native占有、保存失敗、古い応答、
  renderer消失、capture開始の遅着を試験した。物理キーcodeを保存するため入力言語を変えても
  押す位置を維持する。Fn等の単独監視と通常comboのOS登録は別の準備状態として扱う。
- 会議キーの連打は進行中の1操作へ合流し、開始直後の意図しない停止を予約しない。
  開始/停止の失敗後は次の操作で再試行できる。字幕キーは表示だけを切り替える。
- 独立レビューでは、監視成功と権限失効が同じ出力に届く順序、旧キー解放時のresetで
  新登録まで無効になる順序の2反例を追加し、RED→GREENを確認した。
  `shortcutIndependentReview.test.ts`、`/tmp/shortcut-independent-{red,green}.log`が証拠。
- 長押し解除が準備を取り消すこと、確定後に追加PCMを受け付けないこと、古いSTT flush失敗が
  新発話を取り消さないことを先行反例で修正した。取消・失敗・再生結果はidleの任意terminalへ
  投影し、初期待機や空入力を再生成功にしない。
- 単独発話は相手の取得・STT・live・自動議事録を開始しない。最初の発話で既存形式の独立記録を
  開き、原文・訳・未送出・訳の再試行を保存する。直前会議のjournalは変更しない。
  会議開始・Resetの権限待ち/保存待ち区間は新規単独発話を止め、発話取消と記録終了を待つ。
  経路復元に失敗した停止ownerは成功するまで保持し、再Stopが空振りしない。
- 単独発話の独立3反例（Reset、権限待ち中の割り込み、復元失敗からの再試行）と
  実admissionの2反例を追加した。修正後の関連13 files / 209 tests PASS。
  12個の発話側guard変異はすべて期待したREDを検出し、ソースを復元済み。
  native側もrepeat/修飾comboの変異で検出を確認した。
  `/tmp/shortcut-speak-final.log`と`/tmp/standalone-independent-red.log`、
  `/tmp/shortcut-speech-boundary-evidence.md`に実行内訳がある。独立の再確認で追加所見なし。
- 設定、小窓、字幕はCore12を使い、RTLでもキー記号の順は保持する。小窓はアプリ名/アイコンを
  表示し、閉じる操作は表示だけを閉じる。実行中も取消でき、本体を閉じても別の録音所有者は作らない。
  rendererの隔離描画は12言語×4状態×100/200%=96画面でkeyboard到達と横overflowなしを確認。
  証拠は`test-results/shortcuts/ui-layout/`。この96画面は最終のbidi属性・仮想マイク警告文修正前であり、
  最終文面は後続の実Electron検証とcopy coverageを正とする。

### 環境と保証の範囲

macOSの同一端末、Node 20.19.3、Electron 41.7.1。UI/nativeキー検証は一時プロファイルを使い、
実マイク・外部API・OWNERの会議本文を使用していない。native登録試験は実OSの先行占有・解放・
Carbon押下/解放を確認し、他アプリの設定は変更しない。

ログイン時起動はpackaged版だけがOS設定を変更する。背景起動フラグで窓・会議・発話が勝手に
開始しないことを実Electronで確認するが、OSへのログイン項目登録と実ログアウト/ログインは別の
実機境界である。根拠は[root情報源 SRC-HK-03](../../../docs/sources/SOURCE-REGISTER.md)。
他アプリの独自event tapやメニュー内ショートカットまで完全な競合検知とは主張しない。

本作業は既存のS63翻訳遅延gateや署名・公証の判定を変更しない。
配布package、インストール済みapp、OWNERのショートカット設定はこの検証で置換していない。

### 単独発話の実音声受入で残った境界

`npm run test:e2e:standalone`を追加した。通常のUI parityとはconfigを分け、
実機試験だけが明示的にローカルモデル・NinjaMicを要求する。新規userDataと合成中国語、
実マイクOFF、外向き通信禁止でPersonalを起動し、モデルready・言語適用・翻訳資産installedを確認した。
Chromiumの二重Seatbeltを避けるため試験instanceだけ`--no-sandbox`を使い、外側OS sandboxは維持した。

最終結果は**未達**。本番`runAudioSelfTest()`が`unavailable`を返して開始を拒否した。
既存`audio-feed`をNinjaMic 16chの受信だけに限定して実走したところ、sandboxあり/なし双方で
`AudioOutputUnitStart failed (OSStatus 2003329396)`、exit 1、受信0 bytesだった。
このnative受信起動境界が原因で、追加した通信制限だけの問題ではない。
driver/coreaudiodの再起動・交換・TCC変更は行っていない。
audio-monitorの`ok:true`だけでは開始成功の証明にならず、PASSの根拠から除いた。

同じ試験では、中国語→日本語が既存catalogの未提供pairとして拒否され、提供対象の中国語→英語へ
切り替えるとNinjaMic自己診断まで進むことを確認した。catalogのqualification境界は変更していない。
全観測でListen/音声保存はOFF、remote取得/STT消費・Speak入力/TTSは0、segmentsとjournalは空。
これは未準備時に開始しない証拠であり、実音声の成功・マイク復元の完走証拠ではない。

直接結果は`test-results/standalone-speech/personal/{preparation.json,observations.json,native-feed-probe.json}`、
最終REDは`/tmp/standalone-e2e-personal.log`。試験の詳細は`/tmp/standalone-speech-e2e-handoff.md`。
ドライバ自己診断が通る状態で対象版をcompileし、他の音声試験を止めて
`JIDO_EDITION=personal npm run test:e2e:standalone`を再実行する。
この1本が、単独収録→合成PCM→訳/TTS→仮想マイクRMS→Stop→別journalでCancel→収録中Quit、
原文/訳保存、以前の記録不変、相手経路未起動、既定入力の復元、既定出力不変を検査する。
全完走した場合だけ`result.json`を作る。今回は後段へ未到達であり、送達成功を主張しない。

### 最終ソースの回帰・ビルド

- `npm test -- --maxWorkers=4`: **267 files / 2,426 tests PASS、既存7 skip**
  （17:10 JST、`/tmp/shortcut-full-final.log`）。旧globalShortcutを参照した終了順序テストは、
  新native所有者のdisposerへ更新し、終了期限を先に設定する同じ保証を維持した。
- `npm run typecheck`、`git diff --check`、required native helperのソース/バイナリreceipt検証はPASS。
  開発起動によるtranslate-appleの自動compile後は通常buildスクリプトでreceiptを再生成した。
- Personal/Commercialの最終compileは両方PASS。
  `JIDO_EDITION=<edition> npx playwright test --config playwright.language.config.ts tests/e2e/shortcuts.e2e.ts`
  も両方PASS（Personal 10.4秒、Commercial 9.6秒）。実キー候補の解放待ち・登録・重複/予約拒否・
  小窓の権限限定・フォーカス維持・字幕の暗黙収録なし・Core12/RTL/200%・再起動後の保持・
  背景起動時の窓/収録/発話未開始を確認した。証跡は`test-results/shortcuts/{personal,commercial}/`。
- root/engineの文書検査は同じ既存1件でFAIL。
  `server/docs/v2/BASIC-DESIGN.md`から`DETAILED-DESIGN.md#56-区間確定write_usage_facts_batchmodeclose`
  への見出し参照切れであり、本変更の追加エラーはない。serverは変更していない。

compile-only成果物は`dist/shortcuts/{personal,commercial}/out`、各ファイルhashは同階層の`sha256.json`。
動作本体bundleのSHA-256はPersonal `7f14fb778f5129cba33b70014655fbfb190ff17d1b15647cabce0d272f751268`、
Commercial `f69afcd0a88fd892b7d384df74158a45b0a815dfa9b635b451809cab45d8b7f2`。
これは署名済み配布appのhashではない。現インストール版は変更していない。


## 2026-09-10 NinjaMicを含む起動・再接続の修復

OWNERがドライバを含む製品全体の修復を依頼。17:27 JSTの実機再現では
`audio-feed`が受信0 bytesで`AudioOutputUnitStart OSStatus 2003329396`を返し、
coreaudiodもremote driverのStartIO失敗を記録した。入力専用AUHALでの一時probeも同じ失敗。
当初の「NinjaMic起動エラー」はこの受信開始境界を指し、音声の完走は未確認だった。

installed driver SHA `b0eab387a01026af9d1a5ab4dfffbf2ef3346a9693bdf8cb97adb331fe70c436`と
旧開発buildを、SDKのC構造体でfactory→Initialize→Add/Start/Stop/Removeに通した。
単発のABI試験は両方成功したが、ID 0、Remove後の同ID再登録、1,025回目の異ID登録を拒否した。
実装上は33個目の同hash登録も拒否する。試験は隔離プロセス内で行い、物理マイクを開いていない。

修復のdriver正本は`drivers`の`codex/ninjamic-lifecycle`（base `250603c`）。
同時登録数で上限を管理し、静止したRemove後だけslotを再利用する。
callback入口とadmission前後のgeneration照合、停止timeout完了前のStart拒否、
旧Stopが新writerのreceiptを消さない解放順を、実経路の反例と独立レビューで確認した。
UIDとnmws/nmwd/nmwr wire layoutは変更しない。

初期調査ではclient ID 0受理を提案したが、SDK Constants節のHost専用定義を見落としていた。
独立レビューで訂正し、engineのアプリwriterはID 0を拒否する元の境界を維持した。
自己診断については、診断前の音・途中のfeed/player失敗・player異常終了を成功判定から除外した。
診断メーターは全CoreAudio statusを検査し、callback未到着を実際の無音と区別する。
既存のraw音声や会議本文を追加保存・外部送信していない。

ローカル確認:

- driver全41 tests、SDK同ID256回/異ID4,096回のlifecycle PASS。
- driverの修正前反例、generation競合、停止再試行、receipt消去の反例はRED→GREEN。
- native/TSの所有者検証と自己診断の5失敗経路をRED→GREEN。ID 0正例はSDK誤読と判明し、最終試験ではown PID/generationでも拒否する負例に訂正する。
- monitor 29 testsと4ガード変異を確認。
- engine全269 files / 2,471 tests PASS、既存7 skip（`/tmp/ninjamic-engine-full.log`）。
- 追加した複数reader＋writer交代の実HAL試験は、旧installed driverで起動エラーを再現してRED。

署名前の検証済みdriver binary SHAは
`c46fd645238c87994c3ebbe693577453cd1a457319bf0ce90008edaa49c4357e`。
OWNERは同じDeveloper IDでのローカル署名・差し替え・CoreAudio再起動を明示承認。
旧driverは`/tmp/ninjamic-rollback.json`記載先へ保存し、元SHA一致を確認した。
**この段階では修正版の実HAL完走をまだPASSにしていない。導入後の結果を以下へ追記する。**

詳細証跡は`/tmp/ninjamic-startio-independent-review.md`、
`/tmp/ninjamic-startio-probe-results.json`、`/tmp/ninjamic-lifecycle-sdk-green.log`、
`/tmp/shortcut-audio-monitor-evidence.md`。恒久再実行入口はdriverの
`mac/harness/run-client-lifecycle.sh`とengineの`tests/e2e/virtualMic.e2e.ts`、
`tests/e2e/standaloneSpeech.e2e.ts`である。


### 導入後の追加切り分け

OWNER承認後に同Developer IDで署名し、HALへ差し替えてCoreAudioを再起動した。
中間driverの導入hashは`a2652f9db1fd57d1c5883c9b8a0fc99cf14cbe95bcc3d8be9a32f81bc9887c38`。
`audio-feed`の入力開始が成功し、入力専用AUHALでも2秒間に54,400 bytes受信した。
一方、実通し試験が次に到達した再生側で16ch形式の生成失敗を検出した。
AVAudioFormatはchannel数だけのinitializerでは2ch超を受理しないため、実SDKの反例を追加し、
DiscreteInOrderを明示した。raw入力も不要な出力接続を外した。

その後、入力専用clientだけで`nmws`がOwnedになり、同readerのPIDと増加counterを返すことを実測した。
WriteMixをアプリwriterの起点とする前提が誤っていた。実HALの混合後callbackは
input-only clientでも駆動される。これを直接反例化した`virtualMic.e2e.ts`は
「readerのみならVacant」でREDとなり、clientごとのMixOutputへ修復を進めた。

また、音量はscalar 0.35340774 / −41.3819046 dB、入力PNの0.5に対するpeakは
0.004264566だった。値はgain倍と一致し、全信号が0だったという推定を訂正した。
既存ハーネスのmatched=0はprefix未検出時の結果であり、無音の証明ではない。
ハーネスはdirectionを明示し、peak/nonzero/nonfiniteを記録するようにした。
NinjaMicだけを標準音量1へ修復後、2秒の16ch PNはlatency 1,536 frames、
1,511,424 samples一致・mismatch 0・dropout 0でPASSした（現在の物理入出力設定は保持）。
volume変換propertyが読み書きと異なる二次曲線だった不整合も確認した。
OSがこの変換順を使って音量を低下させたという因果までは未観測である。

証跡: `/tmp/ninjamic-input-only-after-install.json`、
`/tmp/ninjamic-input-only-diagnostics.json`、`/tmp/ninjamic-reader-ownership-red.log`、
`/tmp/ninjamic-volume-current.json`、`/tmp/ninjamic-direction-unity-loopback.log`。
追加native/自己診断/Personal公開境界の7 files / 90 tests PASS。
最終driverでの複数reader・送信交代・単独発話の結果は次段で記録する。


### 0.1.1導入・更新境界と残る実音声失敗

0.1.1/build2の通常版を同Developer IDで導入し、署名のstrict検証と既定入出力の保持を確認した。
導入済みbinary SHAは`e4c0737e2ffdd6f982be8db80433a0117c97d34820ed6f12ca783121751caffd`。
実HALでreaderのみのnmwsはVacantとなったが、続くaudio-playは
`nmws writer is not owned`で停止した。raw IOProcの2秒試験も
emittedFrames 96,256に対しcapturePeak 0でRED。MixOutputの到達とclaim前の拒否を
区別するcontent-free一時probeで切り分ける。入力開始回復を送話完走と同一視しない。
証跡は`/tmp/ninjamic-reader-ownership-final.log`、`/tmp/ninjamic-final-native-loopback.log`。

更新機構はbundle IDだけを見て旧版を見逃す欠陥を修復した。driver Info.plistの版を
engineへ投影し、確認前後・installer直前・実pkg生成と配布入口で同じtupleを照合する。
関連engine 6 files / 65 tests、driver guard 17例、実pkg verifier 6例がPASS。
配布fixtureも2正常経路、95負例、rollback precommit保存9例、rollback 2経路がPASSし、
独立レビューで追加重大所見なし。これは外部署名broker、公証、実音声の合格ではない。
証跡は`/tmp/ninjamic-update-driver-factory-green.log`。


### コーパス試験の時刻計測

既存4ファイルのOWNER承認済みローカル試験は、silent-near-endのみclock_skew 15.491166 msでRED、
double-talkはPASSだった。外部送信0、フレーム欠落0、翻訳失敗0。
調査すると、二つのsendAudio完了後の時刻差を入力受付差として扱っており、
後段の同期処理時間を誤加算する一方、先段の処理で実際に生じた受付差を見逃していた。
既存playPairを既存libへ移して直接試験し、実際の入口時刻へ計測を揃えた。
合成の偽陽性/見逃し2件でRED→GREEN、関連19 testsと合成2シナリオ・型検査PASS。
5 msの基準は維持。同一4ファイルの再走は両シナリオPASS、clock skewは1.761125/0.400167 ms、
フレーム欠落・process leak・本文出力・外部送信は0。元の15.49 msを生じたOS/GC等の原因は未確定である。
実ファイル再走の証跡は`/tmp/ninjamic-owner-corpus-clock-fixed.log`。
証跡は`/tmp/ninjamic-corpus-clock-review.md`。

### ビルドとパッケージの検証

通常driverソースは`5085fc8`へcheckpointし、別worktreeから正規materializerで
0.1.1/build2のローカルunsigned pkgを生成した。系譜・実payloadの版検査PASS。
pkg SHAは`c208f8696b8fb877970f21dec275ee0beb50cdf36d893894fef61c34afbe6c9e`、
`distributionAllowed=false`。署名済み導入候補には触れていない。
Personal/Commercialの最新sourceコンパイルとtypecheckはPASS。
配布appの更新と単独発話の実音声完走は未完であり、マージも保留する。

最新pkgを同梱した全回帰は273 files / 2,522 tests PASS、既存7 skip
（`/tmp/ninjamic-engine-final-regression.log`）。途中で見つかった2件は、
初期snapshot未取得中の無効selectを操作するUIテストと、native fixtureの2秒起動期限だった。
それぞれ順序制御・合成起動遅延でRED→GREENを確認し、製品の期待値を緩めず修正した。
文書検査は既存server見出し参照切れ1件でFAIL、本変更の追加違反なし。

Personal/Commercialはcompileだけでなく、最新native helper・Whisper資産・NinjaMic pkg・
版ごとのbundle混在検査を含むpreflightもPASSした。
証跡は`/tmp/ninjamic-personal-preflight.log`、`/tmp/ninjamic-commercial-preflight.log`。
本体appの差し替え、単独発話実機、mergeは送話経路の解消まで保留。
一時HAL probeのOS管理者認証待ちで、現時点の導入版/復元候補は上記e4c0737e…の通常32byte ABIである。


### 元版との比較で復旧範囲を固定（2026-09-10）

OWNERの指示に従い、アプリを変えずdriverだけを元の署名済み0.1.0へ戻して比較した。
元版SHA `b0eab387a01026af9d1a5ab4dfffbf2ef3346a9693bdf8cb97adb331fe70c436`。
UID501の実PN loopbackは94,464 matched frames / 1,511,424 samples一致、mismatch/dropout/nonfinite 0、
latency 1,536 frames、peak 0.5でPASSした。一方、同じinstalled appの自己診断は失敗し、
実installed helper＋fixed PcmPlayerを直接起動すると `invalid input format`→EOF→exit 1を再現した。
したがってMixOutput変更によるdriver回帰と、アプリ側の形式・所有権bootstrapの問題を分けて修復する。

一時probeのWriteMix到達564/MixOutput到達0はroot実行であり、user-modeのReadInput到達を
証明しない。元版のuser-mode実音声と比較せず、ReadInput不良を断定してはいけない。
旧app全体のdowngradeは採用せず、旧mono PCM経路だけを現appへ戻した。
この経路はnmws/nmwdを開始条件にせず、local playbackを相手送達証明へ昇格しない。
リング30秒・producer側の有界背圧・入力失敗の非0終了を維持する。
5 RED→関連69 tests PASS。正規buildしたhelperと元driverで、reader2本＋自己診断readerを
開いたままwriterを3回交代し、全回で実テスト音を受信した（virtualMic E2E PASS）。

追加レビューで、背圧中にgraceful endすると受付済みの末尾をclearする反例を発見した。
既存flush終端処理へまとめ、全pending→EOFの順を守る。取消は即破棄し、終了待ちの遅着と
旧世代のwritable/drained通知を拒否する。1 RED→関連54 tests PASS。

復旧候補driverは`6e40a3f`、0.1.2/build3。ReadInput/WriteMixへ戻し、client枠再利用・
停止競合・volume変換の修正は保持した。Rust45 tests、実SDK C ABIの4,096 lifecycleと
full-mix合成入出力PASS。アプリ所有権の保証を合成HAL contextの結果で代替しない。
同梱pkgは別clean worktreeから生成し、SHA
`55b57b45d7be2da3b1d076ce733c23b24a028d0bc9bfc880d7acb95cd75d839c`、
unsigned-local / distributionAllowed=false。署名済み実機候補は
`ec3dcb2a5dd71ec0aa73f9fc8503cc6b6e9e6b935df424e96d63933580a68ebc`。
更新guardは既知0.1.0/build1と0.1.1/build2を受理し、未知/将来tupleを拒否する。

証跡: `/tmp/ninjamic-restored-original-user-loopback.log`、
`/tmp/ninjamic-installed-player-check.json`、`/tmp/ninjamic-original-driver-recovered-player-e2e.log`、
`/tmp/ninjamic-raw-recovery-green.log`、`/tmp/ninjamic-raw-drain-green.log`、
`/tmp/ninjamic-build3-sdk-green.log`。復旧版の実機と.app検証結果は以下に追記する。


復旧版0.1.2を同Developer IDで導入し、既定入出力のUID保持とstrict署名一致を確認した。
PN試験は92,928 frames / 1,486,848 samples一致、mismatch/dropout/nonfinite 0、peak 0.5でPASS。
高負荷下の複数reader自己診断はno-signalだったが、全native単体試験の終了後は同一binaryで
writer3回交代すべてPASSし、終了後nmwsもVacantだった。
診断は再生helperの起動を待たず観測窓900msを開始していたため、遅い起動の合成反例を追加。
実helperのraw起動成功通知（fixedではroute ACK）からonReadyを投影し、受信と再生の準備後だけ
トーンと観測を開始する。窓や閾値は変更せず、準備timeout/途中失敗はunavailable。
9 RED→関連35 tests・型検査PASS。実負荷下で遅れた正確な起動時刻は未測定であり、因果を断定しない。

全体回帰は末尾欠落修正・更新版整合まで274 files / 2,539 tests PASS（既存7 skip）、型検査PASS。
無制限worker時のaudioFeed fixture起動期限2秒はSIGKILLとなり、単独14件はPASS。
期待値を変えずworker4で全体を再走して合格した。onReady追加後の関連検査は上記別記録である。
初回.app buildのOWNER corpus gateはnative全回帰と並行してREDとなったため、
全重い試験を止めて同じ基準で単独再走する。clock_skew 101.278msとdouble-talkの
remote transcript/translation digest不一致を消して扱わず、初回logも保持する。
フレーム欠落・翻訳失敗・process leak・外部送信・本文出力は0だった。

証跡: `/tmp/ninjamic-build3-install.log`、`/tmp/ninjamic-build3-user-loopback.log`、
`/tmp/ninjamic-build3-recovered-player-e2e.log`、`/tmp/ninjamic-build3-recovered-player-recheck.log`、
`/tmp/ninjamic-selftest-player-ready-green.log`、`/tmp/ninjamic-recovery-final-tests.log`、
`/tmp/ninjamic-recovery-personal-build.log`。


単独でのOWNER corpus再走はsilent-near-endがPASS（clock skew1.508083ms）となったが、
double-talkはremote transcript/translationのdigest不一致で停止した。me側・PCM入力hashは一致し、
欠落・翻訳失敗・process leakは0。今回の送話差分でreplay/STT/translate/configは変更していないため、
同一final WAVの再推論との比較で検査の不安定さと品質退行を分ける。基準・manifestは変更しない。

再生helperの準備待ち修正後、短音の複数reader/3回writer交代はPASSした。
35秒burstは84万frameを受付・drainし、背圧87回、途中終了・helper残留・既定デバイス変更は0だった。
ただし880Hz末尾検出が先頭440Hz区間でも成立し、末尾の時刻条件はFAILした。
カウンターだけで全音声受信の証拠にせず、周波数・resample・検出条件を切り分ける。


Whisper境界の追加診断では、double-talkのremote final 4区間中1区間に限り、同一WAV・
同一form・同一serverへ3回渡してraw/normalized textが3種類になった。検出言語は同じで、
残り3区間は同一だった。本文を外部へ出さず、ローカルの許可済み診断領域へ記録した。
この非決定性は時刻がdigestへ混入した結果ではなく、同一推論入力から発生している。
追加推論を直列挿入した観測runは通常runnerの期限を超えたため、gateのPASSへ代用しない。
今回のplayback差分でSTT/translate/replay sourceを変更していないことも確認した。


固定whisper.cppの`--no-fallback`が推論設定へ反映されないことをsourceで確認し、
requestにtemperature_inc=0を明示する候補を保存WAVでA/Bした。
inc0は3回同一結果になったが、従来約16語から123語へ膨張したため不採用とした。
候補source/testsの差分を完全に戻し、golden/manifestも維持した。
非決定性を消すことを品質改善と同一視しない。本文なし記録は
`/tmp/whisper-temperature-rejected-findings.md`と同metadata JSONに保存した。

短い音の比較では、16k/48k両方で正しい周波数を受信したが、約88%がゼロだった。
旧known-live helper `557c6f1`だけを/tmpへcompileし、同じ0.1.2driverで比較したところ、
旧helperも87.8%、現helperも89.0%程度のゼロ率で、双方のカウンターは全量drainだった。
新SPSC固有と断定せず、共通するdriverと入力フォーマット/時刻境界へ切り分ける。
旧app本体は一度も起動せず、ユーザー設定・録音設定・履歴には触れていない。
証跡は`/tmp/ninjamic-helper-ab-summary.json`と両詳細probe JSON。

入力helperを/tmp限定で計測すると、AUHAL初期化後のdevice Input/1は48k/16ch、
client Output/1は48k/monoで、実Render結果も512frames/1buffer/1channel/2048bytesだった。
16chをmonoとして読む取り違えは観測されず、ゼロ長は主に464+n×512 samples、
16sample位相の非ゼロ率は均一だった。512frame周期の一部だけ届く時刻境界を追加観測する。
証跡: `/tmp/ninjamic-feed-format-summary.json`。現状の短音・PN成功を連続音声の復旧完了と
扱わず、root compatibility/product-releaseの状態も連続音声FAILへ訂正した。

35秒E2Eの880Hz末尾判定は、途中で切れた440Hzの漏れを誤検出しないよう、
440Hzに対する優勢と連続500msを要求する。加えて開始0.3秒〜33.7秒のprefixを32秒以上
観測し、50ms窓を跨ぐ5ms超のexact-zero runを拒否する。振幅閾値は追加していない。
正常440/880と512frame周期の48frame有音（末尾だけは正常）を16k/48kで比較し、
後者が旧条件では通るREDから検出可能なGREENへ変更。純2 tests PASS、実35秒再走は
ドライバー修正後に行う。`/tmp/ninjamic-prefix-continuity-{red,green}.log`に証跡を保存した。

一時ドライバーでcallback時刻・受付status・read無効理由を固定容量へ計測した。
最初の実行はcwd不一致で音声開始前に停止。次のroot→sudo -u実行はReadInput0回かつ
全無音となったため、通常実行の欠落を説明する証拠には使わない。双方ともtrapで
署名済み0.1.2/build3（SHA256 `ec3dcb2a5dd71ec0aa73f9fc8503cc6b6e9e6b935df424e96d63933580a68ebc`）へ復元した。

管理者側は一時差し替え・最大60秒後の復元だけに限定し、音声とgetterを通常の親processから
直接実行したところ、ReadInput661回/WriteMix661回を取得して約92%無音を再現した。
HALは連続区間を渡していたが、client940の15,780framesだけ受付、941の146,076framesと
952の8,128framesは`nope`で拒否。write span内の未被覆152,804framesとread tag missが
完全一致し、受付済み区間のread成功15,712framesとも一致した。時刻shiftではなく、
分割されたfull-mixをclient lifecycle照合で拒否する経路を次に特定する。
記録overflow/incompleteは0、音声helper残留0、既定入出力不変、終了後のdriver hash一致。
証跡は`/tmp/ninjamic-mix-gap-user-decoded.json`、`/tmp/ninjamic-gap-user-tone.json`、
`/tmp/ninjamic-gap-probe-user-run.log`。一時計測ABIは製品sourceへ入れていない。

driver修復は0.1.3/build4 `eb9262f`に固定した。HAL装置全体のI/O世代と個別contextの
資格診断を分け、正常な分割full-mixを受け付ける。PCM入力検証、mute、absolute frame tag、
clockとrelease/acquireは維持した。境界4件のRED→GREEN、lastStop timeoutを含む50 Rust tests、
SDK実ABI、独立レビューの証跡はdriver [VERIFICATION §14・修復時の固定版](https://github.com/TakuTsuzuki/jidou-tsuuyaku-drivers/blob/dff6beadc736d26b181aa8f3d0404d56aa47d0cc/docs/VERIFICATION.md#14-2026-09-10ローカル修復の実機到達点)が所有する。

engine `df734c3`の全体回帰は、通常実行権限で274 files / 2,550 tests PASS、7 skips。
残るpackaging 2件は期待版4に対して旧素材3だったため失敗した。canonicalなdriver `eb9262f`から
生成したpkgとlineageを反映するとpackaging全24件もPASSした。条件や期待値を緩和していない。
最初のsandbox実行はSwift cache、Carbon、localhostアクセスの拒否で失敗しており、製品不具合の
証拠として混同しない。ログは`/tmp/ninjamic-recovery-final-unit-unrestricted.log`と
`/tmp/ninjamic-recovery-final-packaging.log`。

今回のローカル修復appは、既存のPersonal正規exportにある`build-personal.sh`経路で生成する。
素材・edition混入・lineage・preflight・署名検査はそのまま実行し、新たなgate skipは設けない。
engineのOWNER corpus配布gateは前述の推論非決定性で未合格のまま残し、ローカル修復buildを
公証済み配布や一般releaseの合格へ読み替えない。Personal exportは`df734c3`の435 managed files、
digest `4e7d1487436e58dc4f36850c18654fb80d9788f70001fc18451c1fe32879d22e`を使用する。

修復版の実HAL試験は4 PASS（43.3秒）。35秒の840,000入力framesをすべてdrainし、
前半33.4秒の最大連続ゼロは1 sample、末尾880Hzは20連続窓、2 readerを維持した3回の
writer交代も成功した。詳細指標はdriver VERIFICATION §14を参照する。

Personal/Commercialの単独発話E2Eも合格した（27.1秒/28.9秒、各2 tests）。
非適格zh→jaの開始拒否、zh→enの端末内STT・翻訳・TTS・独立NinjaMic meter入力、
取消/終了後の既定入力復元、独立journalの保存を検証した。外部通信と物理マイクは無効化した。
初回Personal試験はTTSが56,604framesを実再生したにもかかわらず、streaming専用flow counterを
待ってタイムアウトした。判定を新しいme segmentに紐づくTTS終端へ訂正し、旧発話・失敗終端・
TTS生成のみ・streaming counterのみでは合格しない対照を追加した。独立meterの音声受信条件は維持した。
証跡は`/tmp/ninjamic-build4-{personal-standalone-final,commercial-standalone}.log`。

2026-09-10 13:38:56 UTC、既存appを完全バックアップして`/Applications/自動通訳くん.app`へ
ローカル修復版を導入・通常起動した。app.asar SHA-256は
`9ac52b7d41ce73bad6f88654dafc4eefaede80660ec274d79de9560d0ce9364c`、deep strict署名検査PASS。
元appは`/Applications/.jido-recovery-qmv1rma2/previous.app`、元driverは
`/Library/Audio/Plug-Ins/.ninjamic-build4.gEMhSy/original.driver`に保存した。
設定・会議履歴へスクリプトから変更を加えていない。

導入直後の自己診断はmacOSのマイク許可待ちでunavailableとなった。
13:48:08 UTCのTCCログで本人操作による当該appへのMicrophone許可を確認後、通常起動した
appの設定→音声→自己診断で「アプリ→仮想マイクの経路は正常です」を確認した。
OS権限のリセットや書換えは行っていない。Fnの設定は保持されたが入力監視許可が必要と表示される。
クラウドAPIキーは未設定のため実provider同時通訳は未試験で、上記の端末内試験と混同しない。
導入receiptは`/tmp/jido-recovery-app-install.json`、全bundle/hashのreceiptは
`/tmp/personal-restored-df734c3-app-receipt.json`、最終デバイス状態は
`/tmp/jido-installed-recovery-final-audio-status.json`に保存した。
