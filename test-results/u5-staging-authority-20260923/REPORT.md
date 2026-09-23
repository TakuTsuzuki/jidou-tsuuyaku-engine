---
id: engine/u5-staging-authority-20260923
type: runbook
status: active
updated: 2026-09-23
---

# U5 専用staging authorityの実装報告

Commercialを専用Stripe test環境へ接続する正規のstaging区分を実装した。
live販売gateは閉じたままで、既存live条件の回帰テストも維持している。
本報告は変更理由、ローカル検証、PMの実アプリ起動手順を所有する。
実アプリ確認後は証拠と未確認事項を更新する。

作業開始時HEADは`efc045952a3a90d1f8a885b95fb984c269f19841`。
U2/U3bを含む未コミット差分に必要箇所だけ追記した。
対象ファイルの開始時点は`/private/tmp/u5-staging-baseline-20260923/`へ退避し、U5だけの差分を[changes.patch](changes.patch)に保存した。
外部ネットワーク、Keychain、配備、署名、Gitのadd/commit/reset/stash/checkoutは実行していない。
`billing/`は変更していない。

## authorityと変更理由

| 変更箇所 | 挙動と理由 |
|---|---|
| `src/main/commercial/config.ts` | `commercialStaging`を追加。root/serverのSHA-256、`endpointClass: staging`、`stripeMode: test`、`releaseTargetId: commercial-staging-initial`を検査。返却environmentもstagingとし、live authorityを装わない |
| 同上 | 専用`billing_pk_test_` tokenとrelayを必須にする。tokenのappIdは`jido`、Auth originはSupabaseと一致、relay originはserverの`relayOrigins`に存在すること。API originだけの許可へfallbackしない |
| 同上 | rootにlive/stagingの両方が存在する場合、片方の区分、release ID、Stripe modeが異なる場合、token/relay欠落、origin/hash不一致を拒否。liveの既存必須項目は維持。serverの新stripeMode項目を明示した場合はrootとの矛盾も拒否 |
| 同上 | dependency IDとauthority pointerもstagingを明示。既存product ID `commercial-100`とcontract ID `Commercial100`は製品識別として維持。配布resourceの生成と読込はlive専用のまま |
| `src/main/commercial/auth.ts` | stagingの旧API依存だけを分岐。下表参照。Supabase Auth、billing、relayの認証と失効処理は維持 |
| `src/main/commercial/types.ts`、`src/renderer/src/commercial/account.tsx` | mainが検証したenvironmentだけを既存Auth DTO経由で渡す。既存Header表示部品に「テスト環境（実際の請求は発生しません）」を追加。未ログイン中も表示し、キー、token、URLはrendererへ渡さない。英語UIには英語の同義文を表示 |
| `scripts/materialize-staging-authority.ts`、`.gitignore` | CLI/envから公開設定だけを受け取り、`.local/staging-authority/run-*/`へroot/server JSON、`dev.env`、`sha256.json`を生成。毎回新しいディレクトリを使い上書きしない。stdoutはパス、env名、コマンドだけ |
| `docs/SPECS.md`、`docs/ANTIPATTERNS.md`、`docs/HANDOVER.md` | S37-U5、AP-96追補、staging入口の現在地を更新 |

```mermaid
flowchart LR
  E[明示envとSHA] --> V[root commercialStagingとserverの一致検証]
  V --> A[Supabase Auth]
  A --> B[専用billing: balance / checkout / portal]
  A --> R[専用relay: session開始]
  V --> U[Headerのstaging表示]
  V --> X[旧platform APIは利用不可]
  V --> G[live販売gateはfalseのまま]
```

ローカルauthorityの参照名はtest環境の所有範囲を示す固定ラベルで、実際のStripe accountや秘密鍵を発行するものではない。
検証器は公開tokenとauthorityの整合性を確認する。
実際のStripe modeとproviderの認可はbackendが強制するため、ローカル検証だけでbackend設定まで証明したとは扱わない。

## apiOriginと旧APIの扱い

stagingの`apiOrigin`には専用Supabase originを入れ、`supabaseOrigin`との一致を要求する。
旧kakigori staging APIは不要。
`apiOrigin`を使う旧API送信はstagingで拒否するため、Supabaseへ`/api/me`等を送らない。
課金はtoken内の`apiUrl`、音声は必須の`relayUrl`を使う。

