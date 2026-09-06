---
id: engine/runlog-s38-held-sen-2026-09-06
type: review
status: active
tags: [billing, ui, relay]
updated: 2026-09-06
---

# RUNLOG — S38-10 保留中(held_sen)の分離表示 / S66-3 degraded / S39-11 stop時drain(2026-09-06)

> **役割**: server main f571549(migration 0093、OpenAPI `Quota.held_sen`、AsyncAPI `degraded`)への
> engine側追従3件の実装証跡。仕様の正は[SPECS](../SPECS.md)の S38-10 / S66-3 / S39-11。
> **限界**: Electron本体・main process・実relayは動かしていない(下記「E2Eの状況」)。

## 何を変えたか(前提つき=CORE-0b)

| 件 | 前提(Y) | 決定(X) |
|---|---|---|
| S38-10 | `remaining_sen`/`balance_jpy`は確定請求を差し引き保留分を除いた額で、`held_sen`は精算時に実利用分だけ確定する上界。`charged_sen_total`はsession事実でQuotaに無い | 「利用できる残高」と「保留中(最大¥N=銭を円へ切り上げ)」を別項目にし、一文で「会議終了時に実際の利用分だけ確定/実際の利用を超えて請求しない」と説明。「使用済み」を金額では出さない(出せる正本が無い) |
| S38-10 | Personal/BYOKと旧serverは`held_sen`を返さない | 欠落=0(表示なし)。present-but-invalidはS38-7と同classでquota全体を拒否 |
| S66-3 | `degraded`はlogical sessionを終わらせず、予約済みrunwayは流れ続け、`recovered`はserverが送る | clientを止めず・再作成timerも起こさず、laneだけ端末内へ倒す(CORE-2で音声は捨てない)。`recovered`は同じclient/attemptで`onCloudAttemptReady`の再検証を通す。`exposure_gate`はplatform側露出上限で顧客から見て`ceiling`と同じ事実なので`cost_ceiling`へ畳む |
| S39-11 | serverはtickの`delivery_challenge`を最終結果の後、非同期billing書込を挟んで送る(`#queueDelivery`) | `stop()`は同期returnのまま、readyなsocketは静穏250ms/上限1.5秒だけ開いて飛行中challengeをackしてから`stop`。stop後に届いた最終結果は受領者不明なのでackの根拠にしない(受け取っていない訳を課金しない) |

## 実画面証跡(`test-results/s38-held-sen/`)

- rendererの`AccountBillingSurface`を本番と同じ`style.css`・`UiLanguageProvider`配下でvite単体起動し
  (`.harness-s38/`、未コミット)、Playwright(Chrome for Testing 1243)で`locale`と`colorScheme`を切り替えて撮影。
  `capture-report.json`に各撮影のbalance sectionの実テキストとconsole errorを残した(ja-lightの1件は
  vite dev serverのfavicon 404のみ)。

| ファイル | theme / 言語 / 幅 | 見えるもの |
|---|---|---|
| `ja-light.png`, `ja-dark.png` | light・dark / ja / 1280px | 残高カードに「利用できる残高 ￥1,234」→点線→「保留中 最大￥13」+一文。他カード(時間の目安・購入前・サポート)は不変 |
| `en-light.png`, `en-dark.png` | light・dark / en / 1280px | 「Available balance ¥1,234」「Pending up to ¥13」+英文一文 |
| `ja-dark-compact.png`, `en-light-compact.png` | dark・light / ja・en / viewport 390px | sheetが`min(92vw, 480px)`に縮んでも項目が縦に並び、文が折り返して隠れない |
| `ja-light-held-zero.png` | light / ja / 1280px | `held_sen=0`では保留中の行も「利用できる残高」ラベルも出ない(従来表示) |

S66-3の理由文はHeaderの既存`role=status`経路(S66-1)をそのまま通るため画面は増えていない。文言・action・
両言語の相異は`boostAvailability.test.ts`で固定した。

## テスト

- `npm test`: 追加分=`billingSurface.test.ts`(S38-10 ×3)、`billingSurface.test.tsx`(S38-10 render)、
  `commercial.test.ts`(S38-10 parser)、`quotaContract.test.ts`(OpenAPI parity ×2)、`relay.test.ts`
  (S66-3 ×6、S39-11 ×5)、`boostAvailability.test.ts`(+2)。
- worktree環境で落ちるのは配布helper/model不在の4 file(`acousticEcho`・`packaging`・`speakerReleaseAssets`)
  で、branch起点(master bb25810)でも同じ3件+`npm run build`後に`packaging`の1件が増える(本treeにしか無い
  `vendor/drivers`等の実在検査)。本変更との関係は無い。
- `npm run typecheck` / `npm run build` PASS。`npm run check:docs` OK。

## E2Eの状況

- `npm run test:e2e`: worktreeでは`data/models`・`vendor/bin/audio-play`・`whisper-server`不在で
  preflight停止 → 本treeへsymlinkして再走したところ `[fatal] Error: debug API is already running at
  http://127.0.0.1:8299`(開発appが保持中。killしない規則)。
- 代替: `npm run test:listen`(symlink経由のwhisper-server)= `done: final observed ✅`。
- 未実施の実機確認手順: Commercial staging(0093以降)で会議中に`GET /api/quota`の`held_sen>0`を確認し
  料金sheetの「保留中」が会議終了後に0へ戻ること/ 天井を低く設定したstagingで`degraded(ceiling)`→Headerの
  「クラウド処理が上限に達したため端末内処理で続けています [端末内処理へ戻す]」→`recovered`で青へ自動復帰/
  会議停止直後のrelay logに`[commercial-relay] stop drain: acked N`が出て、serverの
  `platform_undelivered_usage_facts`のbaseline件数(33件)が減ること。
