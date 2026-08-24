# T103: Personal/Commercial共通の会議中チャージUIと購入attempt回収

**発行**: 2026-08-20 / **状態**: 仕様確定・server provider contract待ち / **実装方式**: TDD

## 0. この文書の位置づけ

これはengine実装者が判断を持ち越さず着手するための実装packetである。仕様の優先順位は次の通り。

1. root `docs/product/COMMERCIAL-UX-SPEC.md` §§16–36(P-10、UX-API-03、状態機械、copy、a11y)
2. root `docs/contracts/openapi.yaml` v0.3(HTTP wire contract)
3. engine `docs/SPECS.md` S37-3 / S38-3 / S38-4 / S39-6 / S39-7
4. 本文書(対象ファイル、TDD順、実装境界)

齟齬時は上位文書を正とし、勝手な互換実装を足さずPMへ報告する。T102の再試行機構は
変更対象ではなく、`credited`時のsingle-flight wakeとWS `ready` barrierだけを接続する。

## 1. 着手gateと並行可能範囲

### 1.1 必須gate

Commercial live adapterと結合E2Eの着手条件はserver T-68 provider contractが緑であること。

- `POST /api/sessions`: 未購入、全lot失効、残高0、最小確保未満は402
  `insufficient_balance`。購入で回復不能な資格不備だけ403 `not_entitled`
- `GET /api/catalog`: strong `ETag`
- `POST /api/purchases/pack`: `Idempotency-Key` + `If-Match`、412
  `catalog_changed`、`purchase_attempt_id`を含むattempt DTO
- `GET /api/purchases/{purchaseAttemptId}`: JWT所有者に限定したstatus DTO

このgateが赤い間に、engineが403を枯渇扱いへ緩める、URL-only応答を推測して補う、return URLを
成功根拠にする、という暫定互換を入れてはならない。

### 1.2 gate前に並行可能

共有types/copy/formatter/reducer/presentation、Personal adapter、Commercial gatewayのmock契約、
unit/component test、visual fixtureはserver実装と並行できる。live adapterはprovider contractの
fixtureをconsumer testとして取り込み、gate後に有効化する。

## 2. ユーザー体験の完成条件

会議中に残高が尽きても、会議画面、Listen、議事録、言語設定、AudioJournalを維持したまま、
Header残高、枯渇banner、設定のいずれからも同じ右sheetを開ける。Commercialでは価格確認から
外部checkoutへ進み、アプリへ戻らなくてもstatusを監視する。serverが`credited`を返したら残高反映を
通知し、会議が生存かつcloud希望中ならrelay再試行を1回だけ即時wakeする。クラウド復帰表示は
current generationのWS `ready`後だけ出す。同時通訳は自動再開しない。

Personalは同じ料金surfaceと確認画面を表示するが、最終CTAで課金・外部遷移・Commercial IPCを
実行しない。必ず「Personal版では自動通訳くん内のチャージは実行されません。クラウド利用料は
設定したproviderから直接請求されます。Commercial版ではこの画面からチャージできます」と隣接表示し、
`aria-live`で一度通知する。無反応、架空残高、架空成功は禁止。

## 3. コンポーネント/モジュール境界

実装前に既存構造を再確認し、同等の既存ファイルがあれば重複作成せず寄せる。推奨配置:

| 層 | 対象 | 責務 |
|---|---|---|
| shared renderer | `src/renderer/src/billing/types.ts` | discriminated union、gateway interface、UI event/effect |
| shared renderer | `src/renderer/src/billing/reducer.ts` | 状態遷移だけ。時刻/乱数/network/shellを直接参照しない |
| shared renderer | `src/renderer/src/billing/copy.ts` | edition-neutral固定copyとserver code写像 |
| shared renderer | `src/renderer/src/billing/format.ts` | 通貨、credit、日時、stale表示。invalidを0へ変換しない |
| shared renderer | `src/renderer/src/billing/AccountBillingSurface.tsx` | sheet/banner/confirmation/status。gateway以外へ依存しない |
| shared renderer | `HeaderBar.tsx` / `SettingsModal.tsx` / `App.tsx` | 3導線とsheet host。meeting stateは所有しない |
| edition adapter | `src/renderer/src/personal/` | fixture/read-only presentationと`unsupported_in_personal`だけ |
| edition adapter | `src/renderer/src/commercial/` | typed Commercial IPC gateway。DOM/copyを複製しない |
| preload/shared IPC | `src/preload/index.ts`、shared IPC types | capability別の最小DTO。secret/URLをrendererへ出さない |
| Commercial main | `src/main/commercial/billing/purchaseCoordinator.ts`(新規推奨) | attempt永続化、poll、URL検証、browser、再起動回収 |
| Commercial main | `src/main/commercial/auth.ts` | auth/quota/catalog transport。購入state machineを肥大化させない |
| relay bridge | `src/main/commercial/relay/coordinator.ts` | credited wakeの入口だけ。S39-6 cadence/reducerの意味は不変 |
| test harness | `package.json`、lockfile、`vitest.config.ts`、`playwright.config.ts`、`tests/e2e/sharedUiParity.e2e.ts` | `.tsx`/jsdom収集とshared UI parity runner。production fixture混入をfail closed |

