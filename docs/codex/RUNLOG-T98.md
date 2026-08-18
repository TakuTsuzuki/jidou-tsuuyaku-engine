---
id: engine/runlog-t98
type: handover
status: active
tags: [ui, ipc, billing, security, release]
updated: 2026-08-18
---

# RUNLOG — T98 Commercial UI minimum

> **役割**: T98実装の実行記録。仕様の正は[SPECS S38](../SPECS.md#s38-commercial-account-minimum-ui-t98)と[Commercial UX](../../../docs/product/COMMERCIAL-UX-SPEC.md)。
> **更新条件**: T98の実装・検証結果・未解決判断が変わるとき。

## Scope

- packet: T98のみ。T99 relay client / quota exhaustion時の音声縮退は実装していない。
- related CORE: **CORE-0** (Personal/Commercialの同じ境界をmain・renderer・bundleへ適用)、**CORE-6** (残高表示/購入通信は音声laneをブロックしない)。
- related AP: **AP-17** (edition成果物も同時検証)。

## Result

- CommercialだけにPKCE browser login、`jidotsuyaku://auth/callback`、main側safeStorage永続token、`/api/me`/quota/consent/catalog/pack購入を追加した。access/refresh tokenはrenderer DTO・IPC payloadに含めない。
- checkout URLはHTTPS、userinfoなし、non-default portなし、allowlist host完全一致のときだけOS標準browserで開く。カード入力UIは置いていない。
- HeaderBarのedition境界に30秒quota表示を追加し、Commercial設定で同意とpack確認・購入を提供する。server errorはUX-SPEC §12 v1固定copyのみを表示する。

## TDD and verification

| 条件 | コマンド | 出力要約 |
|---|---|---|
| TDD red | `npm test -- --run tests/commercial.test.ts` (実装前) | `Cannot find module '../src/renderer/src/commercial/errorCopy'`、suite failed |
| T98 unit | `npm test -- --run tests/commercial.test.ts` | `1 passed`, `4 passed` (allowlist変異、PKCE state、token非露出、v1 error copy網羅) |
| edition regression | `npm test -- --run tests/packaging.test.ts` | `1 passed`, `9 passed` |
| 型 | `npm run typecheck` | exit 0 |
| 文書 | `npm run check:docs` | `OK: 222 Markdown、72 metadata ID、2 manifest、governance v2` |
| Personal build | `npm run build:personal` | exit 0。Personal manifest、Commercial code不在のpreflightが緑 |
| Commercial build | `npm run build:commercial` | exit 0。Commercial manifest、Personal BYOK設定不在のpreflightが緑 |
| final Commercial preflight | `npm run preflight:dist -- --edition=commercial` | `OK: extraResources の実体と commercial edition bundle は検査済みです` |
| sandbox診断 | `node -e "require('node:net').createServer().listen(18763, '127.0.0.1')..."` | `EPERM` |

## decision-required / skips

- decision-required: なし。Supabase URL/anon keyは`.env.commercial.example`のplaceholderのみで、実値は書いていない。
- `npm test`全体は実行を試みたが、sandboxでlocalhost listenerが`EPERM`になるため完走結果を得られなかった。T97と同じ固定port系の制約であり、上記の直接listener診断で再現した。通常のローカルmacOS環境で`npm test`を再実行する必要がある。
- E2EはT98の範囲では実行していない。実サーバ/Supabase/Stripe設定を必要とするため、PMの統合受入(T100)で実施する。

## PM受け入れ時の修正(2026-08-18)

1. **Idempotency-Keyの再利用**: `createPackCheckout`が毎回新規UUIDを生成していたのを、
   成功まで同一キーを保持する形へ修正(auth.ts)。01 §5の様式=同キー再送で既存
   purchase_intentのcheckout_urlを再現し、応答喪失の再試行でpurchase行・Checkoutを増やさない。
2. **警告文言**: warn_levelの意味は「残りN分」であり「N分前」ではないため、
   account.tsxの2箇所を「残りN分警告」へ修正。
3. PM環境での全数再実行: unit 768緑 / typecheck緑 / 両editionビルド+preflight緑 /
   両asarの相互マーカー汚染ゼロ / E2E本線(受け入れ時に実行)。
