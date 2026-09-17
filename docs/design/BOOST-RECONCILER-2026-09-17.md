---
id: engine/boost-reconciler
type: design
status: active
tags: [ui, billing, ipc, stt, translate, minutes, simul]
updated: 2026-09-17
---

# Boost / クラウド処理の調停型状態機械(facts → derive → reconcile)

> **役割**: root の [Local / Boost 状態モデル](../../../docs/product/PROCESSING-MODE-STATE-MODEL.md)(意味と不変条件の正本)を、
> engine main で**事実の集合から合法状態を導出し、あるべき効果と実際の差分だけを一つのループが埋める**形で実装する設計。
> 現行の命令的遷移(各 IPC 経路が状態を計算して公開する)を置き換える。
> **更新条件**: 事実の軸、導出規則、効果の種類、不変条件、検査方法を変えるとき。
> **状態**: active(2026-09-17)。§9 の検査が全部通り、旧経路(owner・保留 queue・意図世代・遷移純関数)を削除済み。SPECS の S32-4(v11)/S43-2(廃止)/S42-3(v2)/S66-4(v2) が本書を参照する。
> 機械検査: `node scripts/design-check.mjs docs/design/BOOST-RECONCILER-2026-09-17.md`(図の到達性・出口・実体名・要件↔テスト対応)。

## 0. 一文で

Boost の表示と provider の切替は、**利用者の意図 × 観測した事実**の純関数で決まり、
「確認中・起動中・停止中・保留」は独立した状態ではなく「あるべき状態と実際の差分がまだ残っている」ことの投影である。
差分は事実が変わるたびに一つの調停ループが埋めるので、経路ごとに終端を書く必要がなく、AP-93/94 の型(公開した側が終端を持たない)は構造的に起きない。

## 1. なぜ作り直すか(前提。消えたら再検討する)

- 2026-09-16 の監査で、同じ事実を運ぶ箱が 10 個、世代番号が 5 系統あり、13 件の不具合は全部「箱同士の不一致」だった([root 監査](../../../docs/audits/STATE-MACHINE-AUDIT-2026-09-16.md))。
- root 状態モデル §10 は「事実 event を owner へ渡し、owner が snapshot と許可 effect を不可分に更新する」と定めているが、現行 `BillingRuntime` は IPC 経路ごとに次状態を計算して `publishProcessingState` している。owner は reducer ではなく「公開の門番」になっている。
- [収束診断 §5.1 A/D](../../../docs/audits/CONVERGENCE-DIAGNOSIS-2026-09-05.md)(単一 runtime state owner+派生投影、FSM の閉じた union 強制)は設計だけがあり、Boost 軸の実装が未着手だった。

## 2. 責務と境界(データフロー)

```mermaid
flowchart LR
  subgraph facts[事実の所有者(port)]
    M[MeetingRuntime<br/>lifecycle / scope]
    E[Entry source<br/>Personal: cloudHealth+credential<br/>Commercial: edition.resolveBoostEntry]
    S[Session source<br/>Personal: provider apply<br/>Commercial: relay coordinator]
    L[ListenPipeline<br/>lane snapshot / providerMode]
    K[SpeakController<br/>phase / simultaneous runtime]
    A[Account authority<br/>Commercial epoch / loss]
  end
  U[利用者 command<br/>boostPressed / boostConfirmed / localPressed] --> O
  M --> O; E --> O; S --> O; L --> O; K --> O; A --> O
  O[BoostReconciler<br/>intent + facts → derive → diff] -->|publish 1 snapshot| R[renderer<br/>processingPresentation]
  O -->|effects(idempotent)| P[Effect ports<br/>applyProviderMode / resolveEntry / session start-stop / cleanup]
  P -->|完了は事実として戻る| O
```

- **事実は port が所有し、reconciler は最新値を保持するだけ**(SSOT: 事実の正本は port、導出状態の正本は reconciler の公開 snapshot、それ以外に状態を持たない)。
- **renderer は snapshot と単一 selector(`processingPresentation`)だけを読む**(CORE-7)。既存の `MeetingProcessingState` union を出力契約として維持し、renderer を変えない。
- **効果は冪等で、完了を事実として報告する**。効果の途中経過を状態にしない。
- **fence は 1 つ**: session の epoch(`reportSession`)。会議 generation は scope として事実に載るだけで、破棄の判定には使わない。

