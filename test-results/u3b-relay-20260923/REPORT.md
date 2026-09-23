---
id: engine/report-u3b-relay-20260923
type: handover
status: active
updated: 2026-09-23
---

# U3b — Electron専用relay接続

専用relayのengine consumerを実装し、ローカルの実relayとのHTTP/WS結合まで確認した。
実アプリ・staging・実provider・実課金・発売可否は未確認。
基点は `efc045952a3a90d1f8a885b95fb984c269f19841` と既存の未コミット差分。Node `20.19.3`。

## 変更ファイルと理由

開始時のファイルhashと照合した今回の変更はengine 23ファイル。完全な一覧は[changed-files.txt](changed-files.txt)、検証対象と読み取り専用producerのhashは[source-sha256.json](source-sha256.json)。

| ファイル | 変更理由 |
|---|---|
| `src/main/commercial/config.ts` | 専用relay originのenv/同梱JSON/override。既存byte-fixed authorityのAPI originまたはrelayOriginsへ完全一致するHTTPSだけを許可 |
| `src/main/commercial/relay/protocol.ts` | monthly既定のbilling_source、厳格な専用profile decoder、専用runway、quota reasonの型検査 |
| `src/main/commercial/relay/http.ts` | 応答喪失・本文喪失・期限切れは同一body/keyで最大2試行。明示abortは再送しない。redirect拒否、原資応答照合、専用DELETEの404 session_not_foundを停止済みとして扱う |
| `src/main/commercial/relay/coordinator.ts` | 専用URL/専用decoder指定をHTTPへ、API originをWS clientへ渡す。operationFundingをserialize。専用quota/終了の自動再作成を止め、既存終了処理へ渡す。WS一時切断だけ再接続可能にする |
| `src/shared/commercialLaunchProfile.ts` | legacy/native runwayの共用体。旧hold/固定警告と専用input-audio条件を混ぜない |
| `src/shared/billing/tokenBilling.ts` | 専用runway、allowlistされた停止理由と文言、renderer-safe snapshot。billing coreの外部依存は追加しない |
| `src/main/editionBridge.ts` | 停止理由/sourceのtyped UI event、Commercialのbillingへの受け口 |
| `src/main/commercial/billing/tokenBilling.ts` | 停止理由をmainで保持し、後から画面を開いても取得可能にする。残量更新で消さず、新操作開始/ログアウトで失効 |
| `src/main/commercial/edition.ts` | relay UI事実をTokenBillingへ接続 |
| `src/main/runtime/BillingRuntime.ts` | quota理由をbilling snapshotとOS通知へ渡す。既存の同時通訳停止・ローカル復帰hookを使用 |
| `src/renderer/src/billing/TokenBillingSurface.tsx` | 古いbalanceがactiveでもrelayの月額停止を表示。正のprepaid残量だけ明示選択ボタンを表示し、追加購入を案内。日次/サービス停止を購入で解決できるように表示しない。runwayは残り利用時間と区別 |
| `src/renderer/src/billing/AccountBillingSurface.tsx` | 共用体を型で分岐。legacy/Personalの表示は維持 |
| `tests/relayDedicated.test.ts`（新規） | serialize、専用decoder、応答喪失/timeout/abort、HTTP停止理由、原資不一致、終了と再接続の違い |
| `tests/relayDedicatedIntegration.test.ts`（新規） | 実engine HTTP/WS clientと実専用relayの子プロセス結合 |
| `tests/helpers/relayDedicatedFixture.ts`、`tests/helpers/relayDedicatedHarness.mjs`（新規） | 非既定言語pairのfixtureと、loopback限定Auth/billing/provider |
| `tests/relay.test.ts` | 新source項目と同一key再送へ期待値を更新。legacy復帰・WS世代の既存検証を維持 |
| `tests/commercialRuntimeConfig.test.ts` | env/resource/override、http・別host・ポート・path・userinfo拒否 |
| `tests/tokenBilling.test.ts`、`tests/tokenBillingSurface.test.tsx` | main保持、明示source、古いbalanceでの月額停止、prepaid 0/正の端数、日次上限、native runway |
| `tests/billingSecurity.test.ts` | reason付き通知とmain snapshotへの配線を検査 |
| `docs/SPECS.md`、`docs/ANTIPATTERNS.md` | S39-U3bとAP-108。旧再作成方針の適用範囲と専用relayでの回数保護を記録 |

製品rootの `docs/contracts/COMPATIBILITY.md` と `docs/testing/TRACEABILITY.md` も、AGENTS.mdの境界変更規則に従い更新した。
対象2ファイルの変更前hashを確認してから適用した差分は[root-docs.patch](root-docs.patch)。製品E2Eはblockedのまま。
`billing/`は読み取りのみ。既存のHeaderBar/style/locales/simultaneous-guard等は変更していない。
git add/commit/reset/stash/checkout、外部サービスへの通信、配備、署名作業は実行していない。

## 状態と所有

