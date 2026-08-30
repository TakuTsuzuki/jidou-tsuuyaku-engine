# T136 — 課金クライアント監査修正(B2: Personal時限起動不能 / M-3: account設定ループ)

> **役割**: root `docs/audits/BLIND-PLATFORM-AUDIT-2026-08-30.md` のengine側 blocker B2 と
> major M-3 を構造レベルで閉塞する実装指示書。実装者=Codex CLI(gpt-5.6-sol)、PM=Claude。
> **基底**: engine master `7c808f9`。packet 1/2 は独立(並列可)。

## 共通規律

- TDD: 受け入れテストを先に赤で書く(赤の証拠をログへ)。`npm test` と `npm run typecheck` を通す
- 対象ファイル外の変更禁止 / docs変更禁止 / push禁止 / 明示的 `git add`(`-A`禁止)
- IPCチャンネルは `src/shared/ipc.ts` の定数のみ。renderer から金銭状態を書ける形にしない

## Packet 1 — B2: Personal法定表示fixtureの期限切れを非致命化

- 対象: `src/main/personal/billingAuthority.ts` / `src/main/personal/edition.ts` /
  `src/renderer/src/personal/billing.ts` / `src/shared/billing/`(型のみ) / 関連テスト
- 仕様ID: SPECS §課金表示(Personal)。関連CORE: **CORE-6**(有界な損失に全損防御をしない)。
  関連AP: 起動経路のfail-closed過剰クラス(AP追記は完了時にPMが行う)
- 事実: `personal-billing-presentation.json` の `expires_at`(生成+90日、現値2026-11-18)を
  `validatePersonalBillingAuthority` が検証し `now > expires_at` でthrow。コンストラクタ
  (`billingAuthority.ts:113`)が無条件に呼び、`index.ts:517`(createCockpit前・catchなし)で
  実行されるため、**期限日以降Personal版は起動時に必ずクラッシュする**。参考表示にすぎない
  法定文書fixtureの鮮度が製品全体をfail-closedにしている。
- 修正設計(クラス適用):
  1. 期限切れ・ハッシュ不一致等の検証失敗を「throw」から「degraded snapshot」へ変える:
     価格等の参考表示を非表示にし、`stale` フラグと理由を持つ表示専用状態を返す。
     アプリ本体・通訳機能は通常起動する
  2. `openLegalDocument` は検証失敗時にユーザー向けの明示エラー(更新案内)を返す。
     法的文書の**閲覧自体**は、fixtureの成立性が確認できる範囲で維持する
  3. renderer(`personal/billing.ts` の同型検証)は既に `SNAPSHOT_INVALID` へ縮退する正しい形。
     main側をこの形へ揃える
  4. **クラス列挙**: main起動経路(`app.whenReady` から `createCockpit` まで)で「参考データの
     検証失敗が起動を止める」同型箇所をgrepで列挙し、修正するか非該当理由をこのbrief末尾へ
     追記する
- 受け入れ条件:
  (a) `now` を2026-11-19に固定したunitで、PersonalBillingAuthorityが**throwせず**
      stale snapshotを返す(先に赤)
  (b) 同条件でエディション初期化(`createCommercialEdition`のpersonal実装)が完了する
  (c) 期限内fixtureでは従来どおりの表示スナップショット(回帰なし)
  (d) `npm test` / `npm run typecheck` green

## Packet 2 — M-3: Commercialアカウント設定画面の自己増殖リクエストループ

- 対象: `src/main/commercial/edition.ts` / `src/main/commercial/billing/creditRelayBridge.ts` /
  `src/renderer/src/commercial/account.tsx` / `tests/commercialAdmission.test.tsx` ほか関連テスト
- 仕様ID: SPECS §Commercial課金表示。関連CORE: CORE-0 / CORE-6。関連audit: M-3
- 事実: `account.tsx:100-103` が `COMMERCIAL_RELAY_EVENT` 受信で `load()` → mainの
  `commercialRefreshAccount` ハンドラ(`edition.ts:156-164`)が成功時に無条件で
  `refreshAndPublishQuota()` を実行し `money_snapshot` イベントを発行 → rendererが再び
  `load()` → 無限ループ。purchase並存時は `purchase_status` イベントで増幅。429で一時停止→
  再点火し、課金サーバへ自己DoSになる。既存テストは `on: vi.fn()`(no-op)のため不可視。
- 修正設計(クラス適用):
  1. **発行側で変化デデュープ**: `refreshAndPublishQuota` 系のイベント発行を「スナップショットが
     前回発行値から変化した場合のみ」にする(deep equal)。これでイベント→load→イベントの
     サイクルは1周で不動点に達する
  2. purchase `resume()` 由来の `purchase_status` 発行も同じ変化デデュープに揃える(同クラス)
  3. `CommercialHeaderStatus` の全relayイベント便乗refreshも、`money_snapshot` 以外での
     サーバGET発火を止める(表示はイベントpayloadで足りる形へ)
  4. テストの `on` を実イベント再配送モックへ差し替え、ループ検出を可能にする
- 受け入れ条件:
  (a) 実イベント再配送モックで account設定画面を描画し、安定状態で `commercialRefreshAccount`
      呼出回数が有界(≤2)であることを断言するテスト(先に赤=現行は発散)
  (b) quota変化時(例: 残高減)には1回だけイベントが届き表示が更新される
  (c) 既存commercial系テスト全green / `npm test` / `npm run typecheck` green

## Packet 1 — 同型箇所列挙(2026-08-30)

`app.whenReady()`から`createCockpit()`までを、同期構築・JSON読込・fixture/reference・
validate/parse/resolve/throwで走査した。一般化した原因は「表示専用の参考データの鮮度・整合性を
起動可否のauthorityとして扱うこと」。結果は次のとおり。

| 箇所 | 判定 | 理由・処置 |
|---|---|---|
| `src/main/personal/billingAuthority.ts` | 該当・修正 | Personalの価格等は参考表示なので、全検証失敗を`stale + reason`へ縮退した。法定文書はkind/version/body hashを個別に再検証できたものだけ閲覧を維持し、更新案内を出す |
| `src/main/settings.ts#loadSettings` | 非該当・修正不要 | ユーザー設定であり参考データではない。読込/parse失敗は既に退避+既定値で起動継続する |
| `src/main/language/runtimeCatalog.ts#resolveLanguageCatalogForRuntime` | 非該当・修正不要 | 本番は静的catalogを使う。throw経路は`JIDO_LANGUAGE_FIXTURE`というE2E専用runtime authorityの不正注入を拒む境界で、参考表示の期限ではない |
| `src/main/billing/notificationStore.ts`の起動時constructor | 非該当・修正不要 | constructorはpath保持だけで検証しない。後続read失敗も通知を抑止するだけで起動を止めない |
| Commercialの`resolveCommercialRuntimeConfig` | 非該当・修正不要 | compile-time別editionの接続・credential authority。欠落/不整合は`null`となり、既存の明示警告+ローカル起動へ縮退する |

したがって、同じ原因クラスで残る起動停止箇所はない。