## 3. 型(ER)

```mermaid
erDiagram
  BoostIntent ||--o| AdmissionProof : "admitted のとき保持"
  BoostFacts ||--|| MeetingScope : "scope"
  BoostFacts ||--|| BoostEntry : "entry(正規化済み入場証拠)"
  BoostFacts ||--|| CloudSessionFact : "session"
  BoostFacts ||--|| CoreLaneSnapshot : "lanes"
  BoostFacts ||--|| CleanupFact : "cleanup"
  BoostReconciler ||--|| BoostIntent : "現在の意図"
  BoostReconciler ||--|| BoostFacts : "最新の事実"
  BoostReconciler ||--|| MeetingProcessingState : "導出して公開"
  BoostReconciler }o--|| BoostEffect : "差分から発行(in-flight を1つずつ)"
```

| 型 | 正本 | 値 |
|---|---|---|
| `BoostIntent` | `src/main/boost/types.ts` | `none` / `requested{intentId, confirmed}` / `admitted{intentId, proof}` / `revoked{intentId, cause}` |
| `BoostFacts` | 同 | `scope`, `meeting: idle/active/ending`, `entry: BoostEntry`, `entryResolving: boolean`, `session: CloudSessionFact`, `lanes`, `providerMode`, `speakIdle`, `simultaneous`, `cleanup: CleanupFact`, `accountEpoch` |
| `CloudSessionFact` | 同 | `absent` / `starting{epoch}` / `ready{epoch}` / `failed{epoch, reason, retry: automatic/none}` |
| `CleanupFact` | 同 | `idle` / `running` / `retry_required` |
| `BoostEffect` | 同 | `resolve_entry` / `apply_provider{mode}` / `start_session` / `stop_session` / `run_cleanup{cause}` |
| `MeetingProcessingState` | `src/shared/processingState.ts`(既存) | root §5 の合法状態 |

## 4. 導出(純関数 `deriveProcessingState(intent, facts)`)

root §6 の正規化表をそのまま関数にする。入力の直積は大きいが、出力は 7 種類の合法状態に閉じる。

```mermaid
stateDiagram-v2
  [*] --> local
  local --> boost_admitting : intent=requested ∧ (entry=checking ∨ 未確認)
  boost_admitting --> local : entry≠ready ∨ 利用者が取消
  boost_admitting --> boost_ready : intent=admitted ∧ meeting=idle
  boost_admitting --> boost_starting : intent=admitted ∧ meeting=active ∧ session≠ready
  boost_ready --> boost_starting : meeting→active(fresh entry で再確認)
  boost_ready --> boost_degraded : entry が ready→非ready(idle 縮退)
  boost_degraded --> boost_ready : entry が ready へ戻る ∧ meeting=idle
  boost_starting --> boost_active : session=ready ∧ 必須 lane が cloud
  boost_starting --> boost_degraded : session=failed
  boost_active --> boost_degraded : session=failed ∨ lane が cloud でない
  boost_degraded --> boost_starting : session=ready へ戻る ∧ meeting=active
  boost_ready --> boost_leaving : intent=revoked
  boost_starting --> boost_leaving : intent=revoked
  boost_active --> boost_leaving : intent=revoked
  boost_degraded --> boost_leaving : intent=revoked
  boost_leaving --> boost_leaving : cleanup=retry_required(再試行可)
  boost_leaving --> local : cleanup=idle(完了)→ intent=none
```

導出規則(優先順。上から最初に当たった行):

| # | 条件 | 出力 |
|---|---|---|
| D1 | intent=revoked | `boost_leaving{cause, cleanup: facts.cleanup==='retry_required' ? 'retry_required' : 'pending'}` |
| D2 | intent=none | `local{entry: facts.entry, meeting}` |
| D3 | intent=requested ∧ entry=ready ∧ 未確認 | `boost_admitting{stage: awaiting_confirmation}` |
| D4 | intent=requested | `boost_admitting{stage: checking}`(entry が非 ready なら §5 の効果が local へ戻す) |
| D5 | intent=admitted ∧ meeting=idle ∧ entry=ready | `boost_ready{proof}` |
| D6 | intent=admitted ∧ meeting=idle ∧ entry≠ready | `boost_degraded{meeting: idle, reason←entry, recovery}` |
| D7 | intent=admitted ∧ meeting=active ∧ session=ready ∧ coreLanesCloud(lanes) | `boost_active{lanes}` |
| D8 | intent=admitted ∧ meeting=active ∧ session=failed | `boost_degraded{reason←session.reason, recovery←session.retry}` |
| D9 | intent=admitted ∧ meeting=active(session=absent/starting、または lane 未確立) | `boost_starting` |
| D10 | intent=admitted ∧ meeting=ending | `boost_leaving{cause: meeting_ended}`(D1 と同じ形。meeting_ended は intent を revoked にする command でもある) |