```mermaid
sequenceDiagram
  participant UI as 利用者/Renderer
  participant Main as Main/Coordinator
  participant Relay as 専用Relay
  participant Billing as 課金Backend
  UI->>Main: 原資を明示選択（既定monthly）
  UI->>Main: クラウド操作開始
  Main->>Main: 原資snapshot・新Idempotency-Key
  Main->>Relay: POST sessions + JWT + source
  Relay->>Billing: 同一operationで予約
  alt POST応答を喪失
    Main->>Relay: 同じkey/bodyで再送（最大1回）
  end
  Relay-->>Main: session + 専用profile/runway
  Main->>Relay: WS（検査済み応答URL・JWT header）
  alt WS一時切断
    Main->>Relay: 同じsession・seqで再接続
  else quota/論理session終了
    Relay-->>Main: quota理由 / session_ended
    Main->>Main: 送出権限失効・既存exitでローカル復帰
    Main-->>UI: 理由と購入/明示原資選択
    UI->>Main: 明示再開
    Main->>Relay: 新session（新しい回）
  end
```

- 課金許可・利用回数・計量のwriterはserver。engineは金額・user_id・消費量を送らない。音声payloadと既存ACKは維持。
- WS再接続は既存 `client.ts` のsession/seq保持を利用した。同ファイルの再実装は不要で、coordinatorから専用originを渡すことで既存検査を働かせる。JWTはHTTP/Upgrade headerだけ、URLとJWTをrendererへ渡さない。
- 専用relay設定時は専用開始応答だけを受理する。native runwayは入力予約窓・残り入力秒での補充・転送倍率を保持し、旧response_holdsや90/20/10/5分の警告は作らない。専用profileで旧quota_warning/purchase_promptを表示しない。
- quota停止は言語runtimeへterminalとして渡し、旧attemptを終了する。WS一時切断はretryableで同じattemptを保持する。停止後の購入・balance更新・credited wake・timerだけでは新sessionを作らない。
- 言語/modeの変更で既存coordinatorがsessionを交換する場合は別session=新しい回。この操作境界を会議全体1回へ変更していない。
- 「追加トークンで続ける」は次のクラウド操作の原資を選ぶ。選択だけで音声を再開せず、再開操作を案内する。進行中の原資は変わらない。
- HTTPの同一key回復は有限である。2試行とも結果不明なら停止・active照合による既存cleanupへ進む。新keyでの自動再作成、再起動を跨ぐ開始keyの永続化は行わない。

## テスト結果

全コマンドで `export PATH=/Users/taku/.nvm/versions/node/v20.19.3/bin:$PATH`。

| 検査 | 結果 | 全文 |
|---|---|---|
| `npm run typecheck` | PASS | [typecheck.log](typecheck.log) |
| 下記Commercial＋言語runtime関連 | 26 files / 354 tests PASS | [commercial-tests.log](commercial-tests.log) |
| `npm run test:edition-parity` | 14 files / 234 tests PASS | [edition-parity.log](edition-parity.log) |
| `npm test` | 343 files PASS / 3 FAIL / 1 skipped、3350 tests PASS / 6 FAIL / 11 skipped | [npm-test-full.log](npm-test-full.log) |
| WS origin検査を一時的に無効化 | 負例が期待どおりFAIL、byte単位で復元後19 tests PASS | [origin-guard-mutation.log](origin-guard-mutation.log)、[mutation-restored.log](mutation-restored.log) |
| `git diff --check` | PASS | 実行時確認 |
| `npm run check:docs` | 文書検査PASS（509 Markdown / 250 ID / 2 manifest、2ホップ警告203）、既存pricing checker 19件FAIL | [check-docs.log](check-docs.log) |

```sh
JIDO_EDITION=commercial node node_modules/vitest/vitest.mjs run \
  tests/relay*.test.ts tests/tokenBilling*.test.ts tests/tokenBillingSurface.test.tsx \
  tests/commercial*.test.ts tests/commercial*.test.tsx tests/billing*.test.ts \
  tests/quotaContract.test.ts tests/serverContractParity.test.ts tests/uiIpcRegistry.test.ts \
  tests/electronTrustBoundary.test.ts tests/languageRuntime*.test.ts \
  --exclude tests/billingSurface.test.tsx
```

`billingSurface.test.tsx`はPersonal用Appの期待を含むためCommercialから除外し、edition parityで検証した。
全体6失敗はU2の記録と同じ箇所・原因で、今回の変更で修復する範囲ではない。失敗全文は上表のログに保存した。

1. `hotkeyClaim.test.ts` 1件: sandbox内のテスト用 `defaults write` が失敗。
2. `nativeShortcutService.test.ts` 2件: OSのshortcut登録が `registration-failed / -9868`。
3. `packaging.test.ts` 3件: native build-lib SHA不一致、calendar-appleとmanifest欠落、NinjaMic pkg署名検査の期待不一致。