`src/main/audio/ingest.ts`、AudioJournal、capture、Personal BYOK provider経路、server sourceは対象外。

## 4. 型契約

最低限、次の意味をdiscriminated unionで表す。stringの組合せで暗黙状態を作らない。

```ts
type BillingEditionResult =
  | { kind: 'started'; purchaseAttemptId: string }
  | { kind: 'unsupported_in_personal' }
  | { kind: 'consent_required'; documents: ConsentDocument[] }
  | { kind: 'catalog_changed'; snapshot: CatalogSnapshot }
  | { kind: 'temporarily_unavailable'; retryable: true }

type PurchaseActionPresentation =
  | {
      kind: 'commercial_checkout'
      visualAmount: string
      accessibleAmount: string
      visibleLabel: `${string}チャージ — Stripeを開く`
      accessibleDescription: 'Stripeの外部ブラウザを開きます。会議はこのまま続きます'
    }
  | {
      kind: 'personal_billing_explanation'
      visibleLabel: 'Personal版の請求方法を確認'
      accessibleDescription: '自動通訳くん内のチャージは実行されません'
    }

type MoneySnapshot =
  | {
      kind: 'commercial_balance'
      balanceJpy: number
      warnLevelByMode: Record<Mode, 90 | 20 | 10 | 5 | null>
      estimatedSecondsByMode: Record<Mode, number>
      freshness: Freshness
    }
  | {
      kind: 'personal_direct_billing'
      balance: 'not_applicable'
      providerBillingLabel: string
    }

type ServerPurchaseState =
  | 'checkout_ready' | 'payment_processing' | 'credited' | 'expired' | 'needs_review'

type WatcherState =
  | 'idle' | 'active' | 'delayed' | 'monitoring_paused' | 'transport_error'

type PurchaseUiState =
  | { kind: 'idle' }
  | { kind: 'loading_snapshot' }
  | { kind: 'snapshot_unavailable' }
  | { kind: 'confirming'; snapshotId: string }
  | { kind: 'opening_checkout'; attemptId: string | null }
  | { kind: 'checkout_open'; attemptId: string }
  | { kind: 'awaiting_payment'; attemptId: string }
  | { kind: 'failed'; localSupportReference: string }
  | { kind: 'unsupported_in_personal' }

type BillingState = {
  surface: 'closed' | 'open_summary' | 'open_recovery' | 'open_purchase'
  purchaseUi: PurchaseUiState
  serverPurchase: ServerPurchaseState | null
  watcher: WatcherState
  relay: RelayAvailability
}
```

`credited`と`relay_ready`、server `needs_review`とlocal `monitoring_paused`、sheet closeとbrowser returnを
同じunion/eventへ潰さない。UI上は「残高反映済み・クラウド接続中」を表せるよう各軸を直交させる。

shared `AccountBillingSurface`は上記`PurchaseActionPresentation`だけを受け、edition文字列からlabelを分岐しない。
Commercialの`visibleLabel`は
`{visualAmount}チャージ — Stripeを開く`、accessible nameは
`{accessibleAmount}をチャージ。Stripeの外部ブラウザを開きます。会議はこのまま続きます`とする。
Personalの`visibleLabel`は`Personal版の請求方法を確認`、accessible nameは
`Personal版の請求方法を確認。自動通訳くん内のチャージは実行されません`とする。
`accessibleDescription`は隣接する可視説明または`aria-describedby`でも同じ内容を参照させ、
PersonalへCommercialの金額/Stripe labelを渡せないclosed unionにする。

