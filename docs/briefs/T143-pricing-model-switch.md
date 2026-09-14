# T143 — 料金モデルの切替(`doors` | `tiers`)を価格正本のデータで持ち、分岐を3点に閉じる

> **役割**: DEC-43 の owner 裁定(2026-09-14)を engine の仕様と実装へ落とす Codex(gpt-6-astra)向け指示書。PM=Claude。
> **裁定**: 料金モデルを2通り併存させ、リリース時に正本 JSON の `pricingModel.active` で切り替える。
> (A) `tiers`=フリー(端末内 月4.5時間・おねだり出る)/ ベーシック ¥500/月(端末内無制限+同時通訳お試し=残高300円分/月)/ プロ ¥3,980/月(仮置き。残高4,000円分/月)+ Boostチケット、プロフィールカードに月次メーター2本(端末内/クラウド、毎月1日リセット)。
> (B) `doors`=現行(無料+投げ銭+Boostチケット 1/3/5枚+月額パワーアップ¥500、おねだり)。
> 両モデル共通: 課金単位(円残高×rate card)、Boostシート、投げ銭シート(扉E/扉C)。おねだりは `tiers` ではフリー限定。
> **実装者**: Codex CLI gpt-6-astra。worktree `.worktrees/t143`、branch `codex/t143-pricing-model-switch`。main ツリーは触らない。

## 0. 前提(CORE-0b: 「Yだから、Xにする」)

- 価格の正本は root `docs/business/pricing-policy.json`(PM が owner-13 へ改版中)で、engine の `src/shared/commercial-pricing-preview.json` はその**投影**(root `scripts/pricing-display-contract.mjs` が deep-compare)。だから preview JSON は §2 の形を**そのまま**使う(キーを増減しない)。
- 分岐は**3点だけ**(プランカード=扉B の中身 / プロフィールカードのメーター / フリーの端末内上限)。だから分岐は単一の presentation selector に閉じ、renderer は selector の typed state を投影するだけにする(CORE-7)。`if (model === ...)` を surface ごとに散らさない。
- 端末内利用の月次計測(使用秒の永続化・毎月1日リセット・上限到達の停止導線)は**別タスク(T144)**。だから selector は `localUsedSecondsThisMonth: number | null` を入力に取り、`null` のときメーターは上限だけを言う(進捗バーを出さない。偽の 0.0 を出さない)。
- server 側のプラン商品(月次込み残高・現在の tier)は未定義。だから現在の tier は `facts.tier: 'free' | 'basic' | 'pro'` として入力に取り、既定は `'free'`。プロフィールの `plan` 文字列からの写像は `pricingModel.ts` に1関数で置き、server 契約が決まったら差し替える。
- Personal と Commercial の規則は完全同一・単一データ(CORE-1)。edition 分岐を作らない。「Personal にも適用するか」は聞かない。

## 1. 仕様(実装前に文書を先に直す。SPECS の describe 名にこの ID を書く)

`docs/SPECS.md` に **S71. 料金モデルの切替(DEC-43、2026-09-14 owner裁定)** を新設:

| ID | 原則(1行) | テスト |
|---|---|---|
| S71-1 | **モデルは正本のデータ**。`pricingModel.active ∈ {'doors','tiers'}` を `parsePricingPresentationV2` が読む。欠落=`'doors'`(現行維持。表示事実で fail-closed にしない=CORE-6)。不正値=`null`(価格表なし) | `pricingPresentation.test.ts` |
| S71-2 | **分岐は単一 selector** `pricingModelView(preview, facts)`(`src/shared/billing/pricingModel.ts`、純関数)。出力=`{ model, sidebarFoot, doorB, profileMeters, tipNudgeEligible, localAllowance }`。renderer はこれを投影するだけ。`doors` の出力は現行画面と**同一**(回帰ゼロ) | `pricingModel.test.ts` |
| S71-3 | **扉B(`tiers`)=プランシート**。見出し1つ「プラン」、縦の行(radio)でフリー/ベーシック/プロ、各行=名前+価格+1行(フリー「端末内 月4.5時間まで」/ ベーシック「端末内 無制限・同時通訳 約N分/月」/ プロ「端末内 無制限・同時通訳 約N時間/月」。N は `includedBoostSenPerMonth` × `hourEstimate.typicalHoursPer1000Jpy` から算出、手打ちしない)。主ボタン1つ(launch-gated)。DP-1..8 を満たす。法定文面はカードに書かない。`doors` のときは現行 `PowerUpSheet` | `billingSurface.test.tsx` + `designLint.e2e.ts`(surface `plan-sheet`) |
| S71-4 | **プロフィールカードのメーター2本(`tiers` のみ)**。設定→アカウントの残高の上に「端末内 今月 X / 4.5 時間」(フリー。`localUsedSecondsThisMonth=null` なら「端末内 月4.5時間まで」だけ)/ 「クラウド 残高 ¥X(約N時間)」+「毎月1日に更新」の1行。文字13px以上、数字は大きくしない(DP-3 はシートの規則だがカードでも巨大数字は置かない)。`doors` は現行のまま | `billingSurface.test.tsx` + `designLint.e2e.ts`(surface `profile-meters`) |
| S71-5 | **おねだりの資格**。`tiers` では `facts.tier==='free'` のときだけ `decideTipNudge` を呼ぶ(ベーシック/プロは `quiet`、理由 `paid_tier`)。`doors` は S70-1 のまま。「表示しない」箱の規則は不変 | `tipNudge.test.ts` |
| S71-6 | **フリーの端末内上限(`tiers`)**。`localAllowance` は `tiers` かつ `free` のとき `{kind:'monthly_hours', hours:4.5}`、それ以外は `unlimited`。`parseLocalAllowance` は正の有限小数を許す(4.5)。停止導線は T144 | `flexiblePricing.test.ts` |

