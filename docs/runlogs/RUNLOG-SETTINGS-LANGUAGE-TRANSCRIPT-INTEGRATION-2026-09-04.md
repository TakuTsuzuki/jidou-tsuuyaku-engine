---
id: engine/runlog-settings-language-transcript-integration-2026-09-04
type: review
status: active
tags: [ui, settings, translate, minutes, billing, e2e]
updated: 2026-09-10
---

# Settings、表示言語、字幕表示の統合

> **役割**: Settings再設計の現行候補へ、独立した言語選択、再翻訳scheduler、発言ログ表示、Commercial account journeyを統合した実装・検証証拠を残す。
> **更新条件**: 対象差分、画面証拠、検証結果、未確認事項が変わったとき。
> **仕様の正**: engineの現行挙動は[SPECS](../SPECS.md)、製品横断journeyは[root USER-JOURNEYS](../../../docs/product/USER-JOURNEYS.md)、価格は[root PRICING](../../../docs/business/PRICING.md)を正とする。

## 統合対象と制約

- 統合先はengine `5da37fa8ebf217a1c6d92bed13cb4a8666d4d856`上の共有dirty working treeである。
- 統合元はrepo内worktree `.worktrees/language-caption-ui-v2`、branch `codex/language-caption-ui-v2`、commit `3a2b546b54055bdb6544fbf21aeaa29a16231e06`、tree `5aedde4ea65bfc1427a8d8da43787e36e231dd6b`である。
- commitをcherry-pickしていない。現行候補に既にあるCore-12、same-language、Boost/audio teardown、共通themeを保持し、不足していた純関数、scheduler、型、test、E2Eの意味を手作業で移植した。
- 進行中のPersonal app、meeting、音声capture、AEC、audio helper、YouTube、`/Applications` artifactを停止、再起動、変更していない。実画面検証は使い捨てprofileのtest processだけを使った。
- 共有treeには本作業以前から他の変更があるため、本統合だけを含むcommitは作成していない。

## 実装したjourney

### アプリ表示言語と会議言語

- 初回起動を言語wizardで止めず、OS localeを即時採用する。日本語OSは日本語、それ以外は英語で開始する。
- Settingsの「アプリの表示言語」で`システム設定 / 日本語 / English`を変更できる。
- アプリ表示言語と、会議で使う「自分の言語 / 相手の言語」は別state、別保存項目である。表示言語変更は会議言語を変更しない。
- 自分と相手のselectorは完全に独立し、片側変更でswapしない。同一言語pairも保存・復元できる。
- cockpitとcaption windowは限定IPCで同じ表示言語設定を読む。変更は両windowへbroadcastし、Setup Guide、状態通知、system issue、話者名、料金、tooltipを含むcustomer-facing chromeへ反映する。
- macOSネイティブのheader/pane/history/text context menu、folder picker、driver setup、OS通知も同じ表示言語を使う。rendererだけ英語でnative menuは日本語、という分断を残さない。

### 既存字幕の再翻訳

- 会議中の自分／相手の会議言語変更は、確定済み発話をnewest-firstで再翻訳する。
- 新着live発話は未処理の過去backfillより優先する。
- workはmeeting generation、language revision、対象言語、元textを保持する。翻訳delta、表示、context、segment、meeting logの各effect前に現行性を再確認し、連続変更で旧言語結果を表示・保存しない。
- 相手と自分は独立laneのまま処理する。

### 発言ログ表示

- 旧4択の混在controlを廃止し、表示形式`訳＋原文 / 原文`と、発話者`両方 / 相手のみ / 自分のみ`を直交する2 groupへ分けた。
- `App`がpreferencesを所有してSettingsへ永続化し、`TranscriptPane`はcontrolled componentとして表示だけをfilterする。
- 訳＋原文は訳文を第一階層、原文を第二階層にする。同一言語pairでは同じ文を重複表示しない。
- filterにかかわらず、両laneの議事録データを保持する。

### Commercial account、Boost、価格