修正前の赤と途中の失敗も保存した。
[red.log](red.log)は実装前、[cleanup-red.log](cleanup-red.log)は専用DELETE、[terminal-red.log](terminal-red.log)は停止時の旧attempt失効の回帰。
[related-initial.log](related-initial.log)、[commercial-initial.log](commercial-initial.log)、[npm-test-initial.log](npm-test-initial.log)には途中の失敗全文がある。
途中で検出したbilling coreの外部型依存は型の所有場所を直して解消し、隔離テストを弱めていない。

### 結合検証の範囲

`tests/helpers/relayDedicatedHarness.mjs`が兄弟repoの実 `billing/relay/src/relay.js` を子プロセス内で起動する。
Auth/billing HTTPとprovider WSは127.0.0.1だけを使い、テスト用の値を渡す。実環境の鍵や設定は読まない。
engineのHTTPS/WSS検査は有効のまま、テスト用fetch/socketFactoryで検査済みoriginの転送先だけをloopback HTTP/WSへ写す。
TLS/Fly/実JWT/実課金の証拠ではない。

確認した事実:

- serverがPOSTを処理した後に応答を捨てても、2つのPOSTは同じkey/bodyで、初期予約は1回。
- WS再接続で同じsessionのgenerationが進み、provider接続は2lane分のまま。POST・開始予約は増えない。
- 入力音声を100msずつ2回送り、provider受信量と200ms精算を照合。
- 停止・明示prepaid再開でsession/key/operationが変わり、sourceがprepaidになる。
- 新laneの予約を402で拒否すると、実relayから `quota_exhausted.reason` と `session_ended` が実clientへ届く。

## 設定名と実アプリ確認手順

設定値は本書へ記載しない。必要な**名前**は次のとおり。

- 追加: `JIDO_COMMERCIAL_RELAY_URL`、同梱JSON `relayUrl`。
- 既存: `JIDO_COMMERCIAL_BILLING_APP_TOKEN`、同梱JSON `billingAppToken`。
- 既存authority: `JIDO_COMMERCIAL_ROOT_AUTHORITY_PATH`、`JIDO_COMMERCIAL_ROOT_AUTHORITY_SHA256`、`JIDO_COMMERCIAL_SERVER_AUTHORITY_PATH`、`JIDO_COMMERCIAL_SERVER_AUTHORITY_SHA256`、`JIDO_COMMERCIAL_SUPABASE_ANON_KEY`。
- 同梱resource名: `commercial-runtime-config.v1.json`。server authorityの許可origin一覧は `relayOrigins`。
- 起動edition: `JIDO_EDITION`。

PMが正規authorityの `relayOrigins` に専用relay originを含め、同じAuth projectに束縛した設定を用意する。
relay URLのenvだけでは許可originを追加できない。不正overrideは設定全体を拒否し、旧接続へ黙ってfallbackしない。

実アプリ手順（未実行）:

1. 上記設定をmainへ渡してCommercialを開発起動し、既存ログインを完了する。
2. 月額で音声操作を開始し、serverにmonthlyの1operationが作られること、両laneの字幕/通訳を確認する。
3. WSを一時切断し、同じsessionへ戻って開始回数が増えないこと、字幕/音声の欠落表示を確認する。
4. 月額トークン上限・回数上限をそれぞれ発生させ、停止理由・OS通知・後から開いた課金画面を確認する。通訳送出停止と実マイク復元、利用可能な端末内処理の継続を確認する。
5. 正のprepaid残量がある場合だけ「追加トークンで続ける」を選び、別途明示再開する。新session/source/new operationを照合する。購入や残量更新だけでは再開しないことも確認する。
6. prepaid不足、契約なし、支払い問題、日次上限を確認する。日次上限で購入を解決策として促さないことを確認する。
7. 明示停止・再開で回数が1つ増え、logoutで停止理由/原資選択/表示が消えることを確認する。

## 残る問題とPMへの引き渡し

- `npm run test:e2e`は未実行。通常profileは外部providerを使い、今回の外部ネットワーク禁止に合わない。上のloopback結合は合成PCMによるwire/課金境界の証拠であり、Electronの実音声・仮想マイク復元・stagingの代わりではない。実機は上記手順で確認する。
- 実アプリの開始には既存authority/Auth/同意と、別途managed LLMの入場条件も必要。専用relayを追加しただけで旧platformへの全依存が消えたわけではない。
- 本物のbackendによる回数・保存則・単価・期限、実providerの請求、TLS、Fly再起動時の挙動は今回未検証。relay側の既知の再起動/未精算復旧条件はproducer READMEが所有する。
- 同一operationのWS再接続とPOST応答喪失は検証した。言語/mode切替を会議全体1回にまとめる変更は含めない。
- 金銭/権限変更の独立レビューはPMへ引き渡す。この報告を独立レビューや販売解禁の証拠にしない。
- rootのpricing checkerはU2で廃止された旧`purchase.resume`/`saleAllowed`構文を期待し、19件失敗する。U2報告と同じ既存差異で、専用test購入の認可条件へcheckerを更新する作業はPMへ残す。文書リンク自体は合格。
- 全体テストの6失敗は上記環境/native成果物の対応が別途必要。今回、native再build・署名・OS権限変更は行っていない。
