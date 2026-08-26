# T122: 購入resume経路の412復旧とterminal判定の一元化

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

`purchaseCoordinator.ts`の冪等性設計(キー発番→POST前永続化→同一キー再送、single-flight、
金額突合)は健全だが、1本だけ復旧不能経路がある:

- `resumeOnce`(:503-525)は`createPackCheckout`の失敗を一律`markTransportError`で潰す
  (catchが412=catalog etag不一致を区別しない)。
- `confirmOnce`(:404-421)は既存attemptがあると必ずresumeへ短絡し、`purchaseAttemptId`がnullなら
  `temporarily_unavailable`を返す。**非terminal・attemptId nullのattemptをclearする経路がない**。

シナリオ: 購入確定→POST応答喪失(attemptは旧etagで永続化済み)→カタログ改定→以後resumeの
If-Matchが永遠に412→**新規購入も永久に不能**。ユーザー側の復旧手段なし(金銭導線のwedge)。

付随(中): terminal判定がstore(永続)とin-memory `observedTerminalAccounts`の2重管理で、
「購入完了→再起動→再購入」の最初のクリックが必ず1回空振りする(:406-415)。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/main/commercial/billing/purchaseCoordinator.ts` |
| 変更可 | `src/main/commercial/billing/purchaseStore.ts`(clear系の追加が要る場合のみ最小) |
| テスト | `tests/`配下の該当テスト(purchaseCoordinator系。既存fixtureパターンに従う) |

## 2. 仕様ID / 関連CORE / 関連AP

S38-4(ETag/If-Match・owned purchase status・再起動回収=T103)/ S39-7。実装前にSPECS.md該当行を必読。
CORE-6(金銭損失は有界なら受容、性能・導線の恒久破壊はfail-closed禁止)/ CORE-0
(confirmOnce:463-467の catalog_changed 処理と同じクラスをresumeへ)。

## 3. 設計指示(界面原則: T113 §2)

1. `resumeOnce`のcheckout再作成失敗で、`PurchaseHttpError`の**412/catalog_changed
   (server契約の該当エラー種別)を識別**したら: attemptをclearして通常フロー(新しいcatalog取得→
   新attempt)へ戻せる状態にする。confirmOnce側の既存catalog_changed処理(:463-467)と
   同じ扱い・同じ語彙にする。ネットワーク断等の一時失敗は従来どおり`markTransportError`。
2. 412識別は**server契約(kakigori)の中立語彙**で行う(HTTPステータス/エラーコード)。
   製品概念を持ち込まない。契約にない挙動を仮定しない(既存のPurchaseHttpError定義の範囲で実装。
   不足があれば停止して報告)。
3. terminal判定の2重管理を解消: `observedTerminalAccounts`(メモリSet)を廃し、storeの`state`
   だけで判定する。「credited/expired後の再購入はattemptをclearして新規開始」を1経路にする。
   creditedのUI通知冪等(`creditedNotifiedフラグ`)は既存のまま。
4. 冪等性の核(キー発番→POST前永続化、single-flight、金額突合、checkout URL検証)を**壊さない**。

## 4. 受け入れ条件

- 新規テスト(describeにS38-4):
  1. attemptId null+412応答→attemptがclearされ、次のconfirmが新規購入として成功する(red→green)
  2. attemptId null+ネットワーク断→transport_error(非退行。attemptは保持)
  3. 応答喪失→再送で同一idempotencyKey(非退行)
  4. credited後の再購入: 再起動を挟んでも**1回目のクリックで**新規購入が開始される(red→green)
  5. 二重confirm同時呼び出しでPOSTが1本(single-flight非退行)
- `npm test` / `npm run typecheck` 緑。staging実測はPM残作業。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にS38-4更新案+ANTIPATTERNS追記案
(症状: カタログ改定後にアカウントが購入不能で固着)を含める。
