# U2 引き継ぎ実装報告 — 2026-09-23

Commercialの購入・残量・Portalを、専用課金のtest APIに接続した。
実装とローカルの関連検証は完了。実アプリ・実購入・U3の消費接続・発売判定はこの証拠に含めない。
基点HEAD: `efc045952a3a90d1f8a885b95fb984c269f19841` + 引き継いだ未コミット差分。
Nodeは`.nvmrc`指定の`20.19.3`を使用した。

## 変更ファイルと理由

以下は前任の変更を含むU2差分。無関係のdirtyを一覧に混ぜていない。

| ファイル | 理由 |
|---|---|
| `src/shared/billing/tokenBilling.ts`（新規） | 月額・prepaid・catalogの専用DTO、欠損/型/安全整数の検査、整数・1未満表示 |
| `src/main/commercial/billing/tokenConfig.ts`（新規） | SDKと対応する公開test token検査、既存Authへの束縛、Stripe URL検査 |
| `src/main/commercial/billing/tokenBilling.ts`（新規） | main所有の購入意図、有限polling、Portal、明示source、logout失効 |
| `src/main/commercial/billing/tokenIntentStore.ts`（新規） | API/アカウント別の再送キーをsafeStorageで暗号化保存。URL/JWTは保存しない |
| `src/main/commercial/config.ts` | envと同梱runtime resourceに公開アプリトークンを追加 |
| `src/main/commercial/auth.ts` | 既存PKCEのaccess tokenで専用4 APIを呼ぶ。401更新再試行でも同じ購入キー |
| `src/main/commercial/edition.ts` | 旧購入coordinatorを専用サービスへ置換、IPC・focus/return・logoutを配線。live販売はfalseのまま |
| `src/main/commercial/billing/creditRelayBridge.ts` | 新DTOの通知と変化のない通知の抑制。旧円DTOへの変換を新経路には使わない |
| `src/main/editionBridge.ts`, `src/main/commercial/relay/coordinator.ts` | 次のrelay開始引数にfundingを追加。wireは変更しない |
| `src/main/externalOpen.ts` | E2E抑制ログでもStripe URL全体を記録しない |
| `src/shared/ipc.ts`, `src/preload/commercial/edition.ts`, `src/preload/edition/types.ts` | Portal/sourceのtyped IPC、購入引数sku |
| `src/renderer/src/billing/TokenBillingSurface.tsx`（新規） | 2本の棒、月額/追加残量、JST期限、停止理由、購入・Portal・明示選択 |
| `src/renderer/src/commercial/TokenBilling.tsx`（新規） | IPC取得・イベント反映とCommercial用課金sheet |
| `src/renderer/src/commercial/account.tsx`, `billing.ts`, `edition.tsx` | 円残高/チケットの旧表示から専用surfaceへ接続 |
| `src/renderer/src/App.tsx`, `src/renderer/src/components/SettingsModal.tsx` | Commercialの課金入口を新surfaceに統一 |
| `src/renderer/src/personal/edition.tsx` | 従来のAccountBillingSurfaceをre-export。Personalの実装・挙動を変更しない |
| `tests/tokenBilling.test.ts`, `tests/tokenBillingContract.test.ts`, `tests/tokenBillingSurface.test.tsx`, `tests/helpers/tokenBillingFixture.ts`（新規） | trust boundary、U1 producer/OpenAPI整合、表示、購入/lifecycle |
| `tests/commercial.test.ts`, `tests/commercialAdmission.test.tsx`, `tests/commercialRuntimeConfig.test.ts` | 実HTTP consumer、main IPC/renderer配線、resource検査 |
| `tests/quotaContract.test.ts`, `tests/billingReducerWiring.test.ts`, `tests/billingSurface.test.tsx`, `tests/electronTrustBoundary.test.ts` | 旧課金契約を新契約の負例・配線検査へ置換 |
| `docs/SPECS.md` | S38-U2のengine挙動と検証先 |
| このディレクトリ | 実行結果・失敗全文・PM向け引き継ぎ |