recovery の導出: `session.retry==='automatic'` → `automatic_bounded`、`none` → `after_user_action`、entry 由来(idle)は理由表(quota/consent → after_user_action、blocked → none、他 → automatic_bounded)。**一度導出した recovery を別経路が緩めることは起きない**(導出は毎回同じ事実から計算する)。

## 5. 調停(あるべき効果 = f(導出状態, 事実))

| 導出状態 | あるべき事実 | 差分があれば発行する効果 | 冪等性 |
|---|---|---|---|
| `local` | providerMode=local ∧ entry が checking なら解決中 | `apply_provider{local}`(speakIdle のときだけ)/ `resolve_entry` | in-flight 中は再発行しない |
| `boost_admitting` | entry が確定 | `resolve_entry` | 同 |
| `boost_ready` | providerMode=local(会議前に cloud provider を起こさない) | `apply_provider{local}` | 同 |
| `boost_starting` | providerMode=cloud ∧ session=ready | `apply_provider{cloud}`(speakIdle)→ `start_session` | session は epoch で識別 |
| `boost_active` | 変化なし | なし | — |
| `boost_degraded` | recovery=automatic なら再試行は port(relay timer / cloudHealth)が持つ。ここでは providerMode=local へ | `apply_provider{local}` | 同 |
| `boost_leaving` | cleanup 完了 ∧ providerMode=local ∧ session=absent | `run_cleanup{cause}`(route/simultaneous/cloud session を含む) | cleanup=running 中は再発行しない。失敗は `retry_required` 事実になる |

調停は次の契機で必ず走る: command 受理、事実の更新、効果の完了/失敗。**効果の完了は「事実の更新」としてしか戻らない**ので、完了忘れ(AP-93 の型)は起きない。

## 6. 主要な流れ(sequence)

### 6.1 Personal: 会議中に Boost ON → 稼働 → OFF

```mermaid
sequenceDiagram
  participant U as renderer
  participant O as BoostReconciler
  participant E as Entry source
  participant P as Provider port
  participant L as ListenPipeline
  U->>O: boostPressed()
  O->>O: intent=requested → derive=boost_admitting → publish
  O->>E: resolve_entry
  E-->>O: fact entry=ready
  O->>O: derive=boost_admitting(awaiting_confirmation) → publish
  U->>O: boostConfirmed()
  O->>O: intent=admitted → derive=boost_starting → publish
  O->>P: apply_provider{cloud}(speakIdle)
  P-->>O: fact providerMode=cloud
  O->>P: start_session(epoch e)
  P-->>O: fact session=starting(cloudCoreReady が偽なら。AP-97: 一回きりの判定にしない)
  L-->>P: onCoreLanesChanged(sttReady / 議事録 LLM が変わるたび)
  P-->>O: fact session=ready(cloudCoreReady が真)/ settle 超過で failed{provider_unavailable}
  L-->>O: fact lanes=cloud
  O->>O: derive=boost_active → publish(release held effects)
  U->>O: localPressed()
  O->>O: intent=revoked → derive=boost_leaving → publish
  O->>P: run_cleanup{user}
  P-->>O: fact cleanup=idle, providerMode=local
  O->>O: intent=none → derive=local → publish
  O->>E: resolve_entry(entry を最新へ)
```

### 6.2 会議停止(AP-93 の再現条件)

```mermaid
sequenceDiagram
  participant A as AudioRuntime(stop)
  participant O as BoostReconciler
  participant P as Provider port
  participant E as Entry source
  A->>O: meetingEnded(generation+1)
  O->>O: intent=revoked(meeting_ended) → derive=boost_leaving → publish
  O->>P: run_cleanup{meeting_ended}
  P-->>O: fact cleanup=idle
  O->>O: intent=none, entry=checking → derive=local(checking) → publish
  O->>E: resolve_entry(差分: entry 未確定)
  E-->>O: fact entry=ready
  O->>O: derive=local(ready) → publish(ボタンは押せる)
```