| 旧処理 | stagingでの扱い | 必要な理由 |
|---|---|---|
| `/api/me` | Auth snapshotを返す。profileはnull | PKCE完了後の`refreshAccount()`失敗がログインを失敗扱いにしていた。旧profileの成功を捏造しない |
| `/api/consents/current` | 認証済みかつ失効処理中でない場合だけ空の旧要件を返す | `resolveBoostEntry()`と設定画面の共通入口。専用test環境に存在しない旧同意gateで開始を塞がない |
| `/api/initial-market/measurements` | 未送信としてfalseを返す | 購入復旧が不要な旧APIの応答を待たない |
| その他の旧API | `server_unavailable`、通信なし | 同意書込、招待、support、export/delete等を成功扱いにせず、既存コードを残す |
| 旧managed LLM | usage token取得不可 | 会議要約等の旧platform機能は未提供。既存の議事録lane単位縮退に従い、専用relay開始の必須条件にはしない |

残高、購入、relayのサーバー側認可は省略していない。
失効中や未ログイン時は入場を拒否する。
購入許可は既存U2の「検証済みtest token、ログイン済み、admission非失効、UI previewではない」のまま。
`COMMERCIAL_LIVE_SALE_ALLOWED = false`は変更していない。

## 検証結果

使用Nodeは`/Users/taku/.nvm/versions/node/v20.19.3/bin/node`。

| 検査 | 結果 | 証拠 |
|---|---|---|
| 新規authority正例の実装前テスト | 想定どおり失敗 | [red.log](red.log) |
| `npm run typecheck` | PASS | [typecheck.log](typecheck.log) |
| Commercial関連vitest | 15 files / 249 tests PASS | [related-tests.log](related-tests.log) |
| `npm run test:edition-parity` | 14 files / 234 tests PASS | [edition-parity.log](edition-parity.log) |
| `npm run check:docs` | 文書検査PASS（510 Markdown / 251 ID）。既存pricing checker 19件FAIL | [check-docs.log](check-docs.log) |
| `git diff --check` | PASS | 実行時確認 |

pricing checkerの19件はU2/U3bの報告と同じ旧`purchase.resume` / `saleAllowed`構文への期待不一致。
今回`src/main/commercial/edition.ts`は変更せず、live販売gateがfalseのままtest購入ができることを新しいjourneyテストで確認した。
checker自体を新課金経路へ更新する作業はPMに残る。

関連テストのコマンド:

```sh
export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH
JIDO_EDITION=commercial npm test -- \
  tests/stagingAuthority.test.ts tests/stagingRuntime.test.ts tests/stagingHeader.test.tsx \
  tests/commercialRuntimeConfig.test.ts tests/commercial.test.ts tests/commercialAdmission.test.tsx \
  tests/commercialBootstrap.test.ts tests/commercialManagedLlm.test.ts \
  tests/tokenBilling.test.ts tests/tokenBillingSurface.test.tsx \
  tests/relay.test.ts tests/relayDedicated.test.ts tests/relayDedicatedIntegration.test.ts \
  tests/billingSecurity.test.ts tests/electronTrustBoundary.test.ts
npm run typecheck
npm run test:edition-parity
npm run check:docs
```

新規テストはauthorityの正例と拒否例、配布resourceへの混入拒否、生成CLIのhashと公開値非表示、Headerの表示を検査する。
`stagingRuntime.test.ts`は実際のedition/controller/TokenBilling/relay coordinator/HTTP clientを通し、ログイン→balance→checkout→portal→Boost入場→同時通訳relay開始→ログアウトを確認する。
HTTP応答とWS transport、Electron、safeStorageはmockで、外部通信とKeychainを使用しない。
既存`relayDedicatedIntegration.test.ts`はloopback内の実relayと実WS clientの結合であり、実providerへは接続しない。
途中のjourney失敗はfixtureのJWT subject欠落とcleanup active応答欠落を修正したもので、製品guardを緩和して通していない。

## PMの起動手順