- SettingsのAccountから、signed-in状態、利用状況、プラン、ログアウトへ到達できる。ログインとログアウト後は非同期refresh完了後のstateを描画する。
- ログアウトtombstone後はtyped invalidation eventでHeaderとAppの認証・残量・runwayを同tickに破棄し、会議、Boost、同時通訳を停止済みの表示へ揃える。
- アカウント削除はserverの受付結果と取消期限を主結果として保持する。受付後にこのMacのmeeting／relay cleanupが不完全でも削除失敗へ反転せず、typed warningを併記し、同じinvalidation ownerから全rendererを即時更新する。
- 英語表示でもAccount、Boost確認、残量、プランpreviewへ到達できる。Boost確認の「次回からこの確認を省略」は既存の`confirmBeforeBoost`正本を使う。
- 現行owner承認済み価格正本はJPYであり、画面も固定JPY価格を表示する。未承認のUSD金額、円ドル併記、為替換算を追加していない。
- 将来の国際販売は、基本USDと市場別の固定JPY price bookを別々に承認・version管理する。決済時の一通貨だけを提示し、live FXによる比較表示はしない。

## 主な変更箇所

| 境界 | ファイル |
|---|---|
| 型と純関数 | `src/shared/types.ts`、`src/shared/transcriptView.ts`、`src/shared/translationWorkQueue.ts`、`src/shared/whisperModelStatus.ts`、`src/shared/uiMessages.ts`、`src/shared/uiLanguage.ts` |
| runtimeと永続化 | `src/main/listen.ts`、`src/main/settings.ts`、`src/main/publicStatusNotice.ts`、`src/main/headerMenu.ts`、`src/main/history.ts`、`src/main/audioSetup.ts` |
| 表示言語 | `src/shared/ipc.ts`、`src/preload/index.ts`、`src/renderer/src/language/UiLanguageProvider.tsx`、`src/renderer/src/main.tsx` |
| cockpitとSettings | `src/renderer/src/App.tsx`、`src/renderer/src/components/TranscriptPane.tsx`、`src/renderer/src/components/SettingsModal.tsx`、`src/renderer/src/style.css` |
| 共通chrome | `HeaderBar.tsx`、`HistorySidebar.tsx`、`MinutesPanel.tsx`、`SpeakBar.tsx`、`InterpretButton.tsx`、言語設定component、状態notice |
| Commercial | `src/main/commercial/edition.ts`、`src/main/commercial/billing/creditRelayBridge.ts`、`src/renderer/src/commercial/account.tsx`、`src/renderer/src/billing/AccountBillingSurface.tsx`、`src/renderer/src/billing/format.ts` |
| oracle | `tests/translationWorkQueue.test.ts`、`tests/listenThread.test.ts`、`tests/transcriptView.test.ts`、`tests/transcriptPaneListening.test.tsx`、`tests/settingsStore.test.ts`、`tests/uiLanguage.test.tsx`、`tests/audioRuntimeSummary.test.ts`、`tests/speakerLabel.test.ts`、`tests/publicStatusNotice.test.ts`、`tests/operationalStatusNotice.test.tsx`、`tests/e2e/transcriptDisplay.e2e.ts`、`tests/e2e/uiLanguage.e2e.ts`、`tests/e2e/commercialHeaderUx.e2e.ts` |

## 検証結果

| 検証 | 結果 |
|---|---|
| TypeScript `tsc --noEmit` | PASS |
| 言語、queue、revision、表示、Settings、Boost、Commercial accountのfocused Vitest | 31 files PASS、1 file SKIP。417 tests PASS、2 tests SKIP |
| engine全Vitest | 211 files／1,943 tests PASS、1 file／2 tests SKIP。既存のPhase 8 evidence ledger欠落と、別作業で追加されたSPECS weak-row allowance未記載の2 testsだけFAIL |
| Playwright actual Electron visual config | 10 / 10 PASS、3分36秒 |
| edition | PersonalとCommercialの両方を同じcomponent、同じtestでPASS |
| viewport / appearance | 320、934、1440px。light / dark。empty / loading / active、OS既定英語、明示日本語／英語をPASS |
| interaction / accessibility | 2つのnamed group、5つのbutton、`aria-pressed`、Tab、Space、reload後復元、Personal/CommercialのARIA snapshot一致をPASS |
| network / process | 専用transcript E2EのHTTP/HTTPS request 0。使い捨てappだけを終了 |
| `git diff --check` | PASS |
| root pricing policy checker | PASS。owner正本とのfull-scope整合を確認 |
| root / engine docs checker | 本差分の索引違反0。`product-release.json`が参照する既存削除画像`engine/test-results/runtime-audio/start-button-real-transcript.png`の欠落1件だけでFAIL |

## 実画面証拠

### Personal

