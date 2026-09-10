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