公開Supabase keyと専用`billing_pk_test_` tokenを既存の公開設定から用意する。
スクリプトはKeychainや`.env`を探索しない。
service-role、`sb_secret_*`、Stripe secret keyは入力しない。
Supabaseの旧anon JWT（role=anon）と`sb_publishable_*`は入力可能。
token内authKeyも公開形式で検査する。

engineディレクトリで次を実行する。
公開値の実体はコマンド例と報告には記載しない。

```sh
cd /Users/taku/自動通訳くん/engine
export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH
export JIDO_COMMERCIAL_SUPABASE_URL=https://znsoevkvlnmvnvxiamkr.supabase.co
export JIDO_COMMERCIAL_RELAY_URL=https://jidotsuyaku-billing-relay-staging.fly.dev
# 公開keyを貼り付け、Enter（画面へ表示しない）
read -r -s JIDO_COMMERCIAL_SUPABASE_ANON_KEY
export JIDO_COMMERCIAL_SUPABASE_ANON_KEY
# 公開billing tokenを貼り付け、Enter（画面へ表示しない）
read -r -s JIDO_COMMERCIAL_BILLING_APP_TOKEN
export JIDO_COMMERCIAL_BILLING_APP_TOKEN
node --import tsx scripts/materialize-staging-authority.ts
```

引数方式も利用できる（引数がenvより優先）。

```sh
node --import tsx scripts/materialize-staging-authority.ts \
  --supabase-url="$JIDO_COMMERCIAL_SUPABASE_URL" \
  --supabase-key="$JIDO_COMMERCIAL_SUPABASE_ANON_KEY" \
  --relay-url="$JIDO_COMMERCIAL_RELAY_URL" \
  --billing-token="$JIDO_COMMERCIAL_BILLING_APP_TOKEN"
```

出力された`From engine/: source ... && npm run dev ...`を実行する。
以下はその形で、`run-XXXXXX`と`jido-staging-YYYYYY`を出力された実際のパスへ置き換える。
専用user-data-dirを`os.tmpdir()`配下に置き、通常アプリの保存済みログインと会議データを分離する。
Chromiumが継続的に書き込むprofileをengine配下へ置くとelectron-viteの監視と衝突するため、authorityとは別の一時ディレクトリを使う。

```sh
source '/Users/taku/自動通訳くん/engine/.local/staging-authority/run-XXXXXX/dev.env'
npm run dev -- -- --user-data-dir="${TMPDIR:-/tmp}/jido-staging-YYYYYY/user-data"
```

`dev.env`が設定する名前:

- `JIDO_EDITION=commercial`
- `JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH`
- `JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256`
- `JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH`
- `JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256`
- `JIDO_COMMERCIAL_SUPABASE_ANON_KEY`
- `JIDO_COMMERCIAL_RELAY_URL`
- `JIDO_COMMERCIAL_BILLING_APP_TOKEN`

root/serverのbyteを変更した場合は古いhashで起動せず、生成スクリプトを再実行する。
生成先はgit除外、ファイルはmode 0600、新規ディレクトリはユーザー専用。
失敗時は秘密値を表示せず例外終了し、入力不成立なら出力ファイルを作らない。
通常環境へ戻すときはアプリとこのshellを終了し、既存の通常起動手順を使う。

実アプリ確認は次の順で行う。

1. ログイン前からHeaderにテスト環境表示があることを確認する。
2. Googleログインを完了し、専用Supabaseのユーザーでbalanceを取得する。OAuth provider、redirect許可、macOSのcallback配送は実環境側で確認する。
3. Stripe testのCheckoutを開き、test購入後に残高を再取得する。Portalも開く。実請求の販売gateを変更しない。
4. 月額の利用権または明示選択したprepaid残量を用意し、会議と同時通訳を開始する。専用relayで新sessionと原資が一致すること、字幕と音声を確認する。
5. 停止とログアウトを行い、relay終了、送話停止、マイク復元を確認する。旧consent取得が入口を塞がず、旧managed LLM失敗が同時通訳を止めないことも確認する。

## 未確認事項