| 状態 | 証拠 | SHA-256 |
|---|---|---|
| empty / light / 320×900 | `test-results/ui-ux/transcript-display/personal-empty-light-320x900.png` | `a03db1c7c67e40a2f52bfd01e072d550cf288dc9766e62b3b8b25e2291335f4b` |
| loading / dark / 934×811 | `test-results/ui-ux/transcript-display/personal-loading-dark-934x811.png` | `9e5aa457d92c1bbdd66a083fe012177a56595dee909df3ad6471d0e254a4293c` |
| active / dark / 1440×900 | `test-results/ui-ux/transcript-display/personal-active-dark-1440x900.png` | `8b3b472b7d0ba72599bde314d2685f57f821782562c4c985bb14d620b3af3ba6` |
| active / light / 320×900 | `test-results/ui-ux/transcript-display/personal-active-light-320x900.png` | `56ddbd350532012cf4ade219ca2385d4cf26f3b7395e20a4ecf154d6e6d9dd4a` |

### Commercial

| 状態 | 証拠 | SHA-256 |
|---|---|---|
| empty / light / 320×900 | `test-results/ui-ux/transcript-display/commercial-empty-light-320x900.png` | `eda65f6a1e020ff70f4505dfce360e99d562fb5779036c9ee653a7a46244442b` |
| loading / dark / 934×811 | `test-results/ui-ux/transcript-display/commercial-loading-dark-934x811.png` | `1e1c5954fa0fbc133ffc09e202c4f66cb15ea582b0273bf046a5f19f91e02ac9` |
| active / dark / 1440×900 | `test-results/ui-ux/transcript-display/commercial-active-dark-1440x900.png` | `665c575130f76d2418a840ad39831447fae21cf3f26f62c320667c986e6a1124` |
| active / light / 320×900 | `test-results/ui-ux/transcript-display/commercial-active-light-320x900.png` | `2987a3e472431b4c981087f4ac767e0e1f85dc082ab60d998da1c324dbe2fafc` |
| signed in / English / 1440×900 | `test-results/ui-ux/commercial-header/commercial-account-signed-in-en-1440x900.png` | `c2c0c60bb7cd75eb0941e7af7b9e04d66a16f0b00134857fedba8b1ab41e94dc` |
| signed out / English / 1440×900 | `test-results/ui-ux/commercial-header/commercial-account-signed-out-en-1440x900.png` | `7319ca8417bee72d60aed23cfe3fde025872ac53b4c48a0773d019991277189a` |
| pricing preview / English / JPY / 1440×900 | `test-results/ui-ux/commercial-header/commercial-pricing-preview-en-1440x900.png` | `e3840754de74d4184c143514b809806dc19411bf032b92fd63fd06352e62d3c4` |

### アプリ表示言語と字幕window

| edition / 状態 | 証拠 | SHA-256 |
|---|---|---|
| Personal / OS既定English / Settings / 1440×900 | `test-results/ui-ux/ui-language/personal-system-en-settings-1440x900.png` | `2f895bd584dd18abc7aabcd40f2b946d3840907208139100e821a26859cc2dd6` |
| Personal / 明示English / Settings / 1440×900 | `test-results/ui-ux/ui-language/personal-explicit-en-settings-1440x900.png` | `6d853e0d961468cc7957d4447f2bd47cb82c2bee8f9039fa80e54e389d4c23b3` |
| Personal / 明示English / caption / 420×520 | `test-results/ui-ux/ui-language/personal-explicit-en-caption-420x520.png` | `99bec90dd43265ad302b8583978a21e4fc340b1d8f356f5d97ba1b39f09aca8f` |
| Commercial / OS既定English / Settings / 1440×900 | `test-results/ui-ux/ui-language/commercial-system-en-settings-1440x900.png` | `be9b86ffc6b3e403e10fffdfb9b2802a39502021ea9025347e794f91f12a0d6e` |
| Commercial / 明示English / Settings / 1440×900 | `test-results/ui-ux/ui-language/commercial-explicit-en-settings-1440x900.png` | `a4d1ffeb1040384f000ed772cff34dc30ffa3a0428870e2b8a37345d1c3cedcc` |
| Commercial / 明示English / caption / 420×520 | `test-results/ui-ux/ui-language/commercial-explicit-en-caption-420x520.png` | `99bec90dd43265ad302b8583978a21e4fc340b1d8f356f5d97ba1b39f09aca8f` |

## 未確認とrelease境界

