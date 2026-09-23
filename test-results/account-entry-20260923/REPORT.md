---
id: engine/account-entry-20260923
type: runbook
status: active
updated: 2026-09-23
---

# S37-A1 アカウント入口の配置 — 実装報告

ownerの指摘(2026-09-23)は二点あった。
一点目は、サインインの案内が会議の中心機能の上に出ていたこと。
二点目は、アカウントは「フリープラン β」「パワーアップ」の場所で管理すべきだということ。
この指摘に従い、Commercialのサインイン関連をサイドバー下部の入口1つへ移した。
仕様は[SPECS S37-A1](../../docs/SPECS.md#s37-a1--アカウント入口の配置2026-09-23)、設計判断は[DESIGN-UI-COCKPIT-V2 §10.1b](../../docs/DESIGN-UI-COCKPIT-V2.md#101b-アカウント入口2026-09-23正は-specs-s37-a1)、出典は[root台帳 SRC-ACCOUNT-01〜04](../../../docs/sources/SOURCE-REGISTER.md)にある。

ownerは「右下」と書いたが、プラン表示とパワーアップは実際には窓の左下(サイドバー下部)にある。
入口はこのプラン表示の行に置いた。

## 修正前に見つけた表示箇所

| 部品 | 画面の位置 | 内容 | 対応 |
|---|---|---|---|
| `HeaderBar` の `header-notices` | Header直下。発言ログの「表示形式・発話者」ラベルに重なる | 「ログインしていません [ログイン]」を常時表示 | `login` 理由を除外 |
| `AuthEntrySheet` | 画面中央のモーダル。会議全体をinertにする | 「Cloudを使うためログイン」 | 廃止し、入口のポップオーバーで代替 |
| `CommercialAccountSettings` | 設定 › アカウント | ログイン・ログアウト、資格情報読込失敗の `role=alert` | 残す(詳細画面)。用語をサインインへ統一 |
| `CommercialHeaderStatus` | Header | 何も出さない(S55) | 変更なし |
| `TokenBillingSurface` | 料金と利用状況シート | `stale_token` の文言 | 課金契約のため変更なし |
| main の dialog / Notification | — | 課金の通知のみ。サインイン関連はなし | 変更なし |

## 変更後の挙動

- 未サインインの入口は、人型アイコン、「サインイン」、その下のプラン名で構成し、右に「パワーアップ」を置く。
- サインイン済みの入口は、本人のイニシャル(名前→メールの順で1文字)と名前にする。画像は取得しない。
- ポップオーバーの内容は状態で変わる。
  - 未サインイン: 理由1文と「ブラウザでサインイン」。
  - サインイン済み: 名前・メール、プランと「料金と利用状況」、「アカウント設定…」、「サインアウト」。
  - 会議中のサインアウト: 一度確認を挟む。
- 期限切れと資格情報の読込失敗は、入口のバッジとポップオーバー内の1文だけで示す。
- クラウドを押してサインインが必要だった場合は、会議を塞がずに入口のポップオーバーを開く。
  - サイドバーが閉じていれば、その要求の間だけ開く。保存済みの配置は変えない。
  - compact表示ではドロワーを開く。
  - サインインすると同じクラウド要求の再判定へ戻る。閉じればLocalのまま続く。
- Personalは入口を持たず、サイドバー下部の表示は変わらない。

## 変更したファイル

| ファイル | 内容 |
|---|---|
| `src/renderer/src/commercial/AccountEntry.tsx`(新規) | 入口とポップオーバー。main所有のAuth DTOを読むだけで、quotaとrefreshは呼ばない |
| `src/renderer/src/edition/types.ts`、`commercial/edition.tsx`、`personal/edition.tsx` | `EditionAccountEntry` と `HAS_ACCOUNT_ENTRY`。Personalは `null` と `false` |
| `src/renderer/src/components/HistorySidebar.tsx` | プラン表示の位置へ入口を差し込む `renderAccountEntry` |
| `src/renderer/src/App.tsx` | `AuthEntrySheet` を撤去。`login` は入口へのサインイン要求にする |
| `src/renderer/src/components/HeaderBar.tsx` | 不可理由のポップオーバーから `login` を除く |
| `src/renderer/src/components/AuthEntrySheet.tsx`、`tests/authEntrySheet.test.tsx` | 削除。同じ受入条件は `accountEntry.test.tsx` へ移した |
| `src/renderer/src/commercial/account.tsx`、`errorCopy.ts`、`src/shared/processingState.ts` | 用語を「サインイン / サインアウト」へ統一(文言のみ) |
| `src/main/commercial/accountIdentity.ts`(新規)、`types.ts`、`auth.ts` | `identity` を表示名とメールだけで返す。subject、画像URL、制御文字は除く |
| `src/main/commercial/edition.ts` | サーバーがセッションを受け付けなくなった後だけ `signInExpired` を返す。UIプレビューの初期状態は `JIDO_E2E_COMMERCIAL_UI_PREVIEW_AUTH`(e2e専用) |
| `src/renderer/src/style.css` | 入口とポップオーバー。旧 `.auth-entry-*` を削除 |
| `src/shared/locales/*.json` | 新しい文言10言語。既存の未登録だったU5のstaging表示1件も追加 |
| テスト | `accountEntry.test.tsx`(新規15件)。`boostRecoveryModal`、`headerPerformanceMode`、`commercialAdmission`、`e2e/commercialHeaderUx` を更新 |
| 文書 | `docs/SPECS.md`(S37-A1、S61-2)、`docs/DESIGN-UI-COCKPIT-V2.md`(§10.1b)、`docs/REQUIREMENTS.md`(V12)、root `docs/sources/SOURCE-REGISTER.md` |

安全不変条件は次のとおり維持した。

- rendererはtokenとURLを持たない。`identity` は文字列2つだけで、画像URLは渡さない。
- 外部遷移は既存の `commercialLogin` と main の typed intent を使う。
- Headerは認証を読まない。S55の `commercialCredentialStartup.test.ts` は変更せず合格している。
- 課金・relayのロジック、TokenBillingSurfaceの契約、live販売gateは変更していない。

テストの更新は仕様変更に合わせたもので、検査を弱めたものはない。

- `headerPerformanceMode` の login ケースは、Headerに出ないことを検査する形へ置き換えた。AP-107の二つ目の理由は `add_time` に替え、同じ性質を検査している。
- `boostRecoveryModal` は次の3点を検査する。サイドバー下部に理由を出すこと、`aria-modal` の面がないこと、main-regionがinertでないこと。
- 同じ `boostRecoveryModal` で、サインイン後に同じ要求の再判定へ戻ることも検査する。

## 検証

Node v20.19.3を使った。

| 検査 | 結果 | 証拠 |
|---|---|---|
| `npx tsc --noEmit` | PASS | [logs/typecheck.log](logs/typecheck.log) |
| Commercial関連vitest(入口、Header、App、commercial*、staging*、billing*、tokenBilling*、relay*、trust boundary、uiLanguage) | 31 files / 479 tests 中1件FAIL | [logs/commercial-related.log](logs/commercial-related.log) |
| 同上をPersonalで実行(入口、App、Header、billingSurface) | 4 files PASS(94 passed / 4 skipped) | [logs/personal-related.log](logs/personal-related.log) |
| `npm run test:edition-parity` | 14 files / 235 tests PASS | [logs/edition-parity.log](logs/edition-parity.log) |
| 全体 `npm test`(Personal / Commercial、AP-109修正後に再実行) | Personal 3413 PASS / 3 FAIL、Commercial 3417 PASS / 3 FAIL(内訳は下記) | [logs/npm-test-personal.log](logs/npm-test-personal.log)、[logs/npm-test-commercial.log](logs/npm-test-commercial.log) |
| `npm run check:docs` | PASS(pricing full scopeを含む) | [logs/check-docs.log](logs/check-docs.log) |

全体実行で出た失敗の内訳。

- `uiCopyCoverage` と `specsTestColumn` は今回の差分が原因だった。翻訳の追加とSPECSの更新の後、両方PASSした。
- `packaging.test.ts` のP-09とP23は、`vendor/bin/*.build.json` のbuild-lib SHA不一致と `calendar-apple` の欠落で失敗している。native helperの生成状態によるもので、今回の差分とは無関係。
- Commercialの最終実行でだけ `S60-8 records a modified key…`(ショートカット設定)が1件失敗した。後で単独で3回再実行し、3回とも10/10 PASS。全体実行中の負荷による揺れと判断した。
- Personalの再実行で `audioRouteGhost.test.ts` の「保持者は renew し続ける」(TTL 10秒の時間依存)が1件失敗した。単独で3回再実行し、3回とも48/48 PASS。音声経路には触れていない。
- `billingSurface.test.tsx` の「Personalはheaderへ課金CTAを重複させず…」は、Commercialで実行すると失敗する。原因はCommercialのチケットchip(`SHOW_TICKET_CHIP`)で、Personalでは合格する。今回の変更前からある。

## 実画面

撮影には [capture.mts](capture.mts) を使った。

- Commercialをbuildし、Electronを `JIDO_E2E_COMMERCIAL_UI_PREVIEW=1` で起動した。user-data-dirは `os.tmpdir()` 配下。
- 画面はデスクトップ幅1440×900。
- 外部通信、実OAuth、Keychainは使っていない。

Commercial stagingの実起動とGoogleサインインは今回実行していない。
そのため、サインイン済みの見た目はプレビューの架空アカウント(Aoi Tanaka)で撮影した。
撮影後は `out/` を既定のPersonal buildへ戻した。

- [前後比較: 未サインインの待機画面](compare-1-signed-out-idle.png)。修正前は発言ログの上に「ログインしていません」が重なっていた。修正後は左下の入口だけ。
- [前後比較: クラウド押下でサインインが必要](compare-2-cloud-needs-sign-in.png)。修正前は中央のモーダルで会議全体を塞いでいた。修正後は入口の上の小さなポップオーバー。
- [状態ごとの入口とポップオーバー](compare-3-account-states.png)。未サインイン、サインイン済み、期限切れ、読込失敗の4状態。
- 個別画像は [before/](before/)、[after/](after/)、[after-extra/](after-extra/)。`after-extra/` にはダーク表示と390px幅のドロワーがある。

## staging実起動(2026-09-23 追記)

別セッションのJidoStagingDev.appはowner了承のうえ終了した。
同じ受け口アプリを新しい一時プロファイル(`/tmp/claude-501/jido-acct-stg-*`)で起動し、run-cFi4HQのauthority(SHA一致を確認)を使った。

- 未サインインの実画面: [staging/1-signed-out-idle.png](staging/1-signed-out-idle.png)。英語UIで表示された。左下は「Sign in / Free plan β」、Headerにサインインの案内はない。
- ownerの操作で「Sign in with browser」からGoogleのアカウント選択までは進んだ。アカウントを選んだ後、Googleの画面が進行中表示のまま止まり、アプリへ戻らなかった。
- Supabaseの `/auth/v1/authorize` はGoogleへ302し、`redirect_uri` はSupabaseの `/auth/v1/callback` になっている。ここまでの設定は正しい。止まっているのはその先で、Google→Supabase callback→`jidotsuyaku://` の区間のどこか。アプリは callback を受け取っていない(auth は signed_out/missing のまま)。
- LaunchServicesには `jidotsuyaku` を主張するアプリが6個ある。`/Applications` の旧バックアップ4個と、JidoStagingDev.app 2個(`~/Applications` と `/private/tmp/claude-501`)。callbackの配送先が不定になり得る。停止の原因はまだ特定していない。
- 今回の入口の変更は、サインイン開始に既存の `commercialLogin` をそのまま使う。この停止はU5の未確認事項「OAuth provider、redirect許可、macOSのcallback配送」の範囲にある。

### 原因と修正(AP-109)

- `open "jidotsuyaku://auth/callback?error=…"` で試すと、アプリが前面に来た。macOSからアプリへの配送は機能している。既定の受け口は `~/Applications/JidoStagingDev.app`、既定ブラウザはBrave。
- supabase/authのソースを確認した(`internal/api/external.go`、`verify.go`、`internal/utilities/request.go`)。GoTrueは `/authorize` の `state` を予約パラメータとして除き、自身のflow state IDをGoogleへ渡す。最後は `redirect_to?code=...` だけを返す。
- engineはcallbackで自前の `state` を必須にしていた。実際のcallbackは毎回 `state_mismatch` で捨てられ、画面には何も出なかった。liveも同じコードを通るため、実Supabaseでのサインインは一度も完了できない状態だった。fixtureは実在しない `&state=` 付きの形だけを使っていた。
- 修正後は、stateがないcallbackをPKCEの紐づけで受け付ける。値が違うstate、codeなし、別host・pathは拒否する。拒否したcallbackは `signInFailed` として入口へ出し、待ち続けずに再試行を示す。
- redirect_toにstateを載せる案は採らなかった。許可リストが完全一致の `jidotsuyaku://auth/callback` で、クエリを付けるとSite URLへ落ちるため。
- 検証: 修正前の失敗([logs/oauth-red.log](logs/oauth-red.log))。修正後、Commercial関連31 files中の既存1件を除き459件PASS([logs/commercial-related-oauth.log](logs/commercial-related-oauth.log))。`test:edition-parity` 235件PASS([logs/edition-parity-oauth.log](logs/edition-parity-oauth.log))。
- 実Googleでの完了確認: Googleのアカウント選択のクリックは、Claude側の安全制御で代行できなかった(認証情報を含むURLの移し替えと、ページの代理操作が拒否された)。ownerが操作した。

### 修正後のstagingサインイン(2026-09-23 19:2x、owner操作)

- 修正版で起動し直し、入口から新しいサインインを開始した。ownerがBraveでGoogleアカウントを選び、サインインが完了した。
- mainの投影は `signedIn: true`、`credentialStatus: available`、`accountLifecycle: active`、`identity` あり。入口は「Taku Tsuzuki / Free plan β」に変わり、titleにはメールが出た。画像URLは受け取っていない。
- ownerは続けて「Power up」からStripe testのCheckoutが開くことを確認した。決済の完了と反映は未確認(課金は別スレッドの範囲)。
- ownerの指摘として、Googleの認証(パスワード入力)を2回求められた。Braveには、修正前の起動で開いたGoogleの選択画面のタブも残っていた。古い試行のcodeは新しいPKCE verifierと合わないため、交換に失敗する。2回のうち1回はこの古いタブだった可能性が高いが、確認はしていない。パスワード入力を求めるかどうかはGoogle側のセッション判断で、アプリは `prompt` 等を指定していない。
- 撮影: 未サインイン [staging/1-signed-out-idle.png](staging/1-signed-out-idle.png)、サインイン済み [staging/2-signed-in-idle.png](staging/2-signed-in-idle.png)、ポップオーバー [staging/3-signed-in-popover.png](staging/3-signed-in-popover.png)。撮影のため料金シートをEscで閉じた。購入の監視はmain所有で、シートを閉じても続く。

## 残り

- 期限切れ(サーバー側でのセッション失効)でバッジが出ることは、実画面では未確認。ユニットとUIプレビューでのみ確認している。
- Googleの認証を2回求められた件は、古いタブが原因かどうかを1タブだけで再確認する。
- 入口の発見しやすさ・押しやすさ(owner指摘)は下の「押しやすさと発見しやすさ」で対応した。
- 実token由来の名前取得はSupabaseのGoogle連携の `user_metadata.full_name` / `name` に依存する。確認できるのは実サインイン後。
- 範囲外の同種問題として、「利用時間が残っていません [利用時間を追加]」も同じHeader直下のポップオーバーで発言ログに重なる。課金の表示契約に関わるため、今回は変更していない。
- 設定 › アカウントにも「ブラウザでサインイン」が残っている。HIGの「サイドバー下部だけに重要な操作を置かない」に沿った第二の経路として残したが、一つに絞るかはownerの判断事項。

## 押しやすさと発見しやすさ(2026-09-23 追記)

ownerの指摘は、左下のサインインが押しにくく見つけにくい、押したくなる表し方を追求してほしい、というものだった。
設計判断は[DESIGN §10.1b 追記](../../docs/DESIGN-UI-COCKPIT-V2.md#101b-アカウント入口2026-09-23正は-specs-s37-a1)、仕様は[SPECS S37-A1](../../docs/SPECS.md#s37-a1--アカウント入口の配置2026-09-23)。

### 原因(1440×900、ライト・ダーク、390px)

当たり判定は118×40pxで、面積は足りていた。押せる面に見えないことが原因だった。

| 観察 | 値 |
|---|---|
| ホバーと展開中の背景(`--surface`)とサイドバー背景 | 同じ色。コントラスト1.0 |
| 人型アイコンの円の枠 | ライト1.39:1、ダーク1.3:1(UI部品の3:1未満) |
| 隣の「パワーアップ」 | この行で唯一の塗りのボタン。白文字6.5:1で最も強い |
| サインインする理由 | 押した後のポップオーバーにしか書かれていない |

### 比較と採用

[options-compare.png](sign-in-options/options-compare.png) と [options-window.png](sign-in-options/options-window.png) で、案A(枠と面)、案B(入口を塗りに)、案C(理由の1文と全幅ボタン)を比べた。
描画は実際の`style.css`を読む静的モックで、[mock/](sign-in-options/mock/)にある。ownerは案Cを選んだ。

### 実装

- `AccountEntry.tsx`:
  - 未サインインは、理由の1文、全幅の「ブラウザでサインイン」、プラン名を入口の中に並べる。
  - ボタンは1クリックでブラウザを開き、同じボタンが「キャンセル」に変わる。フォーカスは同じ要素に残る。
  - 期限切れ、読込失敗、ブラウザを開けない、サインイン失敗(別セッションが入れた`signInFailed`)は、入口の中の1文で示す。バッジは廃止した。
  - クラウド押下の要求はポップオーバーを重ねない。1文の差し替え、ボタンへのフォーカス、「キャンセル」で扱う。
  - サインイン済みのポップオーバーは変えていない。
- `style.css`:
  - 未サインインの下部をgridの3段にし、パワーアップを枠線にした。
  - ホバー色をサイドバー背景と違う`--bg`(一覧の行と同じ)に直した。ダークのポップオーバー内の行も同様に直した。
  - 使わなくなったバッジとポップオーバーの規則を削除した。
- 文言: 新しく「クラウドの同時通訳にはサインインが必要です。」を足し、10言語に訳した。Freeにクラウド込み枠はないため、無料で使えるとは書かない(root PROCESSING-MODE-STATE-MODEL §7.1)。旧文言「サインインすると、…を使えます。」は使わなくなった。
- `HistorySidebar.tsx`、`App.tsx`、Personalの表示は変えていない。

### 検証

Node v20.19.3を使った。

| 検査 | 結果 |
|---|---|
| `npx tsc --noEmit` | PASS |
| `JIDO_EDITION=commercial vitest run tests/accountEntry.test.tsx tests/boostRecoveryModal.test.tsx tests/headerPerformanceMode.test.tsx` | 3 files / 42 tests PASS |
| `npm run test:edition-parity` | 14 files / 235 tests PASS |
| `uiCopyCoverage`、`uiLanguage` | 2 files / 25 tests PASS |
| `e2e/commercialHeaderUx.e2e.ts` | 廃止済みの「Sign in for Cloud」ダイアログを参照していた箇所を、新しい挙動に書き換えた。実行していない |

テストは仕様の変更に合わせて書き換えた。検査を弱めてはいない。

- 押す前に理由が見えることを、ボタンのaccessible descriptionで確かめる。1クリックでブラウザを開くことも確かめる。
- 同じボタンが2つ並ばないこと、ポップオーバーやバッジが出ないことを確かめる。
- ブラウザの失敗時にやり直せることを確かめる(新規1件)。
- キャンセル、Escape、外側のクリックのそれぞれで、`dismissed`が1回だけ返ることを確かめる。

### 実画面

[capture.mts](sign-in-options/capture.mts) は[../capture.mts](capture.mts)と同じ方式で撮影する。Commercial UIプレビュー、`os.tmpdir()`配下の一時プロファイルを使い、外部通信はない。

ただしbuildは`--outDir out-account-capture`に分けた。撮影を始めた時点では、別セッションのJidoStagingDev.appが共有の`out/`を使っていたため、`out/`には触っていない。撮影後に`out-account-capture/`と一時プロファイルは削除した。`out/`は19:28に別セッションがPersonal版へ戻していた(`edition-bundle-manifest.json`で確認)。

- [after-states.png](sign-in-options/after-states.png): 未サインイン、ホバー、ダーク、クラウド押下、期限切れ、読込失敗、サインイン済みを並べたもの。
- 個別画像は[sign-in-options/after/](sign-in-options/after/)。390pxのドロワーと英語表示もここにある。
- クラウド押下の後、フォーカスは「ブラウザでサインイン」にあった(`signed_out-5-focus.txt`)。

### 残り

- 戻り待ちの表示は、UIプレビューではすぐサインイン済みになるため、実画面では撮れていない。単体テストだけで確認した。
- `PROCESSING-MODE-STATE-MODEL §7.1`(root)の見出しと本文は、廃止済みの`AuthEntrySheet`を前提にしている。S37-A1に合わせた更新は範囲外として残した。
- HIGの「サイドバー下部だけに重要な操作を置かない」への対応は、今は設定 › アカウントとクラウド押下の経路で行っている。App Storeのようにメニューバーへ「サインイン…」を置くかは、未決定。