実アプリ起動、Google OAuth、Stripe test決済、Fly上のrelay、実音声のE2Eは未実行。
外部ネットワークとKeychainは禁止されているため、ローカルmockの合格をこれらの証拠へ読み替えない。
`npm run test:e2e`は通常profileが外部providerを使うため未実行で、実機確認は上記手順をPMへ引き渡す。
全体`npm test`は今回再実行せず、指定された関連suiteとedition parityを検証した。
製品のlive販売解禁、配布staging artifact、旧platform機能の代替実装は今回の範囲外。
金銭と権限の独立レビューはPMが本差分と証拠で行う。

## U5-fix — staging表示の配置修正（2026-09-23）

この追補が、上記のHeader表示に関する説明・図・実機確認手順1を置き換える。
`CommercialHeaderStatus`はU5前のコメントを含む`return null`実装へ完全一致で復元した。
`tests/commercialCredentialStartup.test.ts`は変更していない（開始時コピーとbyte比較済み）。

- `CommercialStagingNotice`はmain所有の`environment`だけを表示へ投影する。Commercial設定の先頭へ置き、既存Auth DTOを使うため認証の再読込は増やさない。
- CommercialのTokenBilling先頭では`CommercialBillingStagingNotice`が既存IPCから`environment`だけを読む。auth/quotaの判定・所有は追加しない。
- HeaderとPersonalには表示しない。設定で課金を開いた際は表示を重複させない。日本語・英語の既存文言を維持。
- `stagingHeader.test.tsx`の環境表示ケースを新部品へ移し、`commercialStagingNotice.test.tsx`に9件追加。Headerのauth/quota読込ゼロ、設定のログイン前後・失効中、課金のstaging/live/未指定、DTOのenvironment以外を読まないこと、Personal非表示を検査する。
- S37-U5とANTIPATTERNSへ今回の配置と再発防止を反映。途中で検出した設定の余分な認証読込は実装側を修正し、既存テストを維持した。

| 検査 | 結果 | 証拠 |
|---|---|---|
| 修正前S55 | 既存安全テストの失敗を再現（新部品のsuiteは実装前のためimport失敗） | [u5-fix-red.log](u5-fix-red.log) |
| `npm run typecheck` | PASS | [u5-fix-typecheck.log](u5-fix-typecheck.log) |
| 指定Commercial / tokenBilling / relayテスト | **15 files / 248 tests PASS**（新規9件を含む） | [u5-fix-related-tests.log](u5-fix-related-tests.log) |
| `npm run test:edition-parity` | **14 files / 234 tests PASS** | [u5-fix-edition-parity.log](u5-fix-edition-parity.log) |
| 既存staging表示ケース | **1 file / 4 tests PASS** | [u5-fix-staging-notice.log](u5-fix-staging-notice.log) |

指定コマンドはNode v20.19.3をPATH先頭にして実行した。
開始時ファイルは`/private/tmp/u5-fix-baseline-s1usjao9/`へ退避し、その内容を基準に必要箇所だけ編集した。
Git操作・外部通信は実行していない。relay結合テストの通信はローカルloopbackのみ。
全体`npm test`と実アプリ/E2Eは未実行で、今回の検証は指定suiteと追加回帰テストの範囲。
実機確認では、Headerに表示がないこと、Commercial設定と課金画面の先頭にログイン前後ともテスト環境表示があること、Personalには表示がないことを確認する。

文書更新後の`npm run check:docs`もPASS（pricing policy full scopeを含む）。[u5-fix-check-docs.log](u5-fix-check-docs.log)。上記U5時点のpricing checker失敗は今回の再検査では再現していない。

## U6 — Commercial起動時の入場判定ループと開発profile配置（2026-09-23）

原因は、窓表示前の`bootCloudAuthority → startBoostRuntime`で、未hydrationのCommercialが解決済みPromiseの`checking`を返し、`resolve_entry`完了の再調停が同じ効果を再発行する閉路だった。
PMはCDPでこの閉路とCPU占有、500ms遅延による窓表示を確認済み。本作業ではローカルの回帰テストで再発行を確認した。
`commercialRuntimeConfig`の同期JSON読込は閉路の中で繰り返されていた。任意のキャッシュ変更は行わず、byte固定のauthority検証を維持した。

