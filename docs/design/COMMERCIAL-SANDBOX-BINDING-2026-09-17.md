---
id: engine/commercial-sandbox-binding
type: design
status: superseded
tags: [billing, ipc]
updated: 2026-09-24
superseded_by: ../SPECS.md
---

# Commercial クライアントの sandbox(staging)束縛 — 提案

> **superseded(2026-09-24)**: 前提の旧platform(kakigori)向けsandbox pairは不要になった。stagingはU5のローカル専用staging authority([SPECS S37-U5](../SPECS.md))、発売経路はDEC-45の専用課金。以下は裁定前の提案の記録。

> **役割**: 「Commercial staging を検証する」ために欠けている**唯一の構造**を特定し、信頼境界を変えずに
> 埋める設計を owner 裁定へ出す。裁定前に実装しない(S37-7 と `tests/redesign/commercialLifecycle.test.ts`
> の「live/live のみ許可」を engine が独断で緩めない)。

## 1. 事実(2026-09-17 調査)

| # | 事実 | 根拠 |
|---|---|---|
| F1 | Commercial クライアントの相手先は **byte-fixed な root/server authority pair** だけから解決される(`commercialRuntimeConfig()`)。URL env は禁止 | `src/main/commercial/config.ts`、S37-7、`commercial100PackagedJourney.test.ts` |
| F2 | 追跡されている pair は **live(本番 `jidotsuyaku-relay-prod.fly.dev`)の 1 組だけ**。root `RELEASE-ENVIRONMENT-0.3.json#/commercialSandbox` は `apiOrigin`/`supabaseOrigin`/`credentialIssuerId` が **null**。server には `commercial-live-public-authority.json` しか無い | root/server の該当 JSON |
| F3 | 検証器は `endpointClass: 'live'` かつ `stripeMode: 'live'` 以外を **null に閉じる**。sandbox class は構築不能 | `resolveCommercialRuntimeConfig` |
| F4 | `scripts/e2e/commercial-staging-smoke.ts` は `commercialRuntimeConfig()` を要求するため、成立させると**本番 relay を叩く**。2026-08-24 の staging 証跡は URL env 時代のもの(その後 `679bf7e` で禁止) | `test-results/commercial-staging/commercial-staging-smoke.json` |
| F5 | DEC-29 は「Commercial は sandbox まで」だが、engine クライアント側に sandbox の束縛経路が存在しない | root DEC-29 |

結論: **Commercial の staging 検証(RELEASE-PLAN B2 の C1〜C9 実測・LE2E-07b/08)は、現状のコードでは構造的に実行不能**。
smoke は 2026-09-17 に「live authority では拒否」へ変更した(AP-96)。誤って本番へ向かう経路は塞いだが、staging へ向く経路は未実装。

## 2. 提案(裁定を求める点)

**sandbox を live と同じ形の byte-fixed pair にする**。URL env の復活はしない。

1. root `#/commercialSandbox` を non-null にする(owner 入力): `apiOrigin=https://jidotsuyaku-relay-staging.fly.dev`、
   `supabaseOrigin`(staging Supabase project origin)、`credentialIssuerId`(staging relay の OpenAI project ref)、
   `providerCredentialRef` / `operatorCredentialRef`(fly-secret 参照名。値は入れない)。`endpointClass: 'sandbox'`、`stripeMode: 'test'`、
   `realMoneyAllowed: false` は現状のまま。
2. server に `packages/core/config/commercial-sandbox-public-authority.json` を追加(live 版と同じ schema、
   `releaseTargetId: 'commercial-sandbox-initial'`、`endpointClass: 'sandbox'`、`supabaseAnonKeySha256` = staging publishable key の SHA-256)。
   静的テスト `commercialSandboxPublicAuthority.test.ts` で secret 混入を拒否。
3. engine `resolveCommercialRuntimeConfig`: server projection の `endpointClass` で root 節を選ぶ(`live`→`commercialLive`、`sandbox`→`commercialSandbox`)。
   交差 pair(server=sandbox × root=live など)は null。戻り値に `environment: 'live' | 'sandbox'` を載せ、
   `dependencyReleaseTargetId` は `commercial-live-initial | commercial-sandbox-initial`。
4. 見分け: sandbox 構成では header に「SANDBOX」バッジを常時表示し、`saleAllowed` は現行どおり `COMMERCIAL_LIVE_SALE_ALLOWED=false` に従う(Stripe test mode の購入導線を開くかは DEC-31/32 の裁定に従う。本提案は触らない)。
5. `validateCommercialEnvironmentPair` を `live/live` と `sandbox/sandbox` を許可・交差を拒否へ改める(`commercialLifecycle.test.ts` の期待を改版)。
6. artifact factory `commercial-sandbox` profile が sandbox pair を materialize する(現状は runtime resource を同梱しない=ログイン不能 artifact)。

**変えないもの**: live の判定条件・S37-7 の「5 env 全揃いの explicit override だけ」・publishable key 以外を同梱しない(CORE-0b)。

## 3. owner に必要な入力(公開値のみ。secret は不要)

- staging Supabase project の origin と **publishable key**(`sb_publishable_…`。service-role/secret は不可)
- staging relay の OpenAI project ref(`credentialIssuerId`)と fly-secret 参照名 2 つ
- 上記を root `RELEASE-ENVIRONMENT-0.3.json#/commercialSandbox` と server 側 projection に置く許可(root gate `check-plan-0.3.mjs` の
  `commercialSandbox` 参照は `retentionExceptionIds` だけなので、追記は既存 gate を壊さない見込み。実施時に再確認)

## 4. 裁定後の作業量(見込み)

engine 半日(config・型・テスト・バッジ・smoke)、server 1 時間(projection+静的テスト)、root 30 分(JSON 追記)。
その後 `npm run build:commercial`(sandbox pair を env で渡す)→ `scripts/e2e/commercial-staging-smoke.ts` → C1〜C9 の staging 実測へ進める。