### 6.3 設定保存中の cloud health 再評価(AP-94 #1 の再現条件)

```mermaid
sequenceDiagram
  participant S as SETTINGS_SET
  participant H as cloudHealth
  participant O as BoostReconciler
  S->>H: refresh()
  H-->>O: fact entry=checking, entryResolving=true
  O->>O: intent=admitted, meeting=active, session=ready → derive=boost_active(不変) → 効果なし
  H-->>O: fact entry=ready
  O->>O: derive=boost_active(不変)
```

### 6.4 停止時の cleanup 失敗 → 再試行(AP-94 #4)

```mermaid
sequenceDiagram
  participant A as AudioRuntime(stop)
  participant O as BoostReconciler
  participant P as Provider port
  participant U as renderer
  A->>O: meetingEnded
  O->>P: run_cleanup{meeting_ended}
  P-->>O: fact cleanup=retry_required
  O->>O: derive=boost_leaving(retry_required) → publish(ボタン「停止を再試行」)
  U->>O: localPressed()
  O->>O: intent=revoked のまま cleanup 要求を再発行
  O->>P: run_cleanup{meeting_ended}
  P-->>O: fact cleanup=idle
  O->>O: intent=none → local
```

### 6.5 Commercial: relay の ready / 断 / 再入場

```mermaid
sequenceDiagram
  participant R as relay coordinator
  participant O as BoostReconciler
  participant P as Provider port
  O->>R: start_session(epoch e)
  R-->>O: fact session=ready{e}
  O->>O: derive=boost_active
  R-->>O: fact session=failed{e, connection_failed, retry: automatic}
  O->>O: derive=boost_degraded(automatic_bounded) → publish
  O->>P: apply_provider{local}
  R-->>O: fact session=ready{e}(relay の timer が再入場)
  O->>O: derive=boost_starting → apply_provider{cloud} → lanes cloud → boost_active
```

## 7. 要件と不変条件(全部に検査 ID を付ける。検査の無い要件は書けない)

| ID | 要件(利用者から見える形) | 不変条件(機械で言える形) | 検査 |
|---|---|---|---|
| R1 | 操作不能な表示(busy)は、事実が落ち着けば必ず解ける | 事実が変化しない限り、`boostBusy` な状態から有限回の調停で非 busy に到達する。効果が全部完了した後に busy が残らない | `boostReconciler.property.test.ts` I1 |
| R2 | 表示のモードと実際の provider は一致する | derive 後、`kind ∈ {boost_active}` ⇒ providerMode=cloud、`kind=local` ∧ 効果完了 ⇒ providerMode=local | property I2 |
| R3 | 意図と入場なしに cloud の効果は出ない(金銭・privacy) | `apply_provider{cloud}` と `start_session` は intent=admitted のときだけ発行される | property I3 + `boostReconciler.derive.test.ts` 禁止行 |
| R4 | 会議停止・明示 OFF・認可失効のあと、遅れて届く事実は状態を動かさない | session の事実は epoch で識別して古い attempt を捨てる。他の遅延完了は導出が事実から毎回計算するので、意図が無ければ local へ収束する(世代 fence は変異選別で冗長と判明し削除) | `tests/boost/property.test.ts` R4 |
| R5 | Boost を選んだまま会議を止めても、次の会議は端末内で始まり、ボタンは押せる | meetingEnded 後の定常状態は `local` かつ entry≠checking | scenario B3 |
| R6 | 会議中に設定を保存しても Boost は縮退しない | entry=checking への遷移は `boost_active` を変えない | scenario B4 |
| R7 | 待機中に Boost を選び、到達性が落ちて戻ったら `boost_ready` に戻る | D6→D5 | scenario B6 |
| R8 | 停止の後始末に失敗したら「停止を再試行」で完了できる | `boost_leaving(retry_required)` から localPressed で `local` へ | scenario B7 |
| R9 | Boost 投入中に停止した次の会議で翻訳・議事録が出る | 効果 `apply_provider{cloud}` の hold は会議 generation を跨がない | scenario B8(ListenPipeline) |
| R10 | Keychain 再試行の直後に Boost ready になる | entry source の再解決は blocked 解除で必ず走る | scenario B5 |
| R11 | 同時通訳は Boost 復旧で勝手に ON にならない | derive は `simultaneous` を事実から写すだけで、`on` を作らない | derive test |
| R12 | recovery(自動/利用者操作/なし)は事実から毎回同じに決まり、別経路が緩めない | 同じ facts → 同じ recovery(純関数) | derive test |
| R13 | 縮退・停止の理由は落とさず一意に表示する | reason は entry/session の閉じた集合から写像 | derive test(表) |
| R14 | Personal と Commercial は同じ状態機械を通る | edition 差は Entry/Session port の実装だけ(reconciler に `relay` 分岐が無い) | design-check(`relay` を reconciler で参照しない)+ 両 port の fake で同じ property |
| R15 | 旧経路と同じ利用者操作列で、旧実装が正しかった箇所は同じ状態を返す | 差分は AP-93/94 で「旧が誤り」と記録した 6 条件だけ | `boostReconciler.differential.test.ts` |

