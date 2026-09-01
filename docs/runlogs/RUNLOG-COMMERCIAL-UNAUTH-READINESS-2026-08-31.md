---
id: engine/runlog-commercial-unauth-readiness-2026-08-31
type: review
status: active
tags: [commercial, release, ui, oauth, e2e]
updated: 2026-09-01
---

# RUNLOG — Commercial未認証readiness / customer artifact

> **役割**: 初回有料顧客へ渡すCommercial `.app`について、未認証時のlogin、利用状況、
> cloud availabilityと、customer artifact profileの実物をK0/K2/K5/K6だけで監査・修正する証跡。
> 現行仕様は[S37/S38](../SPECS.md)を正とする。

## AuditPlan

- **mode / decision**: focused。未認証顧客がFinder起動からGoogle PKCE loginへ進め、利用状況と
  cloud availabilityが事実どおり表示されるかを判定し、S4 blockerだけを最小修正する。
- **frozen artifact**: terminal record SHA-256
  `211287429d249222d4c11712c6f64430039ab046ae48fd50e28a3a7512c8ecf6`、engine
  `2890e7f85acdeb9884b22567312479cb0a201076`、release profile
  `commercial-live-initial`、stapled DMG SHA-256
  `c94b2d404927682fd5ff0b602cb4ee669a9ae6b7bec250d033d3bfab37e1885f`。
  起動中の実物は`/Volumes/dmg-source/自動通訳くん.app`、`app.asar` SHA-256
  `377ccec6e1d46b786ce5d01adc9b55d5b0653e16f24cd1646d9c08a56162a500`。
- **candidate / baseline**: 修正candidateはclean canonical engine
  `cd87b3d4cfd1a5594fcd7b0ec43166ba470024aa`から隔離branch
  `codex/commercial-unauth-readiness`へ作る。baseline artifactとcandidate sourceを同一とみなさない。
- **runtime environment**: arm64 macOS 26、Finder相当env（`JIDO_COMMERCIAL_*` 0件）。公開endpointは
  `https://jidotsuyaku-relay-prod.fly.dev`（`/healthz`、`/readyz`ともHTTP 200）と
  `https://cpsazdqmxpxzrawrvhet.supabase.co`。server public authority SHA-256は
  `c9b39501db2cf1d30502617712e7cec66c6104a95b8f19fa6ebb682d4b6a592c`。
- **dirty/generated state**: engine canonicalと本worktreeは開始時clean。root main worktreeの既存dirty、
  server、production DB、payment、customer dataは対象外で変更しない。
- **scope**: Finder launch→packaged runtime config→auth readiness→login click→exact Google PKCE
  `openExternal`、未認証時の利用状況、処理modeとcloud entitlement/availabilityの表示、待機timeout/retry、
  customer artifact profile→Resources/Info.plist継承だけ。
- **explicit exclusions**: payment DB、purchase、refund、production deploy、翻訳品質、音声pipeline、
  一般的なrelease再監査、リファクタリング、機能追加。production serverは稼働を維持する。
- **authority / forbidden effects**: source・fixture・isolated artifactの修正、build、local browser/network
  effect 0のE2E、最終の署名/notary/staple再ceremonyだけが許可済み。購入、DB write、provider音声、
  production mutationは0。既存notarized artifactを直接変更しない。
- **critical journey**: unauthenticated Finder launch→Login表示→1 click→Google+PKCE+exact callbackの
  Supabase authorize URL 1件。callback前fetch/browser実effect 0。usage refreshのpending/failureはloginを
  blockしない。authenticated entitlement未確認/否定時はcloud利用可と表示しない。
- **unacceptable losses / hard gates**: login不能またはsilent no-op、authorize重複、click前network、
  dependency profileをcustomer artifactとして配布、runtime authority/callback欠落、未認証をcloud利用可と
  誤表示、永久pending。このいずれかが実物またはcandidateに残ればNO-SHIP。
- **selected passes**: K0=exact bytes/profile/endpoints、K2=auth/usage/cloud/artifact chain、K5=missing
  resource・timeout・quota error・double click・unauth cloud表示の負例と復旧正例、K6=固定candidateの
  独立再実行。K1/K3/K4とM1〜M6は今回のbounded decisionに選択しない。
- **stop conditions / outputs**: 新たなpayment/DB authorityが必要なら停止。出力は原因、最小差分、
  focused tests、actual packaged Finder-like UI/login oracle、canonical commit、new signed/notarized/stapled
  artifact hash、install/run手順。

## K0 observed baseline

- 実画面（2026-08-31、window-only capture SHA-256
  `52c422443b06c342f2cefd2e83656cd9e6b34a5fa91dff6c5e4214bcd80fcc6e`）で、未認証にもかかわらず
  `利用状況を確認中`とcyanの`クラウド(ハイパフォーマンス)`が表示され、Login操作はbrowserへ進まない。
- terminal PASSの実DMGはcustomer target `commercial-100`でなくdependency
  `commercial-live-initial`。実`.app/Contents/Resources`に
  `commercial-runtime-config.v1.json`がなく、実`Info.plist`に`CFBundleURLTypes`もない。
  これはS37-7がdependency artifactへ意図的に同梱しない仕様と一致し、customer配布profile選択が誤り。

## K2 mechanism trace / fix boundary

- `HeaderBar`はCommercialでもgeneric billing null snapshotを`利用状況を確認中`として出し、generic
  `llmTier(false)`をcyan cloud badgeへしていた。前者のsnapshotはbilling surfaceを開くまで取得されず、
  後者は認証・entitlementでなく処理providerだけを表すため、未認証の顧客状態を証明できない。
