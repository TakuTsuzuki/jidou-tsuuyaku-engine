---
id: engine/billing-pointer
type: index
status: active
tags: [billing]
updated: 2026-09-06
---

# 決済(課金)— engine側の責務と、設計文書の所在

> **役割**: 決済まわりで **engine(クライアント)が実装する分**と、汎用課金platformへ
> 接続するときの**通訳製品固有binding**の正本。platform内部の金額・台帳設計へ転送する。
> **更新条件**: server側の版が上がったとき / engine側の責務が増減したとき。
> **注意**: 設計の正本は **kakigori-server**(独立した課金platform。決済はplatform責務であり、
> リポジトリ境界=セキュリティ境界)。engineはその第一製品のクライアントとしてplatformを引用する。
> 本書に設計内容を写さない([DOC-STANDARDS](../../DOC-STANDARDS.md) §2「1事実1オーナー」)。

## 設計文書の所在(kakigori-server)

**索引: [server/docs/README.md](../../server/docs/README.md)** — platform正本・製品プロファイル・
運用・履歴の入口([billing索引](../../server/docs/v1/billing/README.md)は設計書00〜04と現在地)。
個別の入口は 00([基本設計](../../server/docs/v1/billing/00-BASIC-DESIGN.md))/
01([詳細設計=契約の正本](../../server/docs/v1/billing/01-DETAILED-DESIGN.md))/
04([セキュリティ運用](../../server/docs/v1/billing/04-SECURITY-OPS.md))。
実装の現在地は[IMPLEMENTATION-STATE](../../server/docs/v1/devplatform/IMPLEMENTATION-STATE.md)。
調査・レビュー・引き継ぎ・実行記録・旧02実装計画はserver `docs/` から除去済みで、
[server HISTORY](../../server/docs/HISTORY.md)が索引する(`git show 869d10a856:<path>`)。
**API契約の機械可読正本**(2026-08-24にrootから移転):
[openapi.yaml](../../server/docs/contracts/openapi.yaml) /
[asyncapi.yaml](../../server/docs/contracts/asyncapi.yaml)。
server側に残る `meeting_id` やmode enumは既存API互換のbindingであり、通訳としての意味は
本書と [REQUIREMENTS](REQUIREMENTS.md) / [PRINCIPLES](PRINCIPLES.md) /
[ARCHITECTURE](ARCHITECTURE.md) が所有する。serverの製品プロファイルはplatform側の
互換性台帳であって、通訳仕様の正本ではない。

## 現在地(2026-09-05)

