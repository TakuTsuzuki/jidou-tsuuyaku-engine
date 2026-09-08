---
id: engine/archive/business-numbers-2026-08-18
type: business
status: superseded
tags: [business, billing]
updated: 2026-08-18
superseded_by: ../../../../docs/business/BUSINESS-NUMBERS.md
---

# BUSINESS-NUMBERS.md — 事業数字台帳

> **2026-09-06 注記**: 本書が参照していたserver側の調査(R*)・レビュー・実装計画02・引き継ぎ文書は
> server `docs/` から除去された。本文中の `docs/…` 平文pathは [server HISTORY](../../../../server/docs/HISTORY.md) の
> `git show 869d10a856:<path>` で取り出す。

> **役割**: 事業運営の主要数字(原価・売価・手数料・固定費・損益分岐・法務閾値)を**1枚で見る台帳**。
> 値の正本は各設計書・調査文書(リンク先)。ここは「現在値+状態+出典」だけを持つ。
> **更新条件**: P0実測完了時 / 価格決定(P-1〜P-3)時 / レート表改定時 / 各出典の数値変更時。
> **読み方**: 状態列 — ✅確定 / 📐既定案(P1で確定) / ⏳P0実測待ち / 👤ユーザー判断待ち / ❌未作成。

---

## 0. 現在地サマリー(2026-08-18)

- **売価・原価の中核数値はほぼすべて⏳P0実測待ち**。P0シャドーメータリング
  (02 T-01(`docs/billing/02-IMPLEMENTATION-PLAN.md`)、実会議3本以上・zh含む)が
  価格決定(P-1〜P-3)の唯一の入力。
- 確定済みの骨格: **1チャージ¥1,000/180日有効ロット**、単一プラン・単一SKU・繰越なし・後払い従量なし。
- 固定費は「月額見積」ではなく**上界方式**で管理([04 SEC-50](../../../../server/docs/v1/billing/04-SECURITY-OPS.md)):
  OpenAI前払い+auto-recharge無効 / Supabase spend cap / Fly machines固定。
- 粗利率・損益分岐・breakage率・MAU/ARPU/LTVの想定値は**❌未作成**(§5・§9)。
- **課金単位は円建てクレジットに転換済み**(2026-08-17 v4.0便=D73): チャージから**180日失効ロット**・
  FIFO消費・**使用時換算=セッション開始時レート固定**(最小単位=銭)。これにより原価上昇が新規
  セッションから自動転嫁され、**D54(180日中の値上げリスク)は論点ごと消滅**。残高ゼロ後も
  **grace = min(ゼロから10分, セッション開始から90分)** は継続し、消費分は**売掛債権**(D72
  usage_arrears)として別勘定(前受金=クレジットロットのみ)。

## 1. 変動費(API原価/分)