## 5. reducer状態遷移

| 現在 | event | 次 | effect/制約 |
|---|---|---|---|
| idle | OPEN | loading snapshot | sheetを開く。meeting不変 |
| loading | SNAPSHOT_OK | idle/visible | staleでない値を表示 |
| loading | SNAPSHOT_INVALID | unavailable | 0円/0残高に丸めない |
| idle | SELECT_PACK | confirming | 表示snapshotを固定 |
| confirming | CONFIRM | opening_checkout | 二重CONFIRMを無視 |
| confirming | PERSONAL_UNSUPPORTED | unsupported | network/shell/IPC 0回、live通知1回 |
| opening | CATALOG_CHANGED | confirming | 新snapshotと差分を示し再確認必須 |
| opening | CHECKOUT_READY_NEW | checkout_open / watcher active | mainが初回作成・非失効を確認したURLだけ開く |
| opening | POST_RESPONSE_LOST | opening | 保存済みsame key+snapshotでPOST再送、別key禁止 |
| active | STATUS_CHECKOUT_READY | server checkout_ready / awaiting_payment | 回収時は自動browser openなし。再表示buttonを出す |
| active | REOPEN_CHECKOUT | server checkout_ready / checkout_open | 明示押下後のowned再GETとURL再検証が成功した時だけ1回open |
| any | SURFACE_CLOSED | surface closed | purchase/server/watcher/meeting不変、起点focusへ戻す |
| active | PURCHASE_RETURN_OBSERVED / APP_FOCUSED | watcher active | success/cancelを区別せずowned GETを即時実行 |
| active | STATUS_PROCESSING | server payment_processing / watcher active | backoff+jitter、通知なし |
| active | STATUS_CREDITED | server credited / watcher idle | poll/timer/in-flight cancel、quota再取得、残高通知1回、wake候補 |
| active | STATUS_EXPIRED | server expired / watcher idle | 新規購入は次の明示操作からだけ許可 |
| active | STATUS_NEEDS_REVIEW | server needs_review / watcher idle | server support reference表示、新規key禁止 |
| active | WATCHER_DELAYED | watcher delayed | server state不変、自動poll継続 |
| active/delayed | WATCHER_TIMEOUT | watcher monitoring_paused | server state不変、手動再確認、新規key禁止 |
| any | TRANSPORT_ERROR / STATUS_NOT_FOUND | watcher transport_error | server stateを捏造せずlocal support導線 |
| server credited | RELAY_CONNECTING | server credited + relay reconnecting | 「残高反映済み・接続中」 |
| server credited | CURRENT_RELAY_READY | server credited + relay ready | 初めてcloud復帰通知 |

未知eventはfail closedで状態不変とし、developer telemetryへだけ記録する。raw server/provider errorは
rendererへ渡さない。

## 6. main購入coordinator

### 6.1 永続化単位

認証済みaccountごとにactive attemptを最大1件保持する。保存項目は
`purchaseAttemptId`、`idempotencyKey`、catalog `ETag`、表示snapshot hash、作成/期限、最後のserver state、
poll attempt。JWT、checkout URL、provider payloadは永続化しない。

terminalはowned statusの`credited`、`expired`だけ。`needs_review`、local timeout、transport errorは新規keyを
許さず、dismissはcardを畳むだけでattempt lockを解除しない。logout時はmemory tokenを破棄するがattempt識別子は
safeStorage暗号化blobへ保持し、同じaccountで再loginした時だけ再開する。他accountへ引き継がない。

account bindingはinstall時に生成してsafeStorageへ保存する32byte秘密をkeyとし、verified JWT `sub`の
HMAC-SHA256だけを保存keyに使う。sub/email生値は保存・logしない。account別active 1件、端末全体3accountまで。
上限時はterminal最古だけをevictし、active/needs-reviewを自動削除できなければ新購入を止める。

### 6.2 purchase開始

