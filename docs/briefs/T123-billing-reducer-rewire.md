# T123: billing表示状態のreducer一本化(直書き経路の排除)

**発行**: PM(Claude) 2026-08-26 / **実装**: Codex CLI(`gpt-5.6-sol`) / **wave**: [T113](T113-ssot-refactor-wave.md)

## 0. なぜ(CORE-0b)

T103で採用した「純粋reducer(`renderer/billing/reducer.ts`)が遷移の正」という設計が、
実配線では守られていない:

- reducerの`effects`はどこでも実行されず、`STATUS_CREDITED`/`WATCHER_*`/`TRANSPORT_ERROR`等
  **15+イベントは一度もdispatchされない**(dead)。
- 実際のサーバ状態反映はreducerを迂回: mainの`purchase_status` pushはApp.tsx:273-283でspread直書き、
  recheck結果はApp.tsx:864で丸ごと差し替え、pull側は`commercial/billing.ts:29-62`の`billingState()`。
  この**wire→BillingState写像がほぼ同一コードで2箇所に複製**されている。
- 実害例: checkout確認中(`confirming`)にポーリング結果が届くと確認ダイアログ状態が消える。
  creditedの多重通知抑止(reducer.ts:193)が直書き経路では効かない。

**採用方針(T103の設計決定を維持)**: reducerを廃止せず、**全経路をreducerに通す**。

## 1. 対象ファイル(これ以外を変更しない)

| 種別 | パス |
|---|---|
| 変更 | `src/renderer/src/billing/reducer.ts`(実配線に必要な整理。deadイベント/effectsの削除は「配線しても使われないもの」に限る) |
| 変更 | `src/renderer/src/App.tsx`のbilling配線部**のみ**(purchase_status処理・recheck・retryBillingSnapshot付近。STATUS/SPEAK_STATE購読部はT124の領分、変更禁止) |
| 変更 | `src/renderer/src/commercial/billing.ts`(wire→BillingEvent変換を単一モジュールへ) |
| 変更可 | `src/renderer/src/billing/types.ts` |
| テスト | `tests/`配下のbilling reducer系(既存に追記+配線テスト新規) |

## 2. 仕様ID / 関連CORE / 関連AP

S37-3 / S38-3 / S38-4 / S39-7(T103)。実装前にSPECS.md該当行と
[T103指示書](T103-shared-account-billing-surface.md)の設計節を必読。
CORE-0(写像2複製はクラス)/ 界面原則(T113 §2: wire→製品語彙の変換は単一adapter)。

## 3. 設計指示

1. **wire→`BillingEvent`変換を1関数に集約**する(置き場は`billing/`配下。mainからのpush、
   recheck結果、pull(`billingState()`)の3経路すべてが同じ変換を通る)。App.tsxの
   spread直書き・丸ごと差し替えを全廃し、`dispatch(event)`だけにする。
2. reducerの`effects`は、(a)実際に必要なもの(quota再取得トリガ等)をApp.tsx側で実行する配線を
   足すか、(b)mainが既に同じ副作用を持つもの(creditRelayBridge等)は**effectsから削除**する。
   「定義だけあって実行されない」状態を残さない。dispatchされないイベント型も同様に、
   配線するか削除するかを全数処置する(残すなら理由コメント必須)。
3. reducerの不変条件(unknown/out-of-state eventで金銭状態が進まない、credited多重通知抑止、
   surface保持)は既存テストを緑のまま維持し、**直書き経路で破れていた不変条件のテストを追加**する。
4. mainプロセス側は変更しない(mainのpush payload形式は現状のまま。変換はrenderer側adapterで吸収)。

## 4. 受け入れ条件

- 新規テスト(describeにS38-3/S38-4等):
  1. confirming中にpurchase_status pushが届いても確認UI状態が消えない(red→green)
  2. credited pushが2回届いても通知が1回(reducerガードが実経路で効く)(red→green)
  3. push/pull/recheckの3経路に同じwire入力を与えると同じBillingStateに収束する(写像一本化の検証)
  4. dispatchされないイベント型・実行されないeffectがゼロであることの守りテスト
     (エクスポートされたイベント集合と配線箇所の突き合わせ。形式は任意)
- 既存reducerテスト全緑。`npm test` / `npm run typecheck` 緑。

## 5. 文書

SPECS/ANTIPATTERNS変更禁止。最終報告にT103のPM受入チェックリストへ追記すべき項目と
SPECSテスト列更新案を含める。
