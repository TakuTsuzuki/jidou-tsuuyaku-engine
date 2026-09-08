---
id: engine/runlog-hotkey-claim-2026-09-08
type: review
status: active
tags: [ui, ipc]
updated: 2026-09-08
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