1. catalog取得、strong ETagと表示snapshotをmainで保持し、rendererへopaque `catalogSnapshotId`だけ返す
2. confirmation表示。snapshot IDはETag/price/credit/税/見積/法務4文書kind-version-sha256-urlのhashへmain内で束縛する
3. confirm時にcatalogを再取得、ETag一致を確認
4. UUID idempotency keyをmainで生成・永続化
5. `If-Match` + `Idempotency-Key`でPOST。応答喪失後は同じkeyと元のETagを再送する
6. 412ならattemptを作らず再確認へ
7. attempt DTOの価格/credit/versionがsnapshotと一致することを検証
8. 新規作成を含めPOST responseのURLは直接開かずowned GETする。初回foreground CONFIRMの継続中だけ、
   `checkout_ready`かつ`checkout_expires_at`未経過のURLを検証して外部browserを1回開く。応答喪失回収/
   再起動/既存key replayはstatus cardを表示するだけで自動openせず、利用者の`REOPEN_CHECKOUT`後にowned GETを
   再実行し、同じ条件を満たす場合だけ1回開く
9. browser起動失敗でもkey/attemptを保持し、同一試行を回収

同じconfirmの連打、renderer再描画、modal再開、アプリ再起動で別購入を作らない。serverは既存keyを
If-Matchより先に回収するため、catalog変更後の応答回収も元attemptへ収束する。新価格で購入する場合は、
元attemptのowned statusがterminalであることを確認したうえで、利用者の新しい明示操作からnew keyを作る。

### 6.3 URL検証

URLを開く各時点で、HTTPS、userinfoなし、明示portなし、host完全一致allowlistを
検証する。suffix一致やsubstringは禁止。Stripeが変更し得るpath/URL長をclient独自に制限しない。失敗時は
開かず、安全な固定copyとmain生成`loc_`+乱数UUIDのsupport referenceを返す。このreferenceはPII/URL/
account/server IDをencodeせず、allowlist済みlocal logとだけ相関する。

### 6.4 status監視

pollはowned status endpointだけを使う。cadenceは2s, 3s, 5s, 8s, 13s, 21s, 30s上限に、注入乱数r∈[0,1]
の倍率`0.8 + 0.4r`（0未満clamp）を加える。server `Retry-After`の1〜300整数秒があれば次回delayの下限にする。
欠落/範囲外/HTTP-dateはcontract errorで自動retryしない。app focus/deep link/returnは
即時pollのtriggerにできるが、成功根拠ではない。429/503は継続、401はrefreshを1回だけ行い、失敗時は
再login導線へ。404は別account/期限/契約異常を区別せずlocal `transport_error`へ落とし、server
`needs_review`を捏造しない。

2分後はlocal watcherを`delayed`へ変えるが自動監視を続け、15分後は`monitoring_paused`にして止める。
server stateは不変。timeout後もattemptを消さず、手動「状態を再確認」で同じIDを照会する。

request deadlineはroot UX §28.1どおりGET=10秒、purchase/consent POST=20秒、auth exchange=30秒、
`shell.openExternal`=10秒。operationごとにin-flightは1本で、timeout時はAbortSignalとtimerを必ず解放する。

## 7. relay接続

`credited`時、次の条件がすべて真ならS39-6 timerをsingle-flightで即時wakeする。

- meetingが生存
- user desired processing modeがcloud
- availability reasonが`quota_exhausted`
- 現在session create/WS connect/ready waitがin-flightでない
- このcredited transitionでまだwakeしていない

条件外なら残高だけ更新し、relayを開始しない。wake後のsession 201、token取得、WS Upgradeだけでは復帰を
通知しない。current `meeting_id` + `session_generation`の`ready`だけが回復barrier。stale generationのreadyは
無視する。初回WS失敗はquota cadenceへ戻し、1秒接続断cadenceへ混ぜない。meeting終了/local変更/
terminal reasonならtimerとpoll-to-relay bridgeを解除する。

credited wakeと通常quota retryが参照してよいselectionは、発火時に`LanguageController` lock下で取得したcurrent
`cloudAttempt`だけである。timer作成時のclosure、current profile、preferred pair/mode、current catalogから再合成しない。
`cloudAttempt=null`ならquota refresh後もsession POSTは0件。attemptの
`{catalog,pair,mode,path,directionalCapabilityIds,activeEpoch}`を不可分にsnapshotし、single-flightの全HTTP/WS producerへ渡す。