- Core-12のUI/runtime、same-language、Arabic RTL、Personal/Commercial parityは合成データで確認した。英語以外の翻訳自然さ、実provider、実音声、signed hardwareは今回の証拠外でありunknownである。
- non-live Commercial UIは価格正本と一致する。実課金はowner gateによりHOLDのままで、checkoutを有効化していない。DB privilege terminal testはDocker unavailableのためunknownである。
- 共有dirty treeに含まれる本作業外の変更、既存process、既存profileを本runlogの合格対象へ含めない。

## 最終統合candidate（2026-09-04 15:40 JST）

本節は上記の途中検証値を置き換える最終実測である。UI、processing SSoT、Commercial relay、
cloud議事録、課金台帳を同一candidateへ固定し、検証中はsourceを変更していない。

- engine `HEAD=5da37fa8ebf217a1c6d92bed13cb4a8666d4d856`、`src/tests/docs`内容hash
  `a7b75353cfe3bcf93bef4fedb5b08d675138046be34292cb2d0d2ff83d11feb6`（開始・終了一致）。
- server `HEAD=ce2013412331aebacdabdc957195163d6f971e1d`、対象内容hash
  `446743c28c958d248e9e4ad25f5125267b2b82a11f91f599712b15387832892c`（開始・終了一致）。
- product root `HEAD=cd4463f5251eb7ba0605b9c09377f0caad8405e0`、対象内容hash
  `2dc5132b090df0cdd7e7a35e665c84390e48fee89528fd2b3541f1e11e41ab11`（開始・終了一致）。
- Commercial buildはmain `out/main/index-DnvzvjvQ.js` SHA-256
  `4871e578e401e4145f31d7b2f4fd9d026e15859f015880092f9c5fc629741229`、renderer
  `out/renderer/assets/index-BFU7A5Af.js` SHA-256
  `262aa64e316350776a89b7bc926f96e08b6fb622d82a672667f93fdb275dfda4`、CSS
  `out/renderer/assets/index-IU7cd7q2.css` SHA-256
  `c170bcc8d670c8845ba0273a15dbfa616cda4d578004bea9da746014885c67a9`。

| 最終oracle | 結果 |
|---|---|
| actual Electron UI matrix | 10 / 10 PASS（3分48秒）。Personal / Commercial、320 / 934 / 1440px、light / dark、実200%、Core-12、OS既定英語、字幕2軸、Boost / simultaneous、Settings / billing parity |
| TypeScript | PASS |
| 変更密着Vitest | 25 files、388 PASS、2 SKIP |
| engine全Vitest（socket/port許可環境） | 217 / 218 files、2,007 PASS、2 SKIP、1 FAIL。唯一のFAILは共有treeで削除済み`test-results/language-v2/phase8-evidence.json`の証拠参照切れであり、現実装の挙動失敗ではない |
| pricing policy / contract | full-scope checker PASS、7 / 7 PASS。販売authorityは引き続きfalse |
| docs checker | 本変更の索引・metadata・link違反0。`product-release.json`が参照する削除済み`engine/test-results/runtime-audio/start-button-real-transcript.png`の欠落1件だけFAIL |

最後の視覚確認で、一般設定の補足を意図した第二行へ分離し、320pxでは選択中paneのタブを
必ず可視域へ追従させた。意味のあるSettings本文は13px以上、pane見出しは24px以上を
actual Electronで測定する。比較用cloneだけはOS rasterizerによる角丸1pxの揺れを除外し、
実UIの角丸を変えずにDOM、AX、内容、寸法、色を厳密比較する。

最新画面証拠:

| 状態 | 証拠 | SHA-256 |
|---|---|---|
| Commercial 一般設定 / 1440 | `test-results/ui-ux/commercial-header/commercial-general-settings-1440x900.png` | `0f6bcd74af43fde4d9fb8bcbbee78eda76d3c41d5bc3b25bac5f89a26ed66654` |
| Commercial Account / 1440 | `test-results/ui-ux/commercial-header/commercial-account-settings-1440x900.png` | `a3f411e86c67bae05a1a3cf30af0ef9724bda1faddb047f7490a31bf2a7e380c` |
| Commercial Account / 320 | `test-results/ui-ux/commercial-header/commercial-account-settings-320x900.png` | `228bd4c38c5b1feb674b46141d81ac28a7e222dccf208baf991fce8860d951f2` |
| Boost確認 / 1440 | `test-results/ui-ux/commercial-header/commercial-boost-confirm-1440x900.png` | `fdbb3159b24a6051aea278d96b65a9f899f5cb049522da6865282e7396144c55` |
| 未ログインBoost / English / 1440 | `test-results/ui-ux/commercial-header/commercial-boost-login-en-1440x900.png` | `0330fd3627faafd526a211d8ffecec2abb53a0686ae7877329d4e2f143d1dc43` |
| 料金preview / English / JPY / 1440 | `test-results/ui-ux/commercial-header/commercial-pricing-preview-en-1440x900.png` | `82fd3063f8aeec5beea11a42cc18ce291fc6549eb70b310d539a1b2f7551c07a` |