- `CommercialAccountSettings`はmount前に`commercialRefreshAccount()` promiseを生成したため、auth結果が
  signed-outでもserver refresh effectが開始済みだった。relay event listenerも同じpublish有りrefreshを呼び、
  mainがmoney eventを返す循環edgeを残していた。login rejectionには`finally`がなくdisabled固着が可能だった。
- `CommercialController.beginLogin()`は呼出しごとにPKCE attemptを上書きしてbrowserを開き、二重押下時に
  先に開いたcallbackをstaleにした。`shell.openExternal` rejectionもtyped resultへ閉じていなかった。
- main bootstrapは「Commercial editionか」でなく「relay configが読めたか」でBYOK禁止を決めていた。
  そのため今回のresource欠落では古いPersonal key/cloud healthへ縮退し、未認証cloud表示を作れた。
- 最小修正はcompile-time editionでgeneric billing/LLM badgeをCommercialから除外し、Commercial headerが
  auth・usage・mode・availabilityを別々に表示する。auth確認中/失敗/signed-outでもloginを維持し、quotaは
  8秒で再確認導線へ終端、`entitledNow && !blocked && remaining>0`だけをcloud利用可とする。account eventは
  publish-free getterへ変更する。mainはedition identityでdirect providerを禁止し、PKCEをsingle-flight化する。
- artifact側は既存`commercial-100` resource/callback/pre-sign gateを変更しない。再ceremonyのprofile selectorを
  `commercial-live-initial`からcustomer `commercial-100`へ正し、dependency artifactは再利用しない。

## K5 negative/restored oracles

- Node 20.19.3 focusedは未認証pending、signed-out effect zero、quota timeout→retry、entitlement false/blocked、
  relay event publish-free、login rejection復旧、PKCE concurrent single-flight、Commercial config欠落時の
  provider fail-closeを通した。artifact factory 21/21はlocal Unix socket許可下で通過した。
- clean `commercial-100` buildはengine `f93918a4a6392897c262538bbadf484fbaafd4f6`、root
  `2359ab48330e7acc56b631e5e3e028da45721896`、server
  `ce2013412331aebacdabdc957195163d6f971e1d`、drivers
  `fdc9f046dad1029911407802574e5b8d3750f265`をbind。unsigned app factory SHA-256
  (directory-tree-v1)は`4d36b796c0c538d22bcce62d66fd3395162eeb03eb13b424f2efe9deb35a3e5e`、
  app.asar SHA-256は`1bedf2bc4e150d1bf7cfe89851d8324e0335c62aecc6ea03599088ca86e147e5`。
- actual packaged-asar UI oracleは通常clickでPASS。表示は`ログイン後に利用状況`、`モード: クラウド`、
  `クラウド利用: ログイン後に確認`、login enabled。click前external/network 0、click後intercepted
  `openExternal` 1、network 0。authorizeはexact Supabase origin、Google、PKCE、
  `jidotsuyaku://auth/callback`。quit前後のapp treeは不変だった。
- oracle自身が`.app`ファイル名を実行名と仮定し、factoryの`unsigned-commercial-100.app`を誤ってmissingに
  したため、actual `Info.plist/CFBundleExecutable`をclosed validationして解決するよう修正した。

## 2026-09-01 K6 visual hierarchy recheck

- **frozen baseline**: installed/notarizedで再現したスクリーンショット
  `/Users/taku/Desktop/screenshot/Screenshot 2026-09-01 at 17.36.43.png`。実物では「ログイン」
  `ログイン後に利用状況`、`mode`、cloud availabilityが同じcapsuleで横並びし、
  録音/同時通訳も囲い付きチップ+ON/OFF文字の二重表現だった。
- **design decision**: Apple HIGのtoolbar/button/label/layoutと、視認性・現実状態の可視化・
  minimalist designを受入基準とした。backend状態数と表示control数を1:1にせず、
  plain state+現在必要な1 actionへ統合する。
- **candidate mechanism**: `CommercialHeaderStatus`は未認証でplain `ローカル処理`+
  `ログイン`1ボタン、認証後も最大1ボタン。`HeaderBar`は「音声を保存」/
  「同時通訳」をplain switchにし、ON/OFF文字、個別枠、Unicode設定アイコンを除去。
  viewportではなく左右パネルを除いたmain-regionの960/800/520pxで意図的な
  grid再配置を行い、狭幅の設定はaccessible name付きアイコンに畳む。
- **actual visual evidence**: Electron 41の実rendererで強制dark / reduce-motion。
  `test-results/ui-ux/commercial-header/desktop-1440x900.png`
  (`0ba3733cebfd35f7465e382c45d6bdb8912a6e8e60780c37d0dd71dd0f896c7b`)、
  `compact-934x811.png`
  (`0a79b848c0283a7516aed6531352fdcabb3b551a073ebe1188fd2d7cc3920283`)、
  `reflow-320x900.png`
  (`ec70b8b8abee6b3b428c7123db1a7718160691c64d1bbddcc1ab9df5ce6ceb68`)。
  3幅で横overflow 0、全button/selectの中心hit、幅/高さ28px以上、header高さ42%未満を機械判定。
- **false-green challenge**: 初回320pxで言語selectが4.42pxはみ出しRED。上段の固定幅
  設定ボタンがgrid全体を広げていたため、狭幅だけ設定labelをアイコンへ畳んだ。
  復旧後は3幅すべてGREEN。purchase / payment / production network / sign / notary effectは0。