## 8. 失敗と回復・観測・安全

| 失敗 | 事実としての表現 | 導出 | 回復 |
|---|---|---|---|
| entry 解決の失敗(probe/HTTP) | `entry=unavailable{reason, retry}` | `local` または idle `boost_degraded` | port の再解決(bounded)。利用者の再押下は `resolve_entry` を再発行 |
| provider 切替の失敗 | `providerMode` が変わらず、効果失敗の事実 | 差分が残る → 次の契機で再発行(回数上限は port) | `boost_starting` は session=failed{retry:none} を port が返せば `boost_degraded(after_user_action)` |
| session 断(relay) | `session=failed{retry}` | `boost_degraded` | relay の timer / recovered → `session=ready` → `boost_starting` → `boost_active` |
| session 確立の遅れ(Personal: STT 自動復帰中・OpenAI probe の一時失敗) | `session=starting` のまま lane 事実を待つ(settle 20s、議事録 lane は 1 回引き直す) | `boost_starting`(busy) | lane が揃えば `ready`。超過は `failed{provider_unavailable, retry:none}` → 利用者の「再接続」(`boostPressed`)が failed session を捨てて引き直す(AP-97) |
| cleanup 失敗 | `cleanup=retry_required` | `boost_leaving(retry_required)` | `localPressed` が `run_cleanup` を再発行 |
| 認可失効(Commercial) | `accountEpoch` 変化 → intent=revoked{authority_lost} | `boost_leaving` | account cleanup 完了の事実で `local` |
| 稼働中の lane 喪失(片チャンネル STT 断・議事録 LLM の差し替え) | pull の事実 `lanes` が変わる。`onCoreLanesChanged` → `kick('lanes')` で必ず調停が走る(AP-98) | `boost_starting`(必須 lane 未確立) | listen の自動再試行で lane が戻れば `boost_active`。戻らなければ `armLaneCommitDeadline` が session を引き直し、settle/期限へ渡す |

- **観測**: reconciler は `{command|fact, before, after, effects}` を 1 行ずつジャーナルへ出す(既存 `lifecycleJournal` の kind を 1 つ追加)。状態の履歴が常に読める。
- **安全(CORE-6 / root §7 許可 effect)**: cloud 音声・課金・予約は `boost_active`(または cloud lane を持つ `boost_degraded`)で、対象 lane が cloud のときだけ。reconciler は `apply_provider{cloud}` を intent=admitted 以外で発行しない(R3)。金銭の保存則は server 側(予約・ACK)がそのまま持つ。

## 9. 検査計画(全部を機械で)