実課金はUIの合格とは別でHOLDを維持する。Docker不在でDB FI 10件は未実行、live rate-card、
staging実課金、signed hardware上の実音声・VoiceOverは未確認である。これらをUIのgreenで
相殺しない。

## Apple翻訳の言語データ準備経路（2026-09-10）

Settingsの明示操作が呼ぶ`translate-apple prepare`を修正した。
`installedSource`で直接作るsessionはダウンロードを要求できないため、可視のNSWindowに
SwiftUI `translationTask`を配置し、OSが渡すsessionで準備する。
通常翻訳と同じ既定strategyを使い、閉じる・親終了・SIGTERMはsessionをcancelして終了する。
APIの根拠は[root情報源台帳のSRC-72](../../../docs/sources/SOURCE-REGISTER.md)を参照する。

修正前の実helperは`prepare-check`を`unknown mode`で終了した。
修正後は同じUI sessionを取得する非ダウンロード検査を追加した。
macOS 26.4、Swift 6.3.3で`JIDO_NATIVE_TRANSLATION_CHECK=1`を付けて
`tests/appleMt.test.ts`と`tests/packagedSwiftHelpers.test.ts`を実行し、26件PASS。

| 実経路の照会 | 結果 |
|---|---|
| 日→英 / 日→簡体中 | `canRequestDownloads=true`, `isReady=true` |
| 英→ヒンディー（この端末では未導入） | `canRequestDownloads=true`, `isReady=false` |
| strategy | 3ペアとも`highFidelity`。既存のheadless sessionと一致 |
| 照会前後の資産状態 | 3ペアとも不変。`prepare-check`は準備・翻訳・ダウンロードAPIを呼ばない |
| 親終了 | 所有する子の照会中に親を終了し、子が`status=unknown`を返して終了 |
| SIGTERM | 検証子だけへ送信し終了。今回はUI初期化前にsignalで終了しており、開いたOS許可シートの取消を証明しない |

検証binaryはsource SHA-256 `c7038455189183f1a907759bbbe1dd2b31e7a16651d0ab587e3ab35c1777497b`、
binary SHA-256 `2aa92e9a3f78919c71f47922703bc1bc64d89117cdd464ff0ba3822db53e3ee0`。
`scripts/check-required-native-helpers.mjs`は全helperの系譜と最低OS検査をPASSした。
個別ログは`/tmp/translate-prepare-native-tests.log`、`/tmp/translate-prepare-native-lineage.log`。

遅延についても合成の3文を使い、既存モデルの準備と翻訳を分けて測った。
明示的な準備は144〜157msだったが、準備あり・なしを各ペアで交互に4回比較すると、
ウォーム後の総時間は英→日1333ms対1347/1363ms、日→英1473ms対1361/1368ms、
中→日1002ms対976/985msだった。訳文は各ペアの4回で一致した。
この規模と測定順序では、準備の削除が実地の数秒〜20秒の待ちを解消するとは言えないため、
通常経路への性能変更は行っていない。生データは合成文のみの
`/tmp/translate-native-preflight-comparison.jsonl`にある。

未導入資産を実際に取得する操作と低遅延方式への既定値変更はowner承認待ちで、実行していない。
この検証で確認したのはOSがダウンロード可能なsessionを渡すところまでであり、ダウンロード完了、
署名済み配布版の初回許可画面、低遅延モデルの翻訳品質を確認済みとは扱わない。

## 表示言語12言語と短いクラウド操作（2026-09-10）