今回の継続で修正した反例は、status配列を文字列に強制変換して受理する問題、購入応答喪失時にpollingしない問題、期限切れ購入を解除できない問題、logout後に遅延Portal応答がpollingを再開する問題、月額の正の端数残量を表示しない問題、別skuの同時要求へ先行購入の成功を返す問題。
修正前にテストが失敗することを確認した（`regression-red.log`, `surface-red.log`, `concurrent-red.log`）。
他sessionのHeaderBar/style/locales/simultaneousGuard/AP-107などは編集していない。
git add/commit/reset/stash/checkoutは実行していない。

## 新しい経路

```mermaid
sequenceDiagram
  participant UI as Renderer/Preload
  participant Main as Main TokenBilling
  participant API as 専用Billing
  participant Browser as 外部ブラウザ
  UI->>Main: checkout(sku)
  Main->>Main: アカウント/API別に再送キーを保存
  Main->>API: JWT + sku + Idempotency-Key
  API-->>Main: id / URL
  Main->>Browser: HTTPS・完全一致Stripe host検査後に開く
  Browser-->>Main: focus / purchase return
  loop 最大4分・8回（focusも同じ予算）
    Main->>API: GET /v1/balance
    API-->>Main: 月額・prepaidの事実
    Main-->>UI: URL/JWTを含まないsnapshot
  end
```

- Portal: rendererの引数なしintent → main `/v1/portal` → `billing.stripe.com`検査 → 既存外部遷移境界。
- source: 既定monthly → 明示IPCだけでprepaid → 次のrelay開始でsnapshot → logoutでmonthlyに戻る。残量変化や月額停止による自動切替はない。
- 再送: 応答不明時は同じsku/keyを再利用し、別skuへの差替えを拒否。再起動でも復元。serverが`checkout_expired`と確認した場合だけ旧意図を解除できる。新規購入の操作は利用者が選ぶ。
- 復帰: focus/activate/deep linkは購入成功の証拠にしない。反映はbalanceだけで表示する。手動の「もう一度確認」は明示操作で、自動pollingの無限延長ではない。
- 表示: 月額トークン/回数、JSTリセット、支払済期限、停止理由、追加分の期限をserver値から表示。正の端数は「残り1未満」、上限未到達の棒は100%に丸めない。
- 所有: 残量はcache。資金付与のwriterはbackendの署名済みStripe通知、消費許可のwriterはserver。rendererやreturn URLはどちらのwriterにもならない。

## 旧APIの扱い

`auth.ts`から課金用の`/api/catalog`, `/api/quota`, `/api/purchases/pack`, `/api/purchases/{id}`を外した。
新balanceを旧円DTOへ偽装するadapterはない。
旧purchaseCoordinator/purchaseStore/quotaState等の未使用moduleとその独立テストは、この作業では削除していない。

残る非課金経路は`/api/me`、`/api/consents/current`と`/api/consents`、`/api/admission/redeem`、`/api/support/tickets`と状態取得、`/api/me/export`、削除・取消・lifecycle-authority、`/api/initial-market/measurements`。
既存のLLM usage-token/LLM API、relay HTTP/WSも継続する。
既存PKCE callbackのaccount refreshも`/api/me`を使うので、製品全体から旧platform依存がなくなったという意味ではない。

## 実行結果

全コマンドで`export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH`。

| コマンド | 結果・全文 |
|---|---|
| `npm run typecheck` | PASS。`typecheck.log` |
| 下記Commercial関連コマンド | 22 files / 307 tests PASS。`commercial-tests.log` |
| `npm run test:edition-parity` | 14 files / 234 tests PASS。`edition-parity.log` |
| `npm test`（継続開始時の全体確認） | 341 files PASS、3 files FAIL、1 file skipped。3318 tests PASS / 6 FAIL / 11 skipped。`npm-test-full.log` |
| `npm run check:docs` | 文書リンクは509 Markdown / 250 metadata ID / 2 manifestでOK、2ホップ警告203。併走するroot pricing checkerは19件FAIL。`check-docs.log` |
| live mode guardを一時的に外して負例1件を実行 | 期待どおりFAIL後、sourceをbyte単位で復元。その後関連suiteをPASS。`live-guard-mutation.log` |
| `git diff --check` | PASS |