| 種類 | 何を証明するか | ファイル |
|---|---|---|
| 表駆動 | root §6 の全行 + §9 の禁止組合せが derive で出ない | `tests/boost/derive.test.ts` |
| property | 任意の command・事実列(乱数 2,000 本以上)で R1〜R4・R11・R12 が成立。fake port は Personal / Commercial の 2 種 | `tests/boost/property.test.ts` |
| scenario | B3/B4/B5/B6/B7/B8 を新機械で(既存 `tests/scenario/*` を新実装へ向ける) | `tests/scenario/*` |
| 網羅探索(明示状態モデル検査) | 各状態から command 全種・外部の事実 全種・飛行中効果の全 outcome を**全部**枝分かれさせ(乱数でなく列挙)、O1 busy 終端・O2 表示=provider・O3 admission なしの cloud 効果・O4 recovery none の限定・O5 command+効果完了だけで local へ戻れる・O6 意図対応を全状態で検査。depth 4 は回帰(`tests/boost/explore.test.ts`)、depth 6 は CLI(`npm run explore:boost`)。機械で答えられない「誰がこの事実を届けるか」は `questions.md` として AI 読解へ渡す(ハイブリッド。owner 2026-09-17) | `scripts/lib/boostExplorer.ts`、`scripts/boost-explore.ts` |
| 実行時の網羅探索 | **本物の ListenPipeline + 本物の BoostRuntime/調停器**を STT/LLM/翻訳だけ fake にして仮想時計で回し、command(会議開始/停止・クラウド ON/OFF・入場再確認)× 環境(STT 開始失敗/復帰・稼働中 session 断・LLM cloud/local/遅延/無し・到達性)× 時間(+1/5/25/70s)の全分岐を列挙する。port の**内側**(非同期な lane 確立・自動復帰・settle)を機械の対象に入れるための層。T1/T2 busy が settle を越えない・T3 active⇒cloud core・T4 会議フラグ一致・T5 hold は starting の外に残らない・T6 出口・T7 recovery・T8 停止中 local | `tests/boost/exploreRuntime.test.ts`(depth 3 を回帰。`JIDO_EXPLORE_RUNTIME_DEPTH` で深く) |
| 書き手カタログ(静的) | src/main の事実・command の呼び出し全部(file:line・リテラル・非同期文脈)を列挙し、探索 catalog が実装の結果集合を覆っているかを照合(AP-97 の型=fake が実 port を覆わない、を機械で塞ぐ) | `scripts/boost-port-catalog.ts` |
| 差分 | 同じ操作列を旧 BillingRuntime と新 reconciler に流し、状態列の差を分類。許容差 = AP-93/94 で記録した 6 条件 | `tests/boost/differential.test.ts` |
| 変異 | 導出規則・調停規則を 1 つずつ壊し、上記のどれかが落ちる。落ちない変異は規則が不要か検査が無意味 | `scripts/test-mutation-triage.mjs` |
| 設計図 | 状態図の到達性/出口、ER の実体名、要件↔検査 ID | `scripts/design-check.mjs` |

## 10. 移行と引き算

1. `src/main/boost/`(types / derive / reconcile / reconciler)を追加し、`BillingRuntime` の公開関数を reconciler への薄い委譲にする(IPC 契約・renderer は不変)。
2. 削除対象: `pendingProcessingMode`(差分調停で不要)、`meetingModeIntentGeneration` の bump 7 箇所(scope.generation に統一)、`directBoostReadyTransition`、`cloudReadyTransition`、`releaseAbandonedBoostTransaction`、`restoreDefaultProcessingMode` の leaving 組立、`onCloudAvailability` の分岐、`processingStateOwner` の `cloud_degraded`/`entry_resolved` 特例(owner は publish の門番でなくなる)。
3. 旧構造だけを固定するソース文字列の契約テストは、変異選別で「何も検出しない」と判定されたものから削除する。
4. root 状態モデル §10 に「実装形態: 事実→導出→調停(engine 本書)」の 1 行と、命名(kebab ↔ snake)の対応を追記する。

## 11. 単純になったことの判定

- 事実の箱: 10 → 1(`BoostFacts`)。世代番号: 5 → 1(`scope.generation`)。
- 状態を公開する箇所: 20 超 → 1(`reconciler.publish`)。
- 「まだ自分の結果か」の検査関数: 4 → 0(fence は `applyFact` の 1 箇所)。
- 新しい一時状態を足すとき書く場所: 導出表 1 行 + 調停表 1 行。終端は書かない。

## 12. 検証結果(2026-09-17)

