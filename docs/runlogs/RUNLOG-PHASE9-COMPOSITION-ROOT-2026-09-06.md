---
id: engine/runlog-phase9-composition-root-2026-09-06
type: runlog
status: active
tags: [main, ipc, billing, audio, refactor, e2e]
updated: 2026-09-06
---

# RUNLOG — Phase 9 composition root分割(S65)+ S17-1 resampler検証

> **役割**: [plan.md Phase 9](../../plan.md)の実行記録。仕様の正は[SPECS S65](../SPECS.md#s65-composition-root分割phase-92026-09-06move-only)、
> 現在地は[HANDOVER §1](../HANDOVER.md)。branch `feat/phase9-composition-root`(master 815c8b6起点)。

## 1. 結果

| 項目 | 前 | 後 |
|---|---|---|
| `src/main/index.ts` | 2,599行 | **200行**(`ipcMain` 0件、audio/billing/UI関数 0件) |
| 新規module | — | `runtime/compositionState.ts` 136行 / `runtime/UiIpcRegistry.ts` 779行 / `runtime/BillingRuntime.ts` 1,061行 / `runtime/AudioRuntime.ts` 941行 |
| commit | — | `1aee610`(1/3 UiIpcRegistry)→`be7daed`(2/3 BillingRuntime)→`944ed10`(3/3 AudioRuntime)。各commitでtypecheck・unit green |

## 2. move-onlyの根拠

- 関数本体は`--color-moved=dimmed-zebra`で純移動。各commit messageに「純移動でない行」を全列挙した
  (import・共有state宣言/setter・`edition`ローカル別名・`bumpMeetingModeIntentGeneration()`・
  `createCockpit`内の`cockpit.`→`window.` 5行・`relay`のsetter/`relayNow()`・namespace経由の3参照)。
- 副作用の順序: `whenReady`内のboot関数呼び出し順は旧inlineブロックの順序そのもの。IPC登録だけは
  1箇所(`registerIpcHandlers`)へ集約したが、登録はwindow生成前に完了するため観測不能。
- IPC oracle: 分割前の`index.ts`が登録していたR2M 36ch(+language registrar 4ch)を`tests/uiIpcRegistry.test.ts`
  に固定し、registryだけが同じ集合を登録することを機械検査。

## 3. 検証

| 検査 | 結果 |
|---|---|
| `npm run typecheck` | green(各commit) |
| `npm test` | 2101 pass / 4 fail(各commit同一)。4件は`acousticEcho`(packaged audio-aec binary)・`packaging` P23+build assets・`speakerReleaseAssets`(model file)で、**分割前のbase treeでも同一に失敗**(worktreeに未追跡artifactが無いため)。分割由来の失敗0 |
| `npm run build`(electron-vite) | green(`out/main/index-*.js` 1.34MB) |
| `npm run test:listen` | PASS(whisper-server ready 623ms、FINAL観測) |
| `npm run test:e2e` | **未実走**: preflightで`debug API is already running at http://127.0.0.1:8299`(ユーザーのdev app PID 64079が保持。停止禁止)。dev appを止めた端末でV1/V2/V5/V8/V11を1回流すこと |

## 4. S17-1 StreamingResampler carry検証

`tests/streamingResampler.test.ts`: `audio-feed.swift`の本番クラスを抽出し`xcrun swiftc -O`で組んだharnessで、
440Hz純音2秒を不規則チャンク`[480,333,1024,7,2000]`/`[1,2,3,5,480]`とsingle-shotで比較。

| レート | 長さ(chunked/single/期待) | maxAbsDiff | 境界step(chunked=single=bound) |
|---|---|---|---|
| 48k→24k | 48000/48000/48000 | 0 | 0.09210 |
| 44.1k→24k | 48000/48000/48000 | 5.96e-8(1ulp) | 0.09209 ≤ 0.09210 |
| 96k→24k | 48000/48000/48000 | 0 | 0.09210 |
| 44.1k→48k | 95999/95999/96000 | 5.96e-8 | 0.04607 |

判定: **欠陥なし**(ANTIPATTERNS追加なし)。変異注入=carry破棄→8/8失敗、`sourcePosition`リセット→長さ24〜321サンプルずれで失敗。

## 5. 移動中に気づいたが直していないもの(move-only規律)

- `AudioRuntime.languageRuntimeTransitionDepth`は`prepareFeatureStart.authorize`で増減されるだけで誰も読まない(死んだ計数)。
- `AudioRuntime.hasMicAccess`(`CaptureTapLifecycle.ensurePermission`)と`ensureMicAccess`の分岐は同じTCC判定を2経路で持つ。
- 4つのsource guard testがEOFまでのsliceで通っていた(marker文字列が既に消えていた)。Phase 9でmarkerを実在の宣言へ付け直した。
