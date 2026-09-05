---
id: engine/runlog-minutes-quality-2026-09-03
type: review
status: active
tags: [minutes, billing, ui]
updated: 2026-09-03
---

# RUNLOG — 長時間議事録の根拠性・完全性・計量接続

> **統合注記(2026-09-05)**: 本runlogは`codex/personal-polish-integration`のWIP時点(baseline `ec8d133`)の証跡である。
> 記載の`MinutesFactExtractor`/`MinutesFactLedger`/`LiveMinutesGenerator`/`MinutesGenerator`/`listen.ts`、
> Commercial計量relay(`llmRelay`)、議事録のlocal/cloud独立設定は、その後masterが別経路
> (S49(v3)台帳・`DetailedMinutesGenerator`・`commercial/managedLlm`・S61処理モード)で解決したため本PRでは採らない。
> masterへ載せたのは`minutesModelPolicy` / `minutesQualityGate` / `npm run eval:minutes-models`(SPECS S49-4)と本runlogだけ。
> 「SPECS S60」への参照は当時の番号で、現行のS60(session非依存surface)ではなくS49-4を指す。

> **役割**: engine S49/S60とCommercial LLM attachの実装・検証証跡。
> 製品横断の原因・研究・裁定はrootの
> [詳細議事録品質監査](../../../docs/audits/MINUTES-GENERATION-QUALITY-AUDIT-2026-09-03.md)、
> 現行仕様は[SPECS S60](../SPECS.md)を正とする。

## AuditPlan / K0

- **baseline**: engine `ec8d13374479984eed88dcbdef00c222099c2bcc`、worktree
  `.worktrees/personal-polish-integration`、macOS arm64、2026-09-03 JST。
- **loss / gate**: 全確定segmentの欠落、原文にないdecision/action/question、詳細の固定12件制限、
  粒度変更・同一書き出しの再推論、Commercialの非計量provider利用を0にする。
- **authority**: engine source/test/docsとcompileまで。会議中PID 8572の停止、Personal dist上書き、
  本番server deployは行わない。

## K2 — truth lineage

```text
ContextStore.finalSegments()
  → chronological chunking (each segment exactly once)
  → structured fact extraction
  → ID / exact quote / speaker validation
  → unbounded MinutesFactLedger + active register
  ├─ bounded LiveMinutes projection
  └─ detail-aware final Markdown → session cache → export
```

cloud時だけprovider callは`metered-relay`へ流れる。Commercial editionはnative JWTをAuthorizationに使い、
serverが内部の短命machine credentialへ交換する。renderer/preloadへprovider keyや内部credentialを渡さない。

## 実装

- `MinutesFactExtractor`: token/character能力に合わせた線形chunk、strict JSON Schema、coverage再試行1回。
- `MinutesFactLedger`: evidence検証、決定的dedupe、根拠付きclosure、live/finalの別投影。
- `LiveMinutesGenerator`: 未処理suffixだけを抽出。既処理prefix変化時だけ再構築。
- `MinutesGenerator`: live stateを流用せず、確定原文から保存用Markdownを生成。
- `listen.ts`: 粒度変更は再投影、明示更新だけ再構築。生成identity cacheで同一provider callを再利用。
- `minutesModelPolicy` / `minutesQualityGate`: Luna→Terra、Terra暫定baseline、Sol通常禁止、
  coverage/中央/critical/evidence/latency/盲検人手rubricのrelease gate。
- `commercial/llmRelay`: native JWT、固定HTTPS endpoint、401時1回だけtoken refresh。
- 設定: 議事録処理をlocal/cloudで独立選択。local既定を維持。

## K5 — oracle

重点testは、正常出力だけでなく次をREDにする。

- chunkのsegment ID欠落・順序変更。
- 実在しないsegment、原文に含まれないquote、架空speaker。
- 一般論から作った根拠なしdecision/action。
- active registerにないfactのclosure、根拠のないclosure。
- 異なる20事実を12件へ切り詰める実装。
- transcript/model/schema/detailのどれかが変わっても同じcache keyになる実装。
- Solを通常候補へ戻す、または不合格Lunaを価格だけで採る実装。
- model名/価格を見せた人手評価、1名評価、4軸のいずれか4/5未満。

## 検証結果

| command / scope | result |
|---|---|
| 議事録・設定・relay重点17 files | 80/80 PASS |
| `tsc --noEmit` | PASS |
| Personal `electron-vite build` | PASS（172 main modules、renderer 72 modules） |
| Commercial `electron-vite build` | PASS（185 main modules、renderer 75 modules） |
| root `scripts/check-docs.mjs` | PASS（既存reachability warning 24件） |
| `git diff --check` | PASS |

full engine testは1,822/1,835 PASS、13 FAIL。socket/port制約の7件はsandbox外の再実行で27/27 PASS、
同時実行時だけ落ちたnative lineage 1件も単独再実行でPASSした。残る5件は、worktreeから兄弟
server/driversを`engine/.worktrees/*`として探す既存fixture 4件と、system Node 18を起動する既存
packaging fixture 1件である。議事録重点test、型検査、両edition compileは復旧後もGREENであり、
本変更との共通entrypointはない。

engine worktree合成文書checkerは本変更由来の違反0だが、同時進行中のroot料金監査が参照する未配置の
provider-cost artifact 4件と、root PRODUCT-SPECが別engine差分のS61 anchorを先行参照する1件でFAILする。
root実体側のcheckerはPASSしており、この5件は本変更では編集しない。

## Bounded verdict

**focused PASS**。長時間議事録の欠落・反復・架空actionを生む旧機構は到達経路から除去した。
ただし起動中Personal Previewは旧bundleを読み込んだままであり、会議停止後のpackage再生成と再起動までは
現在のprocessに反映されない。Commercial cloudのlive使用は、server migration、rate card、代表会議の
モデル評価artifactが揃うまでfail closedとする。