- 料金はFree / Personal / Pro(root DEC-31)。活線化は`runtimeAuthority=false` / `liveSaleAllowed=false`で、engineはS38-9の非live境界に従う。
- server契約はopenapi 0.5.0 / asyncapi 0.4.0 / openapi-llm 1.3.0(metered議事録lane=S39-10)。
- 2026-09-12: 課金の方向転換を検討中(端末内=全員無料・Boostだけ前払いクレジット・任意額の支援・累計支払額で特典)。engineは[S68](SPECS.md)で型と純関数を先行し、画面と契約追従は root pricing-policy.json 新版(VISION §9 #14)と server契約改版の後に配線する(指示書=[T139](briefs/T139-flexible-pricing-expression.md))。
- 2026-09-12: engine⇄server境界監査で不整合4件を修正([S67](SPECS.md))。LLM入口の認証は**platform usage token**(kakigori V2: LLM scopeはrelay sessionと別のcredential単位)で、発行口`POST /api/llm/usage-tokens`はengineの仮定=server未実装。計量の正本はserver(clientはACK=争議証拠のみ)。監査本文は[root audit](../../docs/audits/ENGINE-SERVER-BOUNDARY-AUDIT-2026-09-12.md)。
- 以下の「現在地(2026-08-20)」節の記述はv1 sandboxの履歴。

- serverの版・実装可否・未解決blockerは[server課金索引](../../server/docs/v1/billing/README.md)を唯一の正とする。
  本ポインタへ版番号や監査判定を複製しない。
- 事業数字は[root Business Numbers](../../docs/business/BUSINESS-NUMBERS.md)、製品固有のgrace・縮退は
  [Translation Integration Profile](../../docs/architecture/INTEGRATION-PROFILE.md)を正とする。
- **Y0(顧客体験・性能最優先)を全要求に先行する要求として新設**し、課金の同期I/Oをホットパスから
  全撤去(runway方式)。engine側の [CORE-6](PRINCIPLES.md#core-6) と同じ順位付けが決済側にも入った

## 通訳製品binding（platformの抽象をどう具体化するか）

この節はserverの汎用語を自動通訳くんへ写像する。金額、grant、reserve、settle、grace上界の
計算はserver正本を参照し、ここへ複製しない。

| platform概念 | 自動通訳くんでの具体化 | engine側の正 |
|---|---|---|
| product client | macOS Electron engine | [SPECS](SPECS.md) |
| usage session | 1 meetingに対応する1 relay logical session。再接続では同一meetingとして扱い、mode/language変更時は同じ`meetingId`で新sessionへ交換 | [CORE-1](PRINCIPLES.md#core-1) |
| product session key | engineの`meetingId`。wire/storageの既存aliasは`meeting_id` | SPECS S39 / server machine contract |
| metered input | `remote` / `my` laneからrelayへ送るPCM音声。capture・journal・local laneは課金対象外 | [CORE-2](PRINCIPLES.md#core-2) / [CORE-4](PRINCIPLES.md#core-4) |
| provider output | STT、translation、translated audioのallowlist event | [REQUIREMENTS R19/R22/R25](REQUIREMENTS.md) |
| adapter mode | `listen`=字幕/文字起こし、`consecutive`=逐次通訳、`simul`=同時通訳。これは第一製品のenumでありplatform共通語ではない | [REQUIREMENTS R19](REQUIREMENTS.md) |
| product fallback | cloud laneだけを止め、capture・AudioJournal・local STT・利用可能なlocal translationを継続する。Start自体は課金で拒否しない | [R10](REQUIREMENTS.md) / [R25](REQUIREMENTS.md) |
| latency SLO | direct provider比のfirst-audio追加p95 ≤ +100ms。音声hot pathへ同期billing I/Oを置かない | [CORE-6](PRINCIPLES.md#core-6) |
| third-party data subject | meeting参加者。外部AIへ音声を送る事実の説明と必要な同意取得はhost責務。engineは送信先とcloud/local状態を正直に表示する | [ARCHITECTURE](ARCHITECTURE.md) |

### 枯渇とgraceの製品挙動

- **現行billing v1は `G=0`**。`quota_exhausted`を受けると新しいprovider流出を止め、cloud機能を
  product fallbackへ移す。録音Start、capture、AudioJournal、local STT、会議参加を止めない。
- serverで検討される10分grace / 開始後90分capは**v2+のplatform policy候補**であり、現行engineの
  実装済み挙動として書かない。導入時はserverが上界を証明し、engineはremaining/grace/end reasonを
  明示表示する。途中購入でcloudへ復帰してもcaptureやmeeting identityを作り直さない。
- 「開始前90分警告」は通訳製品のUX閾値であり、platformの普遍値ではない。開始可否、残高、
  未収の判断はserverだけが行い、engineは応答を表示する。

### 境界の例

通訳でこのplatformを使うと、engineが会議音声をrelayへ送り、serverが運営provider keyで中継し、
転送量をserver側でmeterしてcreditから精算する。残高枯渇時にserverは課金対象のcloud relayを止め、
engineはローカル経路へ縮退する。この例はplatformの使い方を具体化するが、「音声」「会議」
「翻訳」「90分」をplatform coreの必須概念にはしない。

### 第三者data subjectへの説明・同意

通訳製品における製品側の正本要件は次のとおりである。

> 利用者は、meeting参加者に対し、音声が通訳のため外部AIサービスへ送信されることを説明し、
> 適用法・契約・利用場面に応じて必要な同意を得る責任を負う。engineは送信先とcloud/local状態を
> 利用者へ正直に表示し、この説明を妨げてはならない。

serverは同意version/hash/accepted_atと開始前gateを保持するが、meeting参加者への説明UI・文言・
通訳としての意味は本節が所有する。法的な最終文言はリリース前法務確認の対象であり、server側で
別の通訳文言を定義しない。

## engine側の責務(実装時に SPECS/REQUIREMENTS へ採番)

| # | 項目 | 要点 |
|---|---|---|
| E-a | **P0シャドーメータリング** | DEC-05は分岐Bで裁定済み。4象限(text/audio × cached/uncached)の圧縮後実測は、DEC-31(従量単価・倍率の廃止)後はloaded cost入力として再定義してから行う |
| E-b | **T-01a リレー往復遅延の実測** | harness実装済み。初回値は条件不一致で無効、同条件n≥50の再測定待ち(QP-01) |
| E-c | ログイン・トークン保持 | v1実装済み。ブラウザPKCE / safeStorage・**mainプロセス限定** |
| E-d | **残量表示(v4.0で全面変更)** | 「あと約◯分」→ **「残高 ¥X(現在の**時価**で約N時間)+使用実績」**。**「時価」の語を使う**——レート改定で円残高は変わらず時間表示だけ減る現象を説明できる(景表法・特商法対策) |
| E-e | 低残通知・購入導線 | 会議開始前90分警告・ロット失効前通知(14日/3日)・ワンタップ購入 |
| E-f | **枯渇の体験** | v1は`G=0`。`quota_exhausted`でcloudだけ即停止しlocal縮退。grace/未収/S_minはv2+ |
| E-g | ローカル縮退 | `quota_exhausted` 受信→**クラウドのみ停止**(逐次はローカル継続)。S32型フェイルオープンの再利用。CORE-1/CORE-2遵守 |
| E-h | **URLのallowlist検証** | `checkout_url`/`portal_url` は **Stripe正規ドメインの厳密一致**で検証し、不一致は**開かずエラー**。RB-5①(受容が存在しない唯一の絶対要件)への迂回路を塞ぐ |
| E-i | **vendor/ バイナリのdigest台帳** | 仮想オーディオドライバは全ユーザーMacの音声経路そのもの=**relay侵害より被害半径が大きい**。更新フィード署名鍵の独立管理・client sink canaryも同系統 |
| E-j | 配布物のキー混入スキャン | `preflight:dist` にFI-1スキャンを追加 |
| E-l | **柔軟な課金の表現(S68)** | 端末内は全員無料でプラン境界なし(N時間は設定可能・現状なし=DEC-37)。Boostは固定pack前払いのみ。`customer_set`の支援はserviceの対価でクレジット付与なし、0円はcheckoutへ送らない。特典は`/api/me.feature_entitlements`を読むだけ。法的文面は「対価」。価格の数値はengineに持たない |
| E-k | **LLM usage tokenの発行口(S67-3)** | path/形状はserver側推奨案(`POST /api/llm/usage-tokens`、`LlmUsageToken` 4 field、`cut_`系、TTLは応答のexpires_at)で確定。契約改版済み(server main `7e2ebf00`: openapi.yaml `issueLlmUsageToken` v2-draft + openapi-llm.yaml `customerUsageToken`)。`serverContractParity.test.ts`は形状照合へ切り替わり通過。実装はV2 apiプロセスのみ(DEC-38)、V1は404のまま |

リリース全体の段取り(法務・審査・登録・サイト)は
[root Release Plan](../../docs/operations/RELEASE-PLAN.md)。