`codex/meeting-runtime-rebuild`で、OS言語からUIを解決する経路を12言語へ広げた。
会議の音声言語とは独立し、非対応localeは英語へ戻す。
既存の明示的な日本語・英語設定は保持する。
追加10言語は各677メッセージの実訳を同梱し、英語本文のまま言語名だけを変える方式を使わない。
数値・残量は翻訳後に挿入する。新しい翻訳frameworkや外部サービス依存は追加していない。

主操作は「クラウド / Cloud」、補足は「同時通訳も / Live interpreting」とした。
既定機能である翻訳・議事録の列挙をボタンから外し、全言語の操作・設定・理由文の表示名を揃えた。
クラウド有効化とAI音声の同時送出は別の操作を維持する。
確認画面の送信対象・保持・費用、Commercialの利用枠・失効・削除条件は既存の意味を保って翻訳した。
ボタンの補足はアクセシビリティ上もdescriptionとして関連付けた。

全設定、字幕、履歴グループと日時、未命名の会議、native menu、起動失敗表示、型付き通知も同じlookupを使う。
保存済みの会議名・発言・議事録はUI言語変更で書き換えない。
ArabicはUIをRTLにし、言語endonym・会議本文・APIキーはそれぞれの方向を保つ。
監査で見つかった日本語直書きの履歴見出しと起動ダイアログ、Commercialの利用者向け欄に残った開発指示文も修正した。

保存先500MB未満の警告は会議の継続を明記する。
必須ログを作成できず会議を開始できない状態、終端翻訳を未完了として保存した状態、終了処理に未完了がある状態を別の型付き通知にし、全言語で理由を保持する。
任意の技術診断payloadは引き続き固定の安全な案内へ閉じ、UIへファイルパスや生の例外を出さない。

| 検証 | 結果 |
|---|---|
| source/corpus/placeholder、UI locale・IPC、履歴、通知、利用不可理由 | 8 files / 91 tests PASS。`/tmp/ui-final-source-green.log` |
| TypeScript | PASS。`/tmp/ui-type-final.log` |
| 実Electron `uiLanguage.e2e.ts` | 両版で6 tests PASS / 48.1秒。`/tmp/ui-final-all-e2e.log` |
| 全12言語×Personal/Commercial | OS既定・明示override・字幕同期、会議言語ファイルのbyte不変を確認 |
| 1280px / 320pxの主操作 | 48測定でCloudボタンの文字溢れ0px、ページ横溢れ0px |
| 設定6section×12言語×2版 | 144panelで可視ボタンの文字溢れなし、panel横溢れなし |
| 200%表示 | 全12言語・両版で閉じる操作・言語selectが到達可能、設定本文の横溢れなし |
| docs checker | 合成製品rootでPASS。`/tmp/ui-final-docs.log` |

全言語の画像と寸法JSONは`test-results/ui-ux/ui-language/`に保持した。
代表画像は英語主画面、仏独320px、Hindi設定/Account、Arabic主画面/設定/Privacyを実際に開いて確認した。
日付・通貨の地域順序とRTLを確かめたが、全12言語の母語話者による編集校閲やVoiceOverの読み上げ試験を実施したという意味ではない。
会議音声の認識・翻訳品質、実課金、OSのダウンロード許可シートの操作はこのUI検証の対象外であり、各経路の検証と分ける。

追加10catalogの集合SHA-256（ファイル名＋NUL＋内容＋NUL、名前順）は
`6c21cc7e8ca5b2e5f4e5ab899ed0d847bff61ccb18b886952ea1cb58f780d79d`。
代表証跡のSHA-256:

| 画像 | SHA-256 |
|---|---|
| `personal-en-header-1280.png` | `974024dee9f41e20a69ac94b25783a2cf98020c6dcb4fd14ac77f74dcbceca7f` |
| `personal-de-header-320.png` | `f21e663d0eacb7b3947808e5143abb7c806b749b02626b1b91f8a24ca60d4508` |
| `commercial-ar-settings-privacy-1280.png` | `7054dd6a1ccc6f5771d08b232af7eba04f19facf94b7b53d1bc57fd850ce47ee` |
| `commercial-hi-settings-account-1280.png` | `d408fb20814278a13706af502c34915d42635d70d4ad6f75456a67e074ce814f` |

最初のsandbox内GUI起動はnative SIGABRTで失敗したが、隔離profileを維持したGUI実行許可環境で再検証し合格した。
これと別にCommercialのmodule循環で起動できない欠陥も実画面検証から発見され、親作業で修正した。
最終6件はその起動修正込みのsourceから両版をcompileして実行した。