| 項目 | 値 | 状態 | 出典 |
|---|---|---|---|
| OpenAI Realtime 聴取(input) | ≈**$0.019/分**(音声入力≈600tok/分) | ✅2026-08-15時点の一次値 | R2 L45(`docs/billing/research/2026-08-15-R2-metering-proxy-security.md`) |
| OpenAI Realtime 発話(output) | ≈**$0.077/分**(音声出力≈1,200tok/分) | ✅同上 | 同上 |
| Realtime セッション制約 | 上限15分・128kトークン | ✅ | 同上 |
| 経路別の概算原価/時(初期比較表) | OpenAI ≈$3〜4/h、mini ≈$1〜1.5/h、Gemini ≈$0.7〜1/h、Qwen ¥75〜180/h、SimulEngine自前 ≈$0.5〜1/h | 参考値(未実測) | [COMMERCIAL-BRIEF §6](COMMERCIAL-BRIEF-2026-08-09.md) |
| **lane別の実測原価/分(円)** | — | ⏳**P0が正**(p50/p90/p99) | 02 T-01 手順5(`docs/billing/02-IMPLEMENTATION-PLAN.md`) |
| モード係数 `unit_factors` | consecutive=**1.0** ✅ / simul・listen ⏳ | ⏳ | [01 §10.2](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md) |
| 換算レート(円/秒・モード別) | — | ⏳ v4.0の「時価」の実体。**セッション開始時に固定** | [00 D73・D74](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| STT/翻訳/TTS の個別単価 | 記録なし(ローカルwhisper=原価0) | ❌ | — |
| 海外事務手数料(ドル建て決済) | 約**3%**(GMOあおぞら第一候補) | 📐 | ai-native-refine-plan L82(`docs/billing/research/reviews/2026-08-17-ai-native-refine-plan.md`) |

- **原価レート表の正本**: DB `meter_rate_cards`(immutable・追加のみ)。雛形JSONは
  [01 §10.2](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md)。公開は `activate_rate_card` 単一Tx+
  全連鎖整合検査。**課金単位は円建てクレジット**(v4.0=D73。旧「1 unit=逐次1秒」から転換)。
- ⚠️ 別スレッド等で流通する外部概算($0.034/分など)は research 未検証。**一次値はR2、最終値はP0実測**。

## 2. 売価・プラン

| 項目 | 値 | 状態 | 出典 |
|---|---|---|---|
| 1回のチャージ額 | **¥1,000**(チャージから**180日**有効のクレジットロット) | ✅ | [00 RB-4](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| 月額プラン価格 | — | ⏳👤(**P-1**) | [RELEASE-CHECKLIST §5](RELEASE-CHECKLIST-2026-08-18.md) |
| 月額の込み枠(円建てクレジット額) | — | ⏳👤(P-1)。込み枠ロットは**請求期間末失効** | 同上 |
| 価格指針 | チャージ分の実効単価=込み枠の実効単価と同等(**±0〜+15%**)。「買い足しは罰」にしない | ✅ | R7 §3.3(`docs/billing/research/2026-08-16-R7-similar-apps-pricing.md`) |
| 商品構成 | 単一プラン・チャージ1SKU・年額なし・繰越なし・後払い従量**恒久却下** | ✅(D18) | [00 §7 D18](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| 残量通知 | 会議開始前**90分**警告(D19)/ セッション中**20/10/5分** / ロット失効前**14日・3日** | ✅ | [00 D19・D16](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| grace(残高ゼロ後の継続) | **min(ゼロから10分, セッション開始から90分)**。超過分は売掛債権(D72)、相殺までクラウド停止 | ✅(D71/D72) | [00 RB-3](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| UI表記 | 「推定利用可能時間」(「保証時間」とは呼ばない=景表法) | ✅(D34) | [01 §10.2](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md) |

## 3. 決済手数料・税

| 項目 | 値 | 出典 |
|---|---|---|
| Stripe決済手数料 | 国内カード**3.6%**/件(+通貨換算2%)、Billing 0.7%、Tax 0.5% | R3 §6(`docs/billing/research/2026-08-15-R3-tax-stripe-jp.md`) |
| チャージバック手数料 | **¥1,500/件**(>¥1,000チャージの前払い額。D57の露出計算に算入) | [00 §4.1・D57](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| 入金サイクル | 初回7暦日・以後4営業日 | R3 §6 |
| 消費税 | クレジット販売時=不課税(前受金)→**消費時に課税10%**(国外顧客=不課税)、失効=不課税の雑収入。月額=各月課税 | [01 §14](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md)・R3 |
| インボイス経過措置 | 80%→70%→50%→30%→0%(完全廃止**2031年10月**)。登録要否=[J-2](RELEASE-CHECKLIST-2026-08-18.md) | R3 |
| App Store手数料 | **非該当**(Stripe直販。IAP非経由) | [COMMERCIAL-BRIEF §4](COMMERCIAL-BRIEF-2026-08-09.md) |

## 4. 固定費と支出上界

月額固定費の**見積表は未作成**(❌)。代わりに「最悪でも越えない上界」を各プラットフォームに設定する
方式([04 SEC-50](../../../../server/docs/v1/billing/04-SECURITY-OPS.md) が正本):

| 支出先 | 上界の機構 | 数値 | 状態 |
|---|---|---|---|
| OpenAI | **前払いクレジット+auto-recharge無効**(D66/CE-2) | 残高維持=数万円規模。低残警告50%→25%→10% | 📐(基準額はP0後=T-57b) |
| Supabase | **spend cap ON**(超過課金なし) | 使用量警告70%/90%(既定案) | 📐(★βゲート) |
| Fly.io | hard capなし→**machines数固定**+請求アラート | relay/worker各1〜2台。アラート×1.3/×2(既定案) | 📐 |
| Apple Developer Program | 年額**$99** | — | ✅([RELEASE-CHECKLIST 🕐1](RELEASE-CHECKLIST-2026-08-18.md)) |
| Stripe | 固定費なし(従量のみ§3) | — | ✅ |

## 5. ユニットエコノミクス・損益分岐

数値は未確定だが、**式の骨格は確定**している:

- **粗利/分 = 売価/分 −(API原価/分 + ε)− 決済手数料按分**
  - ε(未回収の許容誤差)= c1(provider最低課金単位)+ response数×c2(丸め)+ c3(DR残余≈flush間隔10秒分)
    → [01 §1](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md)
  - ⚠️ FI-20(予約クレジット≥実原価−ε)は**D53(コンテキスト再課金)未決着のため現状証明不能**と明記あり
- **未収の上界(v4.0=RB-2改)**: 「ツケは一切ない」ではなく**債権はgrace上界に有界**が正確。
  1セッション最大10分ぶん×同時セッション数が理論上限で、超過分は売掛債権(D72)として計上し
  相殺までクラウド停止。回収不能分は値付けで回収する(CORE-6)
- **全体原価シーリング(D32④)= 想定MAU × 想定利用分 × 原価/分 × 安全率** — 👤値未定(**P-3**=[J-1](RELEASE-CHECKLIST-2026-08-18.md))
- **損益分岐(月次)= 月次固定費 ÷(月額価格 × 粗利率)** — ❌固定費見積・粗利率とも未作成
- **breakage(クレジットロット失効益)**: 会計処理のみ定義済み(`expired_unused`→雑収入)。**想定率は未設定** ❌
- 想定MAU・ARPU・LTV/CAC: **記録なし** ❌(限定β後に実績から作る)

## 6. 競合価格(R7・2026-08-16確認)

正本: R7 similar-apps-pricing(`docs/billing/research/2026-08-16-R7-similar-apps-pricing.md`)。要点のみ:

| 競合 | 価格 |
|---|---|
| Felo瞬訳 | **¥6,190/月**(年¥37,000)+120分パック¥610 |
| Sentio(旧ポケトーク字幕) | ¥3,300/月 無制限 |
| Kotoba(個人向け通訳) | ¥15,000/月 無制限 / 1日パス¥1,500 |
| Live Subtitles | $6.99〜$14.99/月+90分$3.99〜 |
| Live Caption AI | $19.99/月=翻訳8h込み |
| B2B先発品(BUSINESS-BRIEF §2) | **月額7万円**クラスが継続課金で成立 |
| 議事録系参考 | Otter $16.99/月=1,200分 / toruno ¥1,650/月=10h+超過2.2円/分 |

- 年額割引の業界水準30〜51%(当方は年額なし=D18)。国内パック期限の先例: **CoeFont=180日**(同格)。

## 7. 法務・規制の閾値

| 項目 | 数値 | 出典 |
|---|---|---|
| 資金決済法 適用除外 | 有効期間**6ヶ月以内**(発行日起算)。180日設定はこの内側 | R5 §2(`docs/billing/research/2026-08-15-R5-shikin-kessai.md`)・[00 §5](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| 前払式支払手段の届出 | 基準日(3/31・9/30)未使用残高**1,000万円**超で届出+**1/2供託** | R5 §3 |
| 消費者契約法 | 遅延損害金上限**年14.6%** | R4(`docs/billing/research/2026-08-15-R4-tokusho-consumer-3ds.md`) |
| OpenAIデータ保持 | abuse monitoring最大**30日**→ZDR承認で解消(申請=[🕐2](RELEASE-CHECKLIST-2026-08-18.md)) | R8(`docs/billing/research/2026-08-16-R8-openai-data-terms.md`) |
| dispute可能期間 | **120日**(→client_ip保持150日) | [01 §13.1](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md) |
| 免税事業者判定 | 課税売上**1,000万円**/基準期間 | R3 |

## 8. 数字の鮮度を保つ仕組み(監視・更新)

| 仕組み | 内容 | 所在 |
|---|---|---|
| **P0シャドーメータリング** | BYOKのまま原価実測(トークン4象限・lane別・estCostJpy)。**価格決定の唯一の入力** | 02 T-01(`docs/billing/02-IMPLEMENTATION-PLAN.md`)。結果→ `server/docs/billing/research/2026-XX-XX-P0-metering-result.md`(未作成) |
| レート表改定 | 新version追加のみ+`activate_rate_card`+整合検査。既存行UPDATE禁止 | [01 §10.2・§4](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md) |
| 日次: provider請求照合 | 総額突合。未知の課金カテゴリ検出=`stop_sale`自動trip | [01 §12](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md) |
| 時間次: 使用量乖離監視(D67) | provider報告−内部メータの乖離 **+5%警告 / +15%trip**(既定案) | [00 D67](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| est_fallback率 | 0.5%/24h警告 → 1%でstop-sale → 0.3%下回りで復帰 | 01 §12 |
| dispute露出(D57) | rolling露出=Σ購入額+潜在dispute×¥1,500。閾値超過=purchase_stop | [00 D57](../../../../server/docs/v1/billing/00-BASIC-DESIGN.md) |
| 前払い残高の補充 | 月次締め手順に組込み。「最終補充日」を鮮度監視 | [04 SEC-50](../../../../server/docs/v1/billing/04-SECURITY-OPS.md) |

## 9. 未定値の台帳(何を待っているか)

- **⏳P0実測待ち**: 換算レート(円/秒・モード別)/ 月額・込み枠クレジット額 / unit_factors(simul・listen)/
  max_output_ratio(p99+安全率)/ response上限予算 / epsilon c1・c2 / meter_basis最終確定 / D53分岐(4象限測定)/
  前払い基準額(T-57b)。※D54は円建てピボット(D73)で消滅
- **👤ユーザー判断待ち**: D32④全体原価シーリング(P-3=J-1)/ D68決済カード限度額 / CE-2a〜CE-3b(上流前払い化の操作4件)
- **📐P1で確定(既定案あり)**: dispute_fee=¥1,500 / M2=5×M / relay margin=1.2× / k=0.2 /
  stop-sale閾値(0.5/1/0.3%)/ C-1閾値(Supabase 70/90%、Fly ×1.3/×2)/ Fly machines数 ほか
  → 完全リストは [01 末尾の版別「新規確定値」節](../../../../server/docs/v1/billing/01-DETAILED-DESIGN.md)
  (v3.5〜v4.0が版ごとに並ぶ。**M2はv4.0で撤廃**=PF-21。最新版の行から読むこと)
- ⚠️ **v4.1(残骸掃引便)が未了**: 01の検証テスト列・02の受け入れ条件・確定値表に旧版(時間units・
  毎tick同期)の記述が15クラス残存(R11 triage §2(`docs/billing/research/reviews/2026-08-17-r11-triage.md`))。
  **本台帳が引く数値のうち01/02の検証列由来のものは、v4.1完了まで確定として扱わない。**
- **❌未作成(いずれ要る)**: 月額固定費見積 / 粗利率・損益分岐点 / breakage想定率 / 想定MAU・ARPU・LTV/CAC