あわせて S68-1(端末内上限の文)と S68-5(投影 v2 のキー一覧に `pricingModel` / `doors` / `tiers` を追記、`monthlyPlan` は `doors.monthlyPlan` へ)と S70-1(資格の入口)を同じコミットで直す。`docs/DESIGN-PRINCIPLES.md` §1 の対象 surface に `plan-sheet` / `profile-meters` を足す。例外を足すなら §3 と `DESIGN_LINT_EXCEPTIONS` を同じコミットで。

## 2. 投影 JSON(この形で `src/shared/commercial-pricing-preview.json` を置き換える。root 側と一致させるため字句を変えない)

```json
{
  "schemaVersion": "JidoTsuyakuPricingPresentation/v2",
  "policyVersion": "pricing-2026-09-14-owner-13",
  "liveSaleAllowed": false,
  "local": { "allowance": { "kind": "unlimited" }, "hourCapConfigurable": true },
  "boost": {
    "ticketPriceJpy": 1000, "creditSen": 100000, "validityDays": 180,
    "hourEstimatePhrase": "同時通訳をオンにしている時間で約1時間(目安)",
    "volumeDiscount": true,
    "bundles": [ { "tickets": 1, "priceJpy": 1000 }, { "tickets": 3, "priceJpy": 2850 }, { "tickets": 5, "priceJpy": 4500 } ]
  },
  "support": {
    "kind": "customer_set", "minJpy": 300, "maxJpy": 1000000, "highAmountDoubleConfirmationJpy": 15000,
    "cadences": [ "one_time", "monthly" ], "grantsBoostBalance": false,
    "perks": [ { "featureCode": "owner_direct_contact", "thresholdCumulativePaidJpy": 50000 } ]
  },
  "automaticPurchase": { "defaultEnabled": false, "thresholdSen": 50000, "purchaseTickets": 3, "spendCapDecided": false },
  "promotionalBoost": { "automaticSignupGrant": false, "delivery": "coupon_only" },
  "pricingModel": { "active": "doors", "options": [ "doors", "tiers" ] },
  "doors": { "monthlyPlan": { "priceJpy": 500 } },
  "tiers": {
    "resetDayOfMonth": 1,
    "typicalHoursPer1000Jpy": 1.1,
    "free":  { "priceJpy": 0,    "localMonthlyHours": 4.5,  "includedBoostSenPerMonth": 0 },
    "basic": { "priceJpy": 500,  "localMonthlyHours": null, "includedBoostSenPerMonth": 30000 },
    "pro":   { "priceJpy": 3980, "localMonthlyHours": null, "includedBoostSenPerMonth": 400000, "pricePlaceholder": true }
  }
}
```

- `parsePricingPresentationV2`: `pricingModel`(欠落→`{active:'doors',options:['doors']}`、不正→null)、`doors.monthlyPlan`(旧 top-level `monthlyPlan` は読まない)、`tiers`(3段の価格は非負整数、`localMonthlyHours` は正の有限数か null、`includedBoostSenPerMonth` は非負整数、`typicalHoursPer1000Jpy` は正の有限数。どれか不正→null)。`PricingPresentationV2` の `monthlyPlan` は `doors.monthlyPlan` から埋めて既存の consumer(`SmallSheets.tsx`、`AccountBillingSurface.tsx`、`commercial/billing.ts`、`App.tsx`)を壊さない。
- `pro.pricePlaceholder=true` は「owner 未確定」の印。UI には出さない(DP-5: 予定・準備中を書かない)。価格はそのまま表示する。

