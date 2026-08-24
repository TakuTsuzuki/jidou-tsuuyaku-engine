---
id: engine/runlog-t97
type: handover
status: active
tags: [release]
updated: 2026-08-18
---

# RUNLOG — T97 Personal edition build

> **役割**: T97実装の実行記録。仕様の正は[PRODUCT-SPEC P-09](../../../docs/product/PRODUCT-SPEC.md#p-09-edition別ビルド2026-08-18-ユーザー決定)と[SPECS S37](../SPECS.md)。
> **更新条件**: T97の実装・検証結果・未解決判断が変わるとき。

## Scope

- packet: T97だけ。T98/T99の認証・課金・relay実装は行っていない。
- related CORE: **CORE-0**。edition境界をmain/renderer双方のmodule graphに適用した。
- related AP: **AP-17**。配布設定・preflight・成果物を同じ変更で扱った。

## Result

- `npm run build` はPersonal compile build、`npm run build:personal` と`npm run build:commercial`は各editionの未署名`.app`を`dist/personal` / `dist/commercial`へ出す。
- `@edition/main` / `@edition/renderer`はelectron-vite aliasでcompile-time選択する。Personal bundleのCommercial module混入はRollup module graphでbuild失敗にし、`preflight:dist`が成果物manifestと禁止markerを再検査する。
- Commercialの設定入口はT97ではplaceholderのみで、Personal BYOK入力をバンドルしない。T98/T99用コードの場所を`src/main/commercial/`・`src/renderer/src/commercial/`に固定した。

## TDD and verification

| 条件 | コマンド | 出力要約 |
|---|---|---|
| TDD red | `npx vitest run tests/packaging.test.ts` (実装前) | 2 failures: `build:personal`未定義、Personal preflightが商用marker混入を許容 |
| script契約・変異 | `npx vitest run tests/packaging.test.ts` | `9 passed`。Personal markerへのcommercial marker注入はpreflightがfail |
| 影響範囲unit | `npx vitest run tests/packaging.test.ts tests/virtualMic.test.ts --reporter=verbose` | `15 passed`。`config.ts`を読む既存testもPersonal aliasで解決 |
| 型 | `npm run typecheck` | exit 0 |
| Personal build | `npm run build:personal` | exit 0。`dist/personal/mac-arm64/自動通訳くん.app`生成、preflightでPersonal manifestと商用code不在を確認 |
| packaged Personal scan | `strings dist/personal/mac-arm64/自動通訳くん.app/Contents/Resources/app.asar \| rg jido-commercial-edition` | markerなし。`OK: packaged Personal app.asar has no commercial marker` |
| Commercial build | `npm run build:commercial` | exit 0。`dist/commercial/mac-arm64/自動通訳くん.app`生成、preflightでCommercial manifestとPersonal BYOK設定不在を確認 |

## decision-required / skips

- decision-required: なし。
- `npm test`は実行したが、このsandboxが新規のlocalhost listenを`EPERM`にするため、既存`serverPool.test.ts`の固定ポート(18763/18764)が起動待ちで失敗した。直接の`node` listenerでも同じ`EPERM`を再現。T97はソケット処理を変更しておらず、上記の影響範囲unitは緑。通常のローカルmacOS環境で`npm test`の再実行が必要。
- `npm run check:docs`はT97文書単独では緑だった。その後、engine外の`RUNLOG-T91.md`索引漏れをroot checkerが検出したため、最終全体実行はその既存外部状態でfailした（T97は変更していない）。
- skip: 音声経路への変更はないためE2EはT97の検収対象外。アプリをUI起動しての実機会議確認はPM受入時のE2E gateに委ねる。
- packaging: ローカルデモはダブルクリック可能な未署名`.app`を生成する。DMG生成は`hdiutil`のデバイス添付を要するため、T97のローカルbuild要件には含めない。