catalog Aのattemptで会議中にprofile/current catalogだけがBへ更新されても、active selectionのauthorization barrierを
越えるまでは初回retry、credited wake、30→120秒retryの全てがAを使う。Header変更等でBのpending selectionが
required local publish、またはlocal not-requiredのphrase/capture境界を越え、controllerが`cloudAttempt=B`を原子的に
publishした後だけ全retryをBへ切り替える。barrier前B、barrier後Aへ戻る経路を作らない。
OpenAPI v0.3がactive contractの間はcatalog identityをattemptの`catalog`内で保持・検証するが、HTTP
`catalog_revision`は送信しない。T105-B2のOpenAPI v0.4がactive contractになった後だけ、HTTP DTOへ
attemptの`catalog.catalogRevision`を送り、manifest hashやcurrent revisionは追加送信しない。いずれのcontractでも
pair/mode/application IDを別stateから組み合わせず、profile/current catalog Bからattempt AのrevisionをBへ
差し替える再合成は0件とする。

## 8. UIレイアウトとcopy

詳細寸法・色token・全copyはroot UX正本 §§17–28を使う。engineで別copyを作らない。実装上の必須点:

- Header残高は`button`。signed-in時も`span`にしない
- 枯渇bannerは会議を覆わず、常時「残高を追加」CTAを持つ
- sheetは右から重なり、route/page遷移でcockpitをunmountしない
- 上から、状態要約、残高、現在レーン、pack card、法的注意、購入状態、履歴/問い合わせ
- 「チャージ完了」は`credited`後だけ。「クラウド復帰」はcurrent WS `ready`後だけ
- relay readyの固定copyは`クラウド処理に復帰しました。次の発話からクラウドで処理します。`とし、transitionにつき1回だけ通知する
- return pageは「決済画面から戻りました。クレジットの反映状況はアプリでご確認ください。」。未検証の完了断言禁止
- Commercialの事実copyに「APIキーが必要」を出さない。edition-neutralな「クラウド利用準備」を使う
- Personal unsupported説明はCTA隣接、操作直後に1回読み上げ、focusを説明へ奪わない
- PriceCardは両editionでDOM/section順を共通にするが、Personalではcard先頭と最終action直前に
  `参考表示。Personal版ではこのチャージを実行しません。`を常時表示し、押下前からaccessible descriptionへ含める。
  Commercial風の価格/Checkout actionを押下後だけ訂正しない
- Personal snapshotは`personal_direct_billing/balance=not_applicable`で、0円を入れない。shared
  `personal-billing-presentation.json`にschema version/catalog version/hash/generated_at/90日期限/
  `reference_only=true`を持たせ、期限切れはbuildをfailさせる。runtime server fetchは禁止
- 法務linkはtyped `openLegalDocument(kind,version)`だけ。Commercialはserver legal origin、Personalは
  fixture version/hashをmainで検証し、renderer arbitrary hrefを使わない

金額と日時はrenderer shared formatterだけで生成する。視覚金額は
`Intl.NumberFormat(currentUiLocale,{style:'currency',currency:'JPY',currencyDisplay:'narrowSymbol',maximumFractionDigits:0})`、
accessible金額は同条件の`currencyDisplay:'name'`を使い、手書き`¥`連結を金額authorityまたはscreen-reader textへ使わない。
mainから受けたRFC3339 instantは
`Intl.DateTimeFormat(currentUiLocale,{dateStyle:'medium',timeStyle:'medium'})`で端末timezoneへformatし、
日時詳細はtimezoneを含む別の`Intl.DateTimeFormat(...,{timeZoneName:'short'})`で生成する。固定
`YYYY/MM/DD HH:mm:ss`、ISO raw、main側でformat済みの日時を利用者画面へ出さない。残高最終確認、catalog期限、
Checkout期限、支払・credit反映時刻の全てに同じformatterを使う。

