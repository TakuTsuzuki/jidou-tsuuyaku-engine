---
id: engine/billing-pointer
type: index
status: active
tags: [billing]
updated: 2026-08-20
---

# 決済(課金)— engine側の責務と、設計文書の所在

> **役割**: 決済まわりで **engine(クライアント)が実装する分**の一覧と、設計正本への転送。
> **更新条件**: server側の版が上がったとき / engine側の責務が増減したとき。
> **注意**: 設計の正本は **kakigori-server**(独立した課金platform。決済はplatform責務であり、
> リポジトリ境界=セキュリティ境界)。engineはその第一製品のクライアントとしてplatformを引用する。
> 本書に設計内容を写さない([DOC-STANDARDS](../../DOC-STANDARDS.md) §2「1事実1オーナー」)。

## 設計文書の所在(kakigori-server)

**索引: [server/docs/README.md](../../server/docs/README.md)** — platform正本・製品プロファイル・
運用・履歴の入口([billing索引](../../server/docs/billing/README.md)は設計書00〜04・調査・レビュー記録)。
個別の入口は 00([基本設計](../../server/docs/billing/00-BASIC-DESIGN.md))/
01([詳細設計=契約の正本](../../server/docs/billing/01-DETAILED-DESIGN.md))/
02([実装計画](../../server/docs/billing/02-IMPLEMENTATION-PLAN.md))/
04([セキュリティ運用](../../server/docs/billing/04-SECURITY-OPS.md))。
**API契約の機械可読正本**(2026-08-24にrootから移転):
[openapi.yaml](../../server/docs/contracts/openapi.yaml) /
[asyncapi.yaml](../../server/docs/contracts/asyncapi.yaml)。
engine側から見た製品固有の断面(モード・grace実引数・焼き付き台帳)は
[server側の製品プロファイル](../../server/docs/products/jido-tsuyaku.md)。

## 現在地(2026-08-20)

- serverの版・実装可否・未解決blockerは[server課金索引](../../server/docs/billing/README.md)を唯一の正とする。
  本ポインタへ版番号や監査判定を複製しない。
- 事業数字は[root Business Numbers](../../docs/business/BUSINESS-NUMBERS.md)、製品固有のgrace・縮退は
  [Translation Integration Profile](../../docs/architecture/INTEGRATION-PROFILE.md)を正とする。
- **Y0(顧客体験・性能最優先)を全要求に先行する要求として新設**し、課金の同期I/Oをホットパスから
  全撤去(runway方式)。engine側の [CORE-6](PRINCIPLES.md#core-6) と同じ順位付けが決済側にも入った

## engine側の責務(実装時に SPECS/REQUIREMENTS へ採番)

| # | 項目 | 要点 |
|---|---|---|
| E-a | **P0シャドーメータリング** | DEC-05は分岐Bで裁定済み。価格とhold十分性のため、**4象限(text/audio × cached/uncached)**の圧縮後実測を完了する |
| E-b | **T-01a リレー往復遅延の実測** | harness実装済み。初回値は条件不一致で無効、同条件n≥50の再測定待ち |
| E-c | ログイン・トークン保持 | v1実装済み。ブラウザPKCE / safeStorage・**mainプロセス限定** |
| E-d | **残量表示(v4.0で全面変更)** | 「あと約◯分」→ **「残高 ¥X(現在の**時価**で約N時間)+使用実績」**。**「時価」の語を使う**——レート改定で円残高は変わらず時間表示だけ減る現象を説明できる(景表法・特商法対策) |
| E-e | 低残通知・購入導線 | 会議開始前90分警告・ロット失効前通知(14日/3日)・ワンタップ購入 |
| E-f | **枯渇の体験** | v1は`G=0`。`quota_exhausted`でcloudだけ即停止しlocal縮退。grace/未収/S_minはv2+ |
| E-g | ローカル縮退 | `quota_exhausted` 受信→**クラウドのみ停止**(逐次はローカル継続)。S32型フェイルオープンの再利用。CORE-1/CORE-2遵守 |
| E-h | **URLのallowlist検証** | `checkout_url`/`portal_url` は **Stripe正規ドメインの厳密一致**で検証し、不一致は**開かずエラー**。RB-5①(受容が存在しない唯一の絶対要件)への迂回路を塞ぐ |
| E-i | **vendor/ バイナリのdigest台帳** | 仮想オーディオドライバは全ユーザーMacの音声経路そのもの=**relay侵害より被害半径が大きい**。更新フィード署名鍵の独立管理・client sink canaryも同系統 |
| E-j | 配布物のキー混入スキャン | `preflight:dist` にFI-1スキャンを追加 |

リリース全体の段取り(法務・審査・登録・サイト)は
[root Release Plan](../../docs/operations/RELEASE-PLAN.md)。