| 修正箇所 | 内容 |
|---|---|
| `src/main/commercial/edition.ts` | 資格情報loading・admission封鎖中は`unavailable / verification_failed / bounded`で終端。認証・残高・relay認可を迂回しない |
| `src/main/boost/reconciler.ts` | 外部からの再評価要求と内部の効果完了を分離。常時`checking`のportも1要求につき1回で停止し、終端値へ変換してbusyを解除。外部の事実・操作・refresh/kickで再評価でき、飛行中の要求は次の1回へまとめる。後から届く正規のentry事実は上書きしない |
| `src/main/runtime/UiIpcRegistry.ts`（確認のみ） | 既存の窓表示後`hydrateCredential → refreshBoostEntry → recoverPurchaseSingleFlight`を維持。S55テストへrefresh順序の検査を追加し、既存検査は削除・緩和していない |
| `scripts/materialize-staging-authority.ts` | user-data-dirを`os.tmpdir()/jido-staging-<run>/user-data`へ変更。authorityは従来の`.local/staging-authority/run-*/`に維持し、stdoutの起動案内と上記PM手順を更新 |
| `docs/SPECS.md` / `docs/ANTIPATTERNS.md` | S66-4とS37-U5、再発防止のU6追補を更新 |

検査中に、再発行を止めるだけではbusyが残ることを既存Boost網羅探索が検出した。
実装を終端値への変換まで補強し、探索器・既存テストの期待値を変えずに通過させた。
`boostEntrySettlement.test.ts`は常時checking、macrotaskへの復帰、provider効果完了では再発行しないこと、外部再評価、飛行中の要求、正規entryの受理を検査する。
`stagingRuntime.test.ts`は実edition/controller/reconcilerで、読込開始前・読込中の終端と、hydration後の再評価でreadyへ進むことを検査する。資格情報reader・HTTPはmockである。

Node v20.19.3をPATH先頭にした検証結果（suite間に重複があるため件数は合算しない）:

| 検査 | 結果 | 証拠 |
|---|---|---|
| 実装前の回帰テスト | 想定どおり6件FAIL、26件PASS。常時checkingの4経路、Commercial loading、profile配置を検出 | [u6-red.log](u6-red.log) |
| `npx --no-install tsc --noEmit` | PASS（ローカル導入済みtsc。外部取得なし） | [u6-typecheck.log](u6-typecheck.log) |
| 指定Commercial / Boost / relay / tokenBilling glob全件 | **18 files / 264 tests PASS** | [u6-related-tests.log](u6-related-tests.log) |
| `npm run test:edition-parity` | **14 files / 234 tests PASS** | [u6-edition-parity.log](u6-edition-parity.log) |
| 追加回帰・既存S55 / S66-4・Boost網羅探索 | **14 files / 99 tests PASS** | [u6-regression.log](u6-regression.log) |
| `npm run check:docs` | PASS（pricing full scopeを含む。既存の索引深度警告あり） | [u6-check-docs.log](u6-check-docs.log) |

```sh
export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH
npx --no-install tsc --noEmit
JIDO_EDITION=commercial node node_modules/vitest/vitest.mjs run tests/boost*.test.ts tests/commercial*.test.ts tests/commercial*.test.tsx tests/relay*.test.ts tests/tokenBilling*.test.ts*
npm run test:edition-parity
JIDO_EDITION=commercial node node_modules/vitest/vitest.mjs run tests/boostEntrySettlement.test.ts tests/stagingRuntime.test.ts tests/stagingAuthority.test.ts tests/commercialCredentialStartup.test.ts tests/boost tests/cloudCredentialTransition.test.ts
```

開始時ファイルは`/private/tmp/u6-baseline-7g2ci62b/`へ退避。開始時との差分は[u6-changes.patch](u6-changes.patch)に保存した。Git操作・外部通信は行っていない。
既存relay結合テストはloopback通信のみ。今回の対象ファイルへ必要箇所だけ編集し、無関係な差分は操作していない。
全体`npm test`、実Electron起動、実providerを使う`npm run test:e2e`は未実行。指定検証と追加回帰の合格を実機確認済みとは扱わない。
PMの残る確認は、生成CLIが示すtmpdirのprofileでrelay設定済みCommercialを起動し、窓が表示されCPU占有が続かないこと、表示後のhydrationと入場再判定、ログイン・停止・再開が成立すること。必要なstaging外部操作は上記PM手順に従う。
