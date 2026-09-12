# T139 — 柔軟な課金の表現(UI配線wave)

> **役割**: 2026-09-12のowner方向(端末内=全員無料・Boostだけ前払いクレジット・任意額の支援・累計支払額で特典)を
> engineの画面として表現する実装指示書。型と純関数([S68](../SPECS.md))は着地済み。実装者=Codex CLI、PM=Claude。
> **前提(着手条件)**: (1) root `docs/business/pricing-policy.json` の新policyVersion(VISION §9 #14のowner裁定)、
> (2) server契約改版(`openapi.yaml` に `customer_set` の `price_term` と `Me.feature_entitlements`)。
> (2)が来ると `tests/serverContractParity.test.ts` が形状照合へ切り替わる。(1)(2)の前に着手しない。
> **基底**: engine branch `fix/boundary-llm-seam` 以降のmaster。

## 共通規律

- TDD: 受け入れテストを先に赤で書く。`npm test` と `npm run typecheck` を通す
- 価格の数値・特典の閾値をengineに書かない(Commercial=server catalog / entitlements、Personal=参照fixture)
- 対象ファイル外の変更禁止 / IPCチャンネルは `src/shared/ipc.ts` の定数のみ / rendererから金銭状態を書ける形にしない
- 関連CORE: **CORE-7**(typed state→単一presentation selector。一画面一目的、一文一action、全edition・幅・zoom・theme・keyboard・言語で実画面検査)、
  **CORE-6**(表示事実でfail-closedにしない)、CORE-0(同性質の箇所を列挙)。関連AP: AP-78(契約の手写し。契約yamlを直接読む照合を先に足す)

## Packet 0 — 投影v2への切替(前提(1)(2)が揃った直後、最初に)

- 対象: `src/shared/commercialPricingPreview.ts`(`parsePricingPresentationV2`経由に変更。nullは`unavailable`)、`src/renderer/src/billing/AccountBillingSurface.tsx` と `src/renderer/src/commercial/billing.ts`(`plans`/`prepaid`参照を`local`/`boost`/`support`へ)、`tests/e2e/commercialHeaderUx.e2e.ts`
- 仕様: S68-5。単位は円残高(`creditSen`)で「1時間」は`hourEstimatePhrase`の目安文だけ。E-dの「残高¥X(時価で約N時間)」はowner-9の`unitDecision.hourEstimate`(typical 1.1h/1,000円)を入力にする
- 受け入れ: 旧`plans`/`prepaid`参照が0 / v1 JSONを渡すと価格表なし表示 / root `npm run check:pricing-policy`の投影policyVersion照合が通る

## Packet 1 — 購入画面: Boostチケット + 任意額の支援

- 対象: `src/renderer/src/billing/types.ts`(`PriceSnapshot`に `customer_set` variant)、`billing/reducer.ts`、`billing/AccountBillingSurface.tsx`、
  `billing/copy.ts`、`src/main/commercial/types.ts`(`CommercialCatalogProduct` に `support` kind)、`commercial/billing/purchaseCoordinator.ts`(選択額をcheckout入力へ)、関連テスト
- 仕様: S68-2/S68-6。catalogはBoostチケット(1枚1,000円税込×N枚、段階割引なし)+任意額チャージ(`boost.topUp`、残高に入る)と、`customer_set{min,max,cadence}` の支援商品(残高に入らない)を別カードで出す。高額の二重確認は基盤のhosted checkoutが最終承諾を取る(engineは`decideHighAmountConfirmation`で額の再表示を任意に足すだけ。checkoutを止めない)。支援カードは額の直接入力+スライダー(1円刻み税込整数)、
  一回/月額のtoggle。`decideCustomerSetAmount` が唯一の判定: `free_continue`(0円)はcheckoutへ送らず「無料で使い続ける」導線へ、`invalid` は理由文、`checkout` だけがserverへ選択額を送る。
  月額は「次の請求周期から変更」の一文。UIの遊び(「応援」「お布施」)は見出しだけに許し、確認画面・法定表示は「対価」(S68-4)
- 受け入れ: 0円でfetch effect 0 / 範囲外は送らない / 選択額がserverへ改竄不能な形(server検証が正)で届く / 全UI言語の文面が `legalCopyViolations` で0 / 既存packの購入経路が回帰しない

## Packet 2 — 特典のentitlement駆動表示

- 対象: `src/renderer/src/commercial/account.tsx`、`src/shared/processingState.ts`(必要なら)、`src/main/commercial/auth.ts`(`refreshAccount` は済)、関連テスト
- 仕様: S68-3。`CommercialProfile.featureEntitlements` に `developer_contact` があるときだけ「開発者へ直接連絡」の導線を出す(隠しコマンドの解錠)。
  閾値・累計額・失効文言は持たない。権利が無い状態=解錠前と同じ表示。
- 受け入れ: entitlement有/無の2状態×全UI言語のsnapshot / `/api/me` に項目が無い旧serverで表示が壊れない

## Packet 3 — 端末内利用枠(N時間)の表示と停止(Nが設定された場合だけ)

- 対象: `src/shared/billing/flexiblePricing.ts`(済)、`src/main/runtime/AudioRuntime.ts` or `meetingProcessingMode.ts`(端末内の会議時間計測)、`src/renderer/src/components/HeaderBar.tsx`、関連テスト
- 仕様: S68-1。policyの `local_allowance` が `monthly_hours` のときだけ残量を表示し、枯渇で端末内の新規会議開始を止めて購入導線へ(進行中の会議は止めない=CORE-1)。
  `unlimited`(現状)では一切のUIを出さない。計測値の正本と月次リセットの所在(engineローカル/server報告)はPMが着手前に決める
- 受け入れ: `unlimited` で挙動差0 / `monthly_hours` で残量表示・枯渇停止・翌月復帰

## Packet 4 — 最終確認画面と法定表示

- 対象: `AccountBillingSurface.tsx` の確認段、`copy.ts`、Personal参照fixture(`src/shared/billing/*.json` の文面)
- 仕様: S68-4。特商法11条の表示(価格=利用者が入力した額、支払時期/方法、返品特約=R-25の未使用分のみ、支援の対価は提供開始後返金不可)を最終確認画面に載せる。
  「寄付/贈与/預ける/預かり/保証金/デポジット/プレゼント/抽選/景品」を使わない
- 受け入れ: 確認画面snapshotが全UI言語で `legalCopyViolations` 0 / 入力額が確認画面に表示される

## 完了条件

`npm test` / `npm run typecheck` / 実画面検査(Personal・Commercial、幅320〜1280、zoom 200%、dark/light、keyboard、全UI言語)。
SPECS S68 の該当行を更新し、AP追記は完了時にPMが行う。