Settingsから開く場合も同時に存在するmodal dialogは1つだけにする。`SettingsModal`の上へ
`AccountBillingSurface`をnested modalとして積まない。Appのshared surface coordinatorがSettingsの未保存draft、
scroll位置、focus originをmemoryに保持してSettingsを一時suspend/DOMから外し、その後に料金sheetを開く。
sheetを閉じたらSettingsを同じdraft/scrollで復元し、設定内`料金と利用状況`buttonへfocusする。復元対象がない、
または起点buttonが状態変化でDOMから消えた場合は、Headerの常設`料金と利用状況`button、次にcockpit main headingの順で
focus fallbackする。Header/banner起点でも同じfallback順を使う。料金sheet表示中はcockpitとsuspend元を`inert`にし、
Settingsとsheetのfocus trapを同時に動かさない。Settingsの保存、cancel、meeting state、purchase watcherをsheet open/closeへ
結び付けない。

WCAG 2.2 AAの受入を次で固定する。

- 320 CSS px幅（1280 CSS px viewportの400% zoom相当）でsheetを1 columnへreflowし、page/dialogに二方向scrollを
  作らない。法務文、状態、error、CTAを省略せず、sticky CTAは未読本文とkeyboard focusを覆わない
- 全keyboard targetへlight/dark両themeで明瞭な`:focus-visible`を出し、sheet edge、sticky header/footer、
  scroll containerでfocus indicatorまたはcontrolを隠さない。既存の`outline:none`だけでfocusを消さない
- pointer targetは原則macOS標準の28×28 CSS px以上、最低でも24×24 CSS pxまたは同等のtarget spacingを満たす。
  inline link等の例外を使う場合は対象と根拠をtest fixtureへ明記する

## 9. TDD順序

新規テストを先に追加してredを確認する。S38-4/T103で明示的に置換したT98 URL-only response、旧account DOM、
旧copyの期待は、新spec IDをテスト名/コメントへ残したうえで更新してよい。攻撃・冪等・秘密分離・会議継続の
既存ケースを削除/弱体化してはならない。それ以外の既存期待変更が必要なら実装せず齟齬報告する。

### Phase A: pure reducer/copy/formatter

`tests/billingSurface.test.ts`:

1. 全状態/event表と未知event fail-closed
2. invalid quotaが0表示にならない
3. Personal `not_applicable`が0円表示にならない
4. 90/20/10/5/nullのmode別警告
5. creditedとrelay ready、server needs_reviewとlocal monitoring_pausedが別状態
6. SURFACE_CLOSEDとPURCHASE_RETURN_OBSERVEDが別eventで、いずれもserver stateを変えない
7. 2分delayed/15分pausedからmanual recheckしても同じattempt
8. server code全件が固定copyへ写像されraw detailが漏れない
9. `ja-JP` / `en-US` / `ar-EG`（RTL）で通貨とRFC3339 instantをshared `Intl` formatterから生成。
   視覚金額はnarrow symbol、accessible金額はcurrency name、端末timezoneを表示し、固定`YYYY/MM/DD`、ISO raw、
   手書き`¥`連結0。期限/最終確認/支払/credit時刻とstale表示も同じformatter
10. `PurchaseActionPresentation`はclosed unionで、PersonalへCommercial label/amount、Commercialへ
    Personal説明を代入できないcompile-time fixture

### Phase B: shared presentationとPersonal

`tests/billingSurface.test.tsx`または現行test harness:

T104と同じVitest projectsを使い、`tests/**/*.test.ts`はnode、`tests/**/*.test.tsx`はjsdomで収集する。
`npm test`のcollectionで`billingSurface.test.tsx`またはrenderer jsdom projectが0件なら成功扱いにしない。

1. Header/banner/settingsの3導線が同一surfaceを開く
2. sheet open/closeでmeeting/listening/languages/transcript不変
3. 同じfixtureでPersonal/Commercial DOM/accessibility tree一致。許容差はedition marker、請求主体/balance等のtruthful data、
   本節の最終action visible label/accessible description/resultだけ
4. Personal final CTAでshell/network/Commercial IPCが0回
5. Personalは押下前から参考表示1、visible label=`Personal版の請求方法を確認`、accessible name=
   `Personal版の請求方法を確認。自動通訳くん内のチャージは実行されません`。押下後unsupported copyと`aria-live`が1回
6. keyboard open、focus trap、Escape、起点focus return
7. statusが色だけに依存しない、200% zoomでCTA/説明が欠けない
8. 10分/枯渇OS通知各1回、5分はbanner更新だけ。通知clickで同じsheetを開く
9. 通知権限拒否でもin-appだけで購入確認まで完結
10. Personal fixtureのschema/hash/90日期限/reference copyと期限切れbuild failure
11. Settings起点はSettingsとsheetの同時modal 0、未保存draft/scrollを保持し、close後に同じSettings buttonへfocus。
    Header/banner起点とcreditedでbannerが消えた場合はHeader button→main headingのfallback順