## 3. 実装(対象ファイル)

- `src/shared/billing/pricingPresentation.ts`(§2 の読取)/ `src/shared/billing/flexiblePricing.ts`(S71-6)/ **新規** `src/shared/billing/pricingModel.ts`(S71-2 selector。`tierFromProfilePlan(plan: string | null): Tier` もここ)/ `src/shared/tipNudge.ts`(S71-5。`decideTipNudge` 自体は変えず、入口の資格判定を足す)
- `src/renderer/src/components/HistorySidebar.tsx`(`data-sidebar-foot` の文言は selector の `sidebarFoot` から。`tiers` は「フリー」等の現在 tier 名+ボタン「プラン」)/ `src/renderer/src/billing/SmallSheets.tsx`(**新規 `PlanSheet`**。`data-small-sheet="plan"`。`PowerUpSheet` は残す)/ `src/renderer/src/commercial/account.tsx`(S71-4 メーター。`data-profile-meters`)/ `src/renderer/src/App.tsx`(扉B の開閉を `doorB.kind` で分ける。tipNudge の入口に `tipNudgeEligible`)/ `src/renderer/src/style.css`(部品は既存の `small-sheet-*` を再利用。新しい角丸・余白を発明しない=DP 原則6)
- **プレビュー用の上書き**: `JIDO_E2E_PRICING_MODEL=tiers` と `JIDO_E2E_PRICING_TIER=free|basic|pro` を、`JIDO_E2E_COMMERCIAL_UI_PREVIEW=1` のときだけ main→renderer へ渡す(`src/main/runtime/compositionState.ts` 近傍の既存 preview fixture 経路を使う。IPC を足すなら `src/shared/ipc.ts` の定数のみ)。本番経路では無視。
- `tests/e2e/designLint.e2e.ts`: 既存の5 surface のあとに **2回目の起動**(`JIDO_E2E_PRICING_MODEL=tiers`, tier=free)で `plan-sheet`(扉B)と `profile-meters`(設定→アカウント)を撮影+lint。`localUsedSecondsThisMonth` は fixture で `null` と `2.1h` の2枚を撮る(後者は `JIDO_E2E_LOCAL_USED_SECONDS=7560` の上書きを preview 時だけ許す)。
- 文言: 新しい `t()` は10言語カタログ(`src/shared/locales/*.json`)へ。provider 名・「寄付/景品/プレゼント/贈与」・「近日/予定/準備中/〜から開く」を書かない(DP-5/7/8)。
- 関連 CORE: **CORE-7**(typed state+単一 selector。全 edition・幅 1280/320・zoom 200%・theme・keyboard・言語 12 を実画面で)、**CORE-0**(直したら同じ性質の他箇所を列挙)、**CORE-0b**(前提を書く)、**CORE-6**(表示事実は fail-open、購入は launch-gated のまま)、**CORE-1**(edition 差なし)
- 関連 AP: **AP-78**(契約・投影の手写し。§2 を写して勝手に整形しない)、**AP-79**(preview fixture のガード。本番経路で env を読まない)。着手前に `docs/ANTIPATTERNS.md` の症状インデックスを読み、該当を最終報告に書く。

## 4. 受け入れ条件

1. TDD: §1 の各テストを先に赤→緑。`npm test` / `npm run typecheck` 全通過(worktree で vendor 不在のため落ちるテストがあれば、その一覧を報告に書き、master で PM が再走する)。
2. `npm run lint:design` が doors(現行5 surface)+ tiers(`plan-sheet`、`profile-meters`×2)で違反 0。captures は `test-results/design-lint/` に残す(PM が `review:design` に回す)。
3. `doors` のときの実画面は変更前と**同一**(`billingSurface.test.tsx` の既存テストを1件も緩めない。`commercialHeaderUx.e2e.ts` 緑)。
4. `docs/SPECS.md`(S71 新設+S68-1/S68-5/S70-1 修正)、`docs/DESIGN-PRINCIPLES.md` §1 の surface 一覧、`npm run check:docs`(既知の server 側違反5件は無視してよい)。
5. git: 自分の変更ファイルだけ `git add`(`git add -A` 禁止)。commit する。push しない。
6. 最終メッセージ(30行以内): 変えたファイル / S71 各行のテスト名 / lint:design の結果と captures のパス / 落ちたテストとその理由 / CORE-0 の「同じ性質の他箇所」一覧 / 文言の提案(あれば)。