```sh
JIDO_EDITION=commercial node node_modules/vitest/vitest.mjs run \
  tests/tokenBilling.test.ts tests/tokenBillingContract.test.ts tests/tokenBillingSurface.test.tsx \
  tests/commercial*.test.ts tests/commercial*.test.tsx tests/billing*.test.ts \
  tests/quotaContract.test.ts tests/serverContractParity.test.ts tests/uiIpcRegistry.test.ts \
  tests/electronTrustBoundary.test.ts tests/relay.test.ts --exclude tests/billingSurface.test.tsx
```

Commercialの最初の広い指定ではvitestの部分一致でPersonal専用Appテストを含む`billingSurface.test.tsx`も選ばれ、1件失敗した（`commercial-wrong-edition-selection.log`）。
このファイルは変更して弱めず、既定Personalのedition parityで58件を検証した。Commercialでは明示excludeし、専用surface・main IPC・HTTP consumerを検証している。

全体6失敗の内訳:

- `hotkeyClaim.test.ts`: `defaults write`がsandbox内のテスト用preferencesへ書けない（1件）。
- `nativeShortcutService.test.ts`: native shortcut登録が`registration-failed / -9868`（2件）。
- `packaging.test.ts`: native build-lib SHA不一致、calendar-apple/manifest欠落、pkg署名確認の期待不一致（3件）。

失敗全文は上記ログに保存した。native再build・権限変更・署名による解消は行っていない。
`npm test`内ではfixture用preflight/署名検査が呼ばれるが、配布build・署名作業・公証・実アプリ起動は行っていない。
外部サービスの確認は実施せず、U1 handlerのテストは認証・store・paymentsをローカルfakeに置換した。

追加/更新テストが守る条件:

- 公開tokenの別origin/http/別project/live/改変path拒否、host偽装/資格情報付きURL/ポート違い拒否。
- 全balance必須field、整数の負数/文字列/小数/安全整数外、grant/rate欠損・型不正の拒否。
- 応答喪失・同時要求・Auth refresh・再起動で同一key、保存失敗時は課金API未到達、別account/APIの意図分離。
- 401の更新再試行上限、409/404/503の固定エラー、未定義のserver文字列をrendererへ漏らさない。
- logout後の遅延応答を失効、未設定gateで外部effectゼロ、期限切れから明示再購入、最大8回の自動再確認。
- main IPC → focus → server balance → renderer-safe snapshot、Portal、sourceの次回開始引渡し。
- 月額/追加の1未満、JST、二重上限、停止理由、旧金額表現の不在。

旧quota testsの「held_sen欠損=0」「円/推定秒数」の検査は、新契約の必須`held_micro`/`tokens_held_micro`とsafe integer拒否に置換した。
旧preview/旧purchase-statusの配線検査は、新surfaceへ直接token factsを渡す検査と旧API未呼出し検査へ置換した。Personalテストは維持した。

## U1/U3/PMへの引き継ぎ

U1 OpenAPI `0.2.0`と`src/app.js`を正本に実装した。依頼文の例との差は次のとおり。

- catalogは`grant_micro`/`monthly_tokens_micro`ではなく`tokens_micro`, `tokens`, `source`, `contract_version`。月額は`valid_days:null`、追加は`monthly_uses:null`。
- prepaid grantは`source_id`, `remaining_micro`, `held_micro`, `expires_at`が必須。
- rate featureは`unit`, `micro_per_unit`, `quantity_scale`が必須。
- U1実装の期限切れエラーは`checkout_expired`。これを受ける復帰処理を追加した。

参照したSHA-256:

```text
openapi.json d9733251c6e79b269cabf3e20c8b3b23b7ef4502f52bca8fed952fa56f1195cf
src/app.js 8f23aacdd8a5866fa70d21c49fe8128159552ffd104d57c5a5eb23275b19a13b
sdk/client.js a1e876dbee49a4e06ec1810e15400f1b1ee2b5f7e4bce1bd6fade81672afeb02
```

U3へのローカル引数は`startMeeting(meetingId, cloudAttempt, { source: 'monthly' | 'prepaid' })`。
coordinatorの`operationFunding`は開始時のreadonly snapshot。
**現在の旧relay wireへはserializeしていない。** U3は認証済み利用者と論理operationに束縛し、月額二重上限・prepaidをserverで認可すること。
同一操作の再接続で回数や原資を変えず、同時通訳等の別論理操作が`setCloudAttempt`から始まる場合のoperation境界もU3で確定する必要がある。
U2のsource選択を、消費接続が済んだ証拠にしない。

PM確認事項:

1. rootのpricing checkerが旧`purchase.resume`/`saleAllowed`構文を固定しているため19件失敗。新しいtest token条件・live拒否・各HTTP/外部遷移境界の検証に更新が必要。root filesは編集していない。
2. root互換性表・traceability・release planへ、専用購入接続と残る非課金/relay依存を反映する。
3. 既存runtime authorityは旧非課金・relay用のまま必要。公開tokenだけではそれを生成/代替しない。staging Auth originが既存authorityと一致する組合せで統合する。
4. 金銭/権限変更の独立確認はPMがこの差分・証跡で行う。今回のローカル検証は実購入、署名済み通知、live解禁、実音声の証拠ではない。

## 設定とstaging実アプリの確認手順（PM用・未実行）

新しい値は`JIDO_COMMERCIAL_BILLING_APP_TOKEN`、同梱JSONの項目名は`billingAppToken`。
内容はoperatorが発行した`billing_pk_test_...`をそのまま設定する。分解したapiUrl/公開keyをrendererへ渡さない。

```sh
# 既存の正規Commercial authority設定を有効にしたPMの端末で実施
export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH
export JIDO_COMMERCIAL_BILLING_APP_TOKEN='<operatorが発行した公開test token>'
JIDO_EDITION=commercial npm run dev
```

Finder起動用は、既存の`commercial-runtime-config.v1.json`生成処理がこのenvを`billingAppToken`へ同梱する。
生成入口は`createCommercialRuntimeConfigResource` / `scripts/materialize-commercial-runtime-config.ts`。
既存packaged resourceへのenv overrideも検査する。token不正・別project・liveはconfig全体を拒否する。live gateをtrueに変更しない。

1. 既存Supabase originが`https://znsoevkvlnmvnvxiamkr.supabase.co`と一致する正規構成を確認し、Google PKCEでログインする。
2. 「料金と利用状況」でcatalog/balanceを取得し、販売例の固定値でなくstaging catalogの値が出ること、月額/回数/JST/支払済期限を確認する。
3. Stripe **test** Checkoutを開いて購入する。ブラウザから戻るだけでは付与されず、署名済み通知の後にbalanceが変わることを確認する。通知を遅らせても自動確認が有限で終わることを確認する。
4. 応答喪失を模擬し「同じ購入を再確認」で同じcheckoutを再取得する。別skuの無断差替えがなく、アプリ再起動後も同じ意図を復元することを確認する。
5. Portalを開き、顧客未作成404・既存月額409・購入進行中409・期限切れ・401/503の表示を確認する。
6. 月額停止と正のprepaid残量の状態で「追加トークンで続ける」を選ぶ。自動切替がなく、次のrelay開始引数だけprepaidになることを確認する。**実消費はU3統合後にserver側で確認**する。
7. 1 µT残量、JST翌月1日リセット、prepaid期限を確認する。logoutで表示/選択が消え、遅延応答で復活しないことを確認する。
8. 問題時はアプリを終了して公開tokenのoverride/同梱項目を外し、専用test購入を閉じる。旧課金購入へ自動fallbackはしない。

ログへJWT・メール・Checkout/Portal URL全体を出さない。今回これらの実値は取得・保存していない。