12. 320 CSS pxと200% zoomで二方向scroll、欠落copy、stickyによるfocus/control遮蔽が各0。
    light/darkで全keyboard targetの`:focus-visible`と24×24 target/spacingをgeometry + screenshot検証
13. loading/empty/offline/error/restart/recovery/creditedの各fixtureでdialog name、status/error association、
    keyboard順、live通知dedupeが同一で、閉じてもwatcher/meetingは継続
14. Vitest collection結果に`billingSurface.test.tsx`が必ず含まれ、jsdom projectで実行される。
    `.test.ts`のreducer/main testはnode environmentのままである
15. Commercial visible label=`{Intl visualAmount}チャージ — Stripeを開く`、accessible nameは
    currency nameの金額、外部browser、会議継続を含む。Personal DOMへ`Stripeを開く`と金額action 0
16. `ja-JP` / `en-US` / `ar-EG`、timezone=`Asia/Tokyo`の同一instant/amount fixtureで、各localeの
    `Intl.NumberFormat` / `Intl.DateTimeFormat`出力と一致し、RTLでも通貨・日時・timezoneのaccessible順を失わない

### Phase C: Commercial purchase coordinator

`tests/billingPurchase.test.ts`:

1. ETagをIf-Matchへ送り、412で再確認
2. confirm二重押下が1 intent/1 key/1 browser open
3. POST response lossはsame key+元snapshotで再POSTしattempt IDを回収
4. expired後のsame-key replayはowned GETを先に行いbrowser open 0回
5. restart/既存key回収はbrowser open 0回、明示REOPEN後のowned GET合格で1回
6. browser起動失敗も同じattempt/keyで回収
7. renderer reload/app restartでactive attemptを再開
8. deep link/focus/success/cancel returnだけではcreditedにならない
9. webhook遅延中はprocessing、status credited後だけ成功
10. credited後に時計を進めてもpoll/delayed/paused/timer発火0
11. 15分timeout後もserver state不変、manual recheckが同じattemptを使いnew key禁止
12. HMAC account binding、3account上限、account切替でattemptを漏らさない
13. URLのscheme/userinfo/port/subdomain/redirect変異を全拒否（path/lengthは独自制限しない）
14. legal 4 kindのHTTPS/legal-origin/version検証、renderer arbitrary href 0件
15. local/server support referenceの非PII・安定性・欠落schema拒否
16. GET/POST/auth/shell deadline、±20% jitter、Retry-After 1/300/範囲外
17. renderer DTOにJWT/key/checkout URL/provider payloadがない

### Phase D: relay bridge

`tests/billingPurchase.test.ts` + `tests/relay.test.ts`:

1. credited transitionでquota refreshとwakeが各1回
2. duplicate credited/status pollでwakeが増えない
3. meetingなし/local希望/non-quota reasonではwakeしない
4. session 201ではavailability/復帰通知が変わらない
5. current WS readyでだけ回復、通知1回
6. stale generation readyを無視
7. 初回WS失敗は30→120秒quota cadenceへ戻る
8. meeting終了/forbidden/frozen/retry不可4403で停止
9. zhを含む現在言語pairを維持
10. 同時通訳はidleのまま
11. credited wakeはcontroller lock下current `cloudAttempt`を1回だけsnapshotし、nullならquota refresh後もPOST 0
12. attempt A中にprofile/current catalogをBへ保存しても、初回/credited/30→120秒retryの内部snapshot
    `{catalog,pair,mode,directionalCapabilityIds,activeEpoch}`は全てA。OpenAPI v0.3ではHTTP `catalog_revision`送信0、
    T105-B2/OpenAPI v0.4がactive後はHTTP `catalog_revision`もA。directional capability ID/hashを
    HTTPへ追加送信せず、currentからの再合成0
13. A→B active変更はauthorization barrier前のwake/retryがA、barrier後がB。barrier前B使用、barrier後A復活、
    tuple混成、stale callbackによる巻戻り各0