| 検査 | 結果 |
|---|---|
| 表駆動(root §6 の 15 行、§9 の禁止組合せ 全直積 1,296 通り、理由/recovery の写像) | PASS(`tests/boost/derive.test.ts`) |
| property(Personal/Commercial 型 fake port、乱数 250 列 × 12 手 × 2 = 6,000 手、I1〜I3・R11・R12、fence、retry) | PASS(`tests/boost/property.test.ts`)。設計漏れ 2 件を実装前に検出: 生成時に調停が走らない / 外部依存待ちの busy の定義 |
| scenario(B3/B4/B5/B6/B7 を新機械で、B8 は実 ListenPipeline) | PASS(`tests/scenario/boostLifecycle.test.ts`, `listenProviderHold.test.ts`) |
| 差分(旧 BillingRuntime の fixture 60 列 × 10 手 = 600 観測と比較) | PASS。差 53 観測は 7 クラスに閉じ、全部に理由が付く: fixture の制約 3 / 設計で変えた意味 3 / 旧に合わせて直した 1(Personal の到達性→会議中 session 縮退、S32-2)。一致率 91% 以上を下限として固定(`tests/scenario/boostDifferential.test.ts`) |
| 変異選別(導出 6・正規化 2・効果 3・fence 1・後始末 1・listen 1 = 14 変異) | 12/14 検出。未検出 2 は「検査を足す(D7b)」「規則を削る(fence)」で解消(§12.1) |
| 設計図の機械検査 | `scripts/design-check.mjs`: 状態図の到達性・出口・local への収束、sequence の参加者、ER の実体(全型が `src/` に export)、要件 R1〜R15 ↔ 検査 ID、reconciler の edition 隔離 → 0 errors |

### 12.1 変異選別(`node scripts/test-mutation-triage.mjs`)

14 変異(導出 6・意図の正規化 2・効果 3・世代 fence 1・後始末 1・listen 1)× 候補テスト 10 ファイル。

- 12 変異は少なくとも 1 つのテストが検出した。検出の主力は property(4 テストが全変異のどれかを検出)と scenario。
- **検出されなかった 2 変異**とその扱い:
  - `D7b-minutes-partial-off`(議事録だけの部分縮退を落とす)= **検査が無かった**。表駆動に行を追加(`tests/boost/derive.test.ts` D7b)。
  - `F-fence-off`(事実の世代 fence を外す)= **規則が冗長だった**。遅れて届いた効果の完了は導出が事実から毎回計算するので状態を誤らせず、session は epoch で識別している。fence を削除し、R4 の不変条件は epoch と導出で担保する(property R4 は引き続き PASS)。
- 旧構造だけを固定していたソース文字列の契約テスト 15 本(`meetingProcessingMode.test.ts` の checking 終端・retry の cause・relay ready 拒否枝・C-2〜C-9 等)は、その機構ごと消えたので削除した。`processingState.test.ts` は投影だけを literal な状態で検査する 5 本に書き直し、遷移純関数は `tests/helpers/legacyProcessingTransitions.ts`(fixture 生成専用)へ移した。
- Boost 軸以外の候補(`boostAvailability` / `cloudCredentialTransition` / `headerPerformanceMode` の文言・監視・描画)はこの変異集合では検出ゼロだが、対象が別(投影文言・cloudHealth・renderer)なので削除対象にしない。

### 12.2 単純になったことの判定(実測)

| 指標 | 旧(master) | 新 |
|---|---|---|
| Boost 機械の本体行数 | BillingRuntime 1,198 行(状態機械+接続+課金) | `src/main/boost/` 637 行(型 109・導出 159・調停 369)+ BoostRuntime 425 行(port 接続)+ BillingRuntime 363 行(課金・relay 配線のみ) |
| 処理状態を公開する箇所 | 20 超(`publishProcessingState` 呼び出し) | 1(`reconciler.publish`) |
| 世代番号の bump | 5 系統・7 箇所 | 0(会議 generation は `meetingEnded(nextScope)` の引数 1 箇所) |
| 「まだ自分の結果か」の検査関数 | 4(`ownsBoostTransaction` / `boostIntentCanStart` / `boostIntentStillOwnsResult` / `authorizesCloudEffect`) | fence 1(`applyFact`)+ capability 1(`authorizesCloudEffect`、metered LLM 用) |
| 削除した機構 | — | `ProcessingStateOwner`、`pendingProcessingMode`、意図世代、`directBoostReadyTransition`、`releaseAbandonedBoostTransaction`、`waitForSpeakIdle`、`onCloudAvailability` の分岐、処理状態の遷移純関数群、`processingModeSave` |
| 新しい一時状態を足すときに書く場所 | 経路ごとの publish と終端 | 導出表 1 行 + 調停表 1 行 |