14. OpenAPI v0.3 consumer contractではHTTP `catalog_revision`送信0。T105-B2/OpenAPI v0.4がactive後だけ
    `cloudAttempt.catalog.catalogRevision`を送る。両contractでmanifest hash/current revision送信0、
    `cloudAttempt=null`時request builder呼出し0

### Phase E: build/parity/E2E

1. Personal bundleにCommercial main/renderer module、commercial marker、billing IPC callが0
2. Commercial bundleにPersonal BYOK markerなし
3. Commercial mainは`openaiApiKey` settings patchを拒否し、relay未設定/障害時もprovider-directを生成しない
4. normalized同一fixtureのDOM/a11y/screenshot差はedition marker、請求主体/balance等のtruthful data、
   §4の最終action visible label/accessible description/resultだけ。実buildのtruthful data差は別artifact化
5. 外部browser中も継続PCM注入で議事録が増え、language/meeting IDが不変
6. 402注入→checkout→webhook delay→credited→WS ready→cloud復帰
7. checkout cancel、browser閉鎖、app再起動、offline/onlineを各1経路

Phase EのDOM/AX/visual比較はT104と同じ`tests/e2e/sharedUiParity.e2e.ts`を使う。shared runner全体は
`npm run test:e2e:ui-parity`、billing suiteの安定aliasは`npm run test:e2e:billing-parity`とする。
`JIDO_E2E=1 && NODE_ENV=test && !app.isPackaged`の三条件でだけ読取専用normalized fixtureを注入し、
production/package buildでfixture envを検出したら起動を失敗させる。desktop `1440x900`、reflow `320x900`、
200% zoom相当`720x450`、device scale factor 1、locale `ja-JP`、light/dark、reduced motion、animation/caret停止を
固定する。formatter/parity caseは同じamount/RFC3339 instant/timezone=`Asia/Tokyo`を使い、`ja-JP`、`en-US`、
RTL `ar-EG`でも実行する。Header/banner/Settings各入口とloading/empty/offline/error/restart/recovery/creditedを比較し、DOM、
Playwright accessibility snapshot、PNG pixel diff（許容0.1%、差分画像必須）を
`test-results/billing-parity/{locale}/{personal,commercial,diff}/`へ保存する。edition marker、請求主体/balance等の
truthful data、§4の最終action visible label/accessible description/result以外の差を許さない。固定日付、ISO raw、
timezone欠落、RTLでのaccessible順序崩れをfailする。Playwright accessibility snapshotをmacOS VoiceOver実機検証の
代替にはしない。

## 10. 禁止事項

- capture/AudioJournal/ingest変更
- silent no-op、fake残高、fake購入成功
- PersonalからCommercial IPC/network/shellを呼ぶこと
- rendererへのtoken/key/checkout URL/provider error露出
- success/return page、deep link、browser closeを決済完了根拠にすること
- `credited`またはsession 201をrelay readyと同一視すること
- T102の`reduceRelayAvailability`意味変更、quotaへ1秒cadence流用
- status timeout/404/cancelでserverのlate creditを否定すること
- 料金文字列や状態copyをedition別componentへ複製すること
- `git add -A` / `git add .`、commit(共有worktree。PM受入までworking tree保持)

## 11. 完了判定

実装者のlocal DoD:

```text
npm test
npm run typecheck
npm run build:personal
npm run build:commercial
npm run preflight:dist -- --edition=personal
npm run preflight:dist -- --edition=commercial
npm run check:docs
```

加えてserver T-68 provider contractとengine consumer contractを同じOpenAPI v0.3 fixtureで緑にする。
PM受入はWS断/402注入Electron E2E、Personal/Commercial screenshot+a11y parity、staging実購入で
`attempt → credited → quota増加 → current WS ready`を観測し、30〜150秒以内の復帰、議事録継続、
言語維持、通知各1回、同時通訳idleを確認して完了する。

## 12. 実装完了報告の必須項目

- 変更ファイル一覧
- red確認した新規ケース名と、最終テスト件数
- Personal/Commercial parity差分一覧(許容差だけ)
- attemptの永続化/期限/idempotency/URL検証結果
- `credited`からcurrent WS `ready`までの実測イベント列
- local command結果、provider/consumer contract結果
- 残課題(PM E2E/stagingが未実施なら明記)
