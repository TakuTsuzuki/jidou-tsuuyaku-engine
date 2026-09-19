---
id: engine/audio-route-reconciler
type: design
status: active
tags: [audio, route, driver, simul, consecutive]
updated: 2026-09-18
---

# 既定入力経路の調停器と、仮想マイクを有界ミキサへ戻す設計

> **役割**: 「通訳していないときは実マイクが相手に届き、通訳しているときは AI 音声だけが相手に届く。
> どちらでもない状態になったら利用者にそう見える」——この一行を守るための**最小の機構**を決める。
> 既存の [境界分析 2026-09-17](AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md) が列挙した継ぎ目 A〜H のうち、
> **デバイス経路(A・B・E の一部)だけ**を調停器へ切り、他の 4 機械は据え置く。
> あわせて driver 側の排他 writer 所有権を撤去し、仮想マイクを純粋な有界ミキサへ戻す。
> **更新条件**: 図1〜図8 のいずれかの構造が変わるとき、または「設計の沈黙」が観測で埋まったとき。
> **読み方**: §0 の決定表だけで全体。図は可視化ではなく構造解析のためにある(正本規範 `~/agent-principles/AUDIT-CONVERGENCE.md`)。
> 図が一意に描けない箇所は **設計の沈黙**として番号を振ってある。そこは仮定をコードへ埋めず、観測で埋める。

## 0. 決定

> **実装済み**(2026-09-18)。`src/main/audioRoute/{model,port,index,runtime}.ts`。
> 受け入れは `tests/audioRouteGhost.test.ts`(ghost OS 27 シナリオ + 自己検査 4)で、旧 `AudioRouteManager` /
> `interpreterOn/Off` / `planInterpreterOn/Off` / `acquireDeviceOps` / `restoreDefaultInput` は削除した。

設計は Astra(gpt-6-astra)が起案し、実装側(Claude)がレビューした。両者の一致点を決定とする。

| # | 決定 | これを消すと壊れる利用者挙動 |
|---|---|---|
| D1 | アプリ内の既定入力変更は **Route 調停器だけ**が発行する | 通訳終了後に別経路が仮想マイクへ戻し、相手へ無音が届く |
| D2 | 復元 journal は「前の値のメモ」ではなく **未解消の復元責務**。仮想マイクへ変える**前**に永続化する | クラッシュ後に実マイクへ戻す手掛かりを失う |
| D3 | **未終端の変更操作は同時に最大 1 個**。期限到達は「応答予算の終了」であって副作用の終端ではない | OFF の後に古い ON が成立し、無音に固着する |
| D4 | 状態は 5 項目(`intent` / `observed` / `journal` / `pending` / `budget`)。表示は**すべて導出**する | 二重正本(`current` と `lastOn.ok`)が実デバイスと乖離する |
| D5 | 「設定した」と「観測した」を別の事実として扱う。set の応答で入力 UID を更新しない | 切替失敗を成功として表示する |
| D6 | 開始・取消し・watchdog・会議終了・quit は**同じ OFF 経路**を通り、同じ結果型を受け取る | 同じ効果に戻り方が 2 通りあり、片方だけ失敗が握り潰される |
| D7 | driver の **single-active-writer / `nmwd` / 所有権依存 `nmwr` を撤去**する | (撤去しても何も壊れない。現に固着と誤判定しか生んでいない) |
| D8 | driver は**有界な加算ミキサ**。加算規則の確定は §A の計測後 | 読み手の無音 mix が通訳音声を消す |
| D9 | 「相手に届いた」をローカル観測から断定しない。`IsRunningSomewhere` を送達証明と呼ばない | 届いていないのに「送出中」と表示する |

**5 機械の全面統合は採らない。** 障害の独立性を失い、キャプチャ・課金・再生まで移行範囲が広がる。
今回の整合性境界は「通訳区間を要求しているか / 実際の既定入力は何か / 復元先は何か /
遅れて実デバイスを変えうる操作が残っているか / 復元責務は解消したか」の 5 つだけで閉じる。

**現 `AudioRouteManager` を数行だけ直す案も採らない。** 呼び出し側が復元結果を所有しないままなので、
[P3](#3-いま壊れている経路) と開始途中の取消しが残る。

### 保証の限界(先に書く)

1. **既定入力を変えても、会議アプリが追従する保証はない。** 物理マイクを明示選択している会議アプリには効かない。
   製品の前提は「会議アプリの入力がシステム既定に追従する設定」であり、アプリ非依存とは
   「この前提の下で会議アプリ固有 API を使わない」という意味である。
2. **既定入力切替は生声漏洩の完全な境界ではない。** 外部奪取の発生から検知までの間は生声が届きうる。
3. **強制終了中の即時復元はできない。** 保証は「安全性=未確認を成功と表示しない」「条件付き進行性=
   物理入力と OS が回復すれば復元する」「クラッシュ回復=責務を永続化し次回起動で回収する」に分ける。

---

## 1. いま壊れている経路

2026-09-18 のオーナー実地報告と、コードから辿った経路。

| ID | 経路 | 該当 |
|---|---|---|
| P1 | ON 時点で既定入力が既に仮想マイクだと復元情報を書かない(`planInterpreterOn` の `prevInput=null`)。OFF は `if (!state) return` で何もせず返る | D2 が消す |
| P2 | 切替後の照合が 2 回とも失敗すると `current='real'` と決めつける。`set-default-input` は実行済みなので実デバイスは仮想マイクのことがある。以後 `exit()` は合流して 0 回操作 | D4・D5 が消す |
| P3 | idle 遷移からの復元は `void` + メッセージだけ。`stopLive` 経由は `await` する。同じ効果に戻り方が 2 通り | D6 が消す |
| P4 | `verified()` は照合自体の失敗を `true`(フェイルオープン)にする | D5 が消す |
| P5 | drift 再試行の予算が `startDriftWatch()` で毎回 0 に戻る | 段 2 |
| P6 | 起動時復元(`recoverAudioRouteAtStartup`)が失敗を握り潰す | 段 2 |
| P7 | driver: 読み手 context の無音 WriteMix が通訳音声を上書きする | D8 |
| P8 | driver: writer 所有権が外部プロセス(システム設定)に握られたまま解放されない | D7 |

---

## 図1. 権限と DFD — 既定入力に到達する writer

```mermaid
flowchart LR
    subgraph APP["アプリ内"]
        S["Speak / cancel / watchdog"]
        M["Meeting / quit"]
        B["起動時回復"]
        R["Route 調停器"]
        H["audio-setup helper"]
        J[("復元 journal")]
        S -->|"要求のみ"| R
        M -->|"要求のみ"| R
        B -->|"回復要求"| R
        R -->|"保存・解消"| J
        R -->|"アプリ内で唯一の変更経路"| H
    end
    U["利用者のシステム設定操作"]
    A["他アプリ"]
    BT["Bluetooth 接続・プロファイル変化"]
    OS["macOS のデバイス再割当て"]
    CA["CoreAudio 設定 API"]
    D[("OS 既定入力 UID")]
    OBS["既定入力・デバイス一覧の観測"]
    CONF["会議アプリの入力選択"]
    H -->|"設定要求"| CA
    U -->|"設定要求"| CA
    A -->|"明示的設定"| CA
    A -.->|"マイク使用による間接誘因"| BT
    BT -.->|"変更を誘発しうる"| OS
    OS -->|"再割当て"| CA
    CA -->|"write"| D
    D --> OBS
    OBS -->|"観測 fact"| R
    D -->|"システム既定に追従する場合のみ"| CONF
```

**構造判断**: 到達可能な writer は 5 系統あり、うち 4 系統はアプリの外にある。
**共有資源そのものは単一所有者にできない。** 単一所有者にできるのは「このアプリが発行する変更要求」だけ。
したがって保証するのは排他所有ではなく次の 3 点に限る。

- アプリ内部から相反する変更を同時発行しない(D1・D3)
- 観測と要求の不一致を検出し、有限回の再調停後に失敗として示す(D5)
- アプリが生成した復元責務を失わない(D2)

**設計の沈黙 DFD-1**: 2026-09-18 の奪取について、実際に設定した主体は不明。
既定入力変更通知・デバイス生滅・sample rate / transport 変化・helper 設定時刻を同一時系列に記録して埋める。
主体が判明しても調停器の契約は変えない。

---

## 図2. ER — 状態の所有域と復元責務

```mermaid
erDiagram
    RouteState ||--|| Intent : owns
    RouteState ||--|| Observation : owns
    RouteState ||--o| Journal : caches
    RouteState ||--o| Pending : tracks
    RouteState ||--|| Budget : owns
    Observation }o--o{ AudioDeviceInfo : contains
    Pending }o--|| Effect : issues
    Journal {
        string id
        string restoreUID
    }
    Pending {
        string operationId
        boolean overdue
        number deadline
    }
    Observation {
        string defaultInput
        number revision
        number at
    }
```

### 多重度(ここが単純化の中心)

| 関係 | 上限 |
|---|---:|
| Route 調停器 | main プロセスに 1 |
| 現在要求 | 1(最新が旧を置換。参照カウントを持たない) |
| 同時に未解消の journal | 1 |
| 1 journal が覆う通訳区間 | 時間をまたいで 0..N(逐次→live の切替で解消・再生成しない) |
| 同時に有効な通訳区間 | 0..1 |
| 未終端効果 | **0..1** |

### 保存則

> 生成した復元責務の数 − 解消した数 = 現在未解消の数 ∈ {0, 1}

成立条件:

1. 仮想マイクへ変える**前**に journal を永続化する(write-ahead)
2. 再適用・区間交代では同じ journal を使い、上書きしない
3. 次を**すべて**満たしたときだけ解消する: 現在要求が OFF / 使用可能な物理入力を観測済み / 遅れて設定を変えうる旧操作がない
4. 解消は journal ID 指定で冪等

「必ず 1 回解消」は論理的な責務解消が 1 回という意味で、削除 API の再実行は許す。
OS 設定とファイル保存を原子的にはできないので、write-ahead journal と冪等な回復で扱う。
**追加機構で exactly-once の副作用を作らない。**

---

## 図3. Route 調停器の導出状態

状態は §C の 5 項目だけで、この図は**そこから導出される表示**である。可変状態を別に持たない。

```mermaid
stateDiagram-v2
    [*] --> Recovering
    Recovering --> Idle: 物理入力確認・旧操作終端・責務なし
    Recovering --> Restoring: journal あり または 仮想マイク残留
    Recovering --> Fault: 観測失敗・入力なし・旧操作終端不明
    Idle --> Preparing: ON 要求
    Idle --> Restoring: 外部変更で仮想マイク残留を観測
    Idle --> Fault: 使用可能な物理入力を確認不能
    Preparing --> Active: journal 保存済・仮想マイク確認・現要求 ON
    Preparing --> Restoring: OFF・cancel・会議終了・開始失敗
    Preparing --> Uncertain: 操作の期限到達
    Preparing --> Fault: 物理入力なし・保存失敗・予算枯渇
    Active --> Preparing: 外部奪取を観測・再試行予算あり
    Active --> Restoring: OFF・cancel・会議終了
    Active --> Fault: 外部奪取が継続・観測不能・予算枯渇
    Restoring --> Idle: 物理入力確認・旧操作なし・journal 解消
    Restoring --> Preparing: 新 ON 要求・旧操作終端済
    Restoring --> Uncertain: 操作の期限到達
    Restoring --> Fault: 復元先なし・復元期限超過
    Uncertain --> Restoring: 遅延終端・現要求 OFF
    Uncertain --> Preparing: 遅延終端・現要求 ON・新規観測
    Uncertain --> Fault: 終端確認不能・回復期限超過
    Fault --> Recovering: 明示再試行・デバイス回復
    Fault --> Restoring: OFF・旧操作終端・復元可能
    Fault --> Preparing: 明示 ON・開始条件回復
    Idle --> Crashed: プロセス異常終了
    Preparing --> Crashed: プロセス異常終了
    Active --> Crashed: プロセス異常終了
    Restoring --> Crashed: プロセス異常終了
    Uncertain --> Crashed: プロセス異常終了
    Fault --> Crashed: プロセス異常終了
    Recovering --> Crashed: プロセス異常終了
    Crashed --> Recovering: 次回起動
```

意味を取り違えないための定義:

- `Idle` = 発話処理が idle という意味ではなく、**非通訳経路の確認が済んだ**状態
- `Active` = 最新観測で仮想マイクを確認した状態。外部奪取が起きていない証明ではない
- `Uncertain` = 期限を超えた操作が、まだ実デバイスを変えうる
- `Fault` = 自動処理の継続で解決すると判断できない。**成功表示を禁止する**
- `Crashed` = プロセス外。main 内の union には入れず、探索器の環境状態で表す

出口が描けることと、出口が必ず実行可能になることは別。`Fault` からの無条件自動復旧は保証しない。

**設計の沈黙 STATE-1**: 既存 renderer で「非 live だが復元未確認」を**持続表示**できるか不明。
一過性 toast しか無いなら、要求の後半「利用者にそう見える」を満たさない。既存の持続エラー表示契約を確認して埋める。

---

## 図4. シーケンス

「生声」「無音」は会議アプリが既定入力に追従する場合の話。追従遅延と会議アプリ内 buffer は別に残る。

### 4-1. 正常 ON → 発話 → OFF

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant J as Journal
    participant H as AudioSetup
    participant C as CoreAudio
    participant P as Playback
    participant V as NinjaMic
    S->>R: ON(requestId)
    R->>C: 既定入力と一覧を観測
    C-->>R: 物理入力 UID
    R->>J: 復元責務を永続化
    J-->>R: 保存完了
    Note over S,C: 切替前は生声が届きうる
    R->>H: 仮想マイクへ変更
    H->>C: set default input
    H-->>R: helper 終端
    R->>C: 再観測
    C-->>R: NinjaMic
    Note over C,V: 切替後から AI 開始までは無音
    R-->>S: ready(requestId)
    S->>P: AI 送出許可
    P->>V: PCM
    S->>P: OFF: 新規送出禁止・残音 abort
    S->>R: OFF(requestId)
    R->>H: 物理入力へ復元
    H->>C: set default input
    H-->>R: helper 終端
    R->>C: 再観測
    C-->>R: 使用可能な物理入力
    R->>J: ID 指定で責務解消
    J-->>R: 解消完了
    R-->>S: restored
```

### 4-2. ON 直後に Bluetooth が奪取

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant H as AudioSetup
    participant C as CoreAudio
    participant B as BluetoothOS
    S->>R: ON
    R->>H: 仮想マイクへ変更
    H->>C: set default input
    H-->>R: 終端
    B->>C: 物理入力へ再割当て
    Note over B,C: この時点から生声が届きうる
    R->>C: 切替後の照合
    C-->>R: 物理入力
    R-->>S: preparing 継続・送出は未許可
    R->>H: 予算内で再適用
    H->>C: set default input
    H-->>R: 終端
    R->>C: 再観測
    C-->>R: NinjaMic
    R-->>S: ready
```

予算が尽きたら `Fault`。**`ready` を返さないので AI 送出は許可されない**(生声のまま、利用者に見える形で失敗)。

### 4-3. ON が期限到達し、その後 helper が遅れて成功する

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant H as AudioSetup
    participant C as CoreAudio
    S->>R: ON
    R->>H: 仮想マイクへ変更(絶対 deadline つき)
    R->>R: 期限到達 → pending を overdue にする
    R-->>S: failed(operation-unsettled)
    Note over R,H: pending は消さない。次の変更操作を重ねない
    S->>R: OFF
    H->>C: 遅れて set default input が成立
    H-->>R: 遅延終端
    R->>C: 再観測
    C-->>R: NinjaMic
    R->>H: 物理入力へ復元
    H-->>R: 終端
    R-->>S: restored
```

**現行の `Promise.race` はこの図を実現していない**(下層を止めず、1 回目の ON だけを補償対象にしている)。

### 4-4. OFF 時に復元先の BT ヘッドセットが消えている

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant J as Journal
    participant H as AudioSetup
    participant C as CoreAudio
    S->>R: OFF
    R->>C: 観測
    C-->>R: 既定=NinjaMic / journal の UID は一覧に無い
    R->>H: 使用可能な物理入力へ復元
    H->>C: set default input
    H-->>R: 終端
    R->>C: 再観測
    C-->>R: 物理入力
    R->>J: 責務解消
    R-->>S: restored(別デバイス)
```

物理入力が 1 つも無ければ `Fault`。**責務は解消しない**(次の機会に再試行する)。

### 4-5. preparing 中の cancel / 会議終了

```mermaid
sequenceDiagram
    participant S as Speak
    participant M as Meeting
    participant R as Route
    participant J as Journal
    S->>R: ON
    R->>J: 責務を永続化
    M->>R: OFF(会議終了)
    Note over R: 最新要求が旧要求を置換する
    R->>R: 未終端操作の終端を待つ
    R->>J: 物理入力確認後に責務解消
    R-->>M: restored
    R-->>S: superseded
```

`phase===idle` は復元完了の証明に使わない。会議停止 barrier は**経路復元の終端結果**を待ち、Listen/STT は待たせない。

### 4-6. クラッシュ後の回復

```mermaid
sequenceDiagram
    participant B as Bootstrap
    participant R as Route
    participant J as Journal
    participant C as CoreAudio
    B->>R: 起動
    R->>J: journal 読込
    J-->>R: open(restoreUID)
    R->>C: 観測
    C-->>R: 既定=NinjaMic
    R->>R: 復元へ
    R-->>B: 完了または Fault を表示
```

---

## 図5. 時間と期限

同時開始へ正規化した**長さの比較**であり、実際の包含関係を証明する図ではない。

```mermaid
gantt
    title 期限の長さ比較(同一原点へ正規化)
    dateFormat X
    axisFormat %s
    section 設定と経路
    helper 実行上限 10s      :h, 0, 10
    Route 一操作 5s          :r, 0, 5
    drift 2s x 5 の基準窓    :d, 0, 10
    section Speak
    逐次開始 15s             :s, 0, 15
    発話 watchdog 30s        :w, 0, 30
    Speak 停止 barrier 5s    :b, 0, 5
    section Meeting
    会議停止 全体 25s        :m, 0, 25
    tap ready 10s            :t, 0, 10
```

| 重なり | 判断 |
|---|---|
| helper 10s > Route 5s | **外側が諦めた後も内側が実デバイスを変えられる。最優先で閉じる**(絶対 deadline を 1 つ渡し、helper には残り時間を渡す) |
| Route 5s = Speak 停止 barrier 5s | 復元確認と journal 解消の時間が残らない。正常時でも外側が先に失敗しうる |
| drift 2s × 5 | 操作時間を含まないので、収束上限は 10s ではない |
| 逐次開始 15s | 複数 helper と観測を直列に積むと超過しうる |
| driver retire 50ms | アプリの復元期限の内側ではない。別資源の寿命期限 |

**P2 は期限そのもののバグではない**——変更済みかもしれない失敗を `real` へ丸めるバグである。
「外側の失敗を内側の非実行と誤認する」という同じ上位クラスだが、修正と試験は分ける。

**設計の沈黙 TIME-1**: 各期限の「開始イベント・親 deadline・取消し先」は添付から確定できない。
実装時に各期限へ付記する。長さだけから「25 秒以内に停止する」は証明できない。

---

## 図6. lock 順と直列化

```mermaid
flowchart TB
    subgraph APP["アプリ側"]
        F["admission FIFO(発話受付)"]
        I["Route intent(最新要求)"]
        Q["Route 調停(未終端効果は最大1)"]
        H["audio-setup(短命プロセス)"]
        F -->|"ON/OFF 要求"| I
        I --> Q
        Q --> H
        OLD["旧 desired-state Promise チェーン"]
        OLD -.->|"調停器導入後に削除"| Q
    end
    subgraph DRV["ドライバ側"]
        CTRL["control mutex(client 登録・開始・停止)"]
        LIFE["寿命 admission(旧 callback 中の再利用禁止)"]
        MIX["現行 admit_mix(device 全体 CAS)"]
        SLOT["slot odd/even(snapshot 公開)"]
        READ["reader(1-pass snapshot)"]
        CTRL --> LIFE
        MIX --> SLOT
        LIFE -.-> SLOT
        SLOT --> READ
        MIX -.->|"context 別領域へ移行後は削除"| SLOT
    end
    H --> OS["CoreAudio 設定"]
    OS -.->|"IO 開始停止を誘発しうる"| CTRL
```

| 機構 | 守る対象 | 消すと壊れる挙動 |
|---|---|---|
| Route の未終端効果 1 個 | OS 設定操作の順序 | 古い ON が OFF 後に成立する |
| 発話 admission FIFO | 発話の受付順序 | 逐次発話の順序・取消し契約が崩れる |
| driver control mutex | 非 RT の登録と寿命変更 | client 領域を使用中に再利用する |
| 寿命 admission / 世代 | callback と再利用の交差 | 旧音声が新セッションへ混入する |
| slot sequence | frame snapshot の整合性 | channel やタグが混ざった音になる |

**Route の直列化と driver の PCM 公開は重複ではない**(資源・操作・時間尺度が違う)。どちらか一方には寄せられない。
一方、次は削除対象: Route 調停器の外に残る既定入力変更経路 / アプリ側の driver writer 所有権管理 /
driver 側の排他 writer 所有権 / context 別領域へ移行後の device 全体 `admit_mix`。

`odd/even` は writer 同士の排他にはならない。同じ slot へ複数 writer が並行して書けるなら、それだけでは不十分。

**設計の沈黙 LOCK-1**: 全 lock 取得順は添付範囲で確定できない。非 RT lock の全取得辺を列挙して循環を検査する。
特に `finish_retire` が control mutex 保持中に待つ callback が、その mutex や下流 lock を必要としないことを確認する。

---

## 図7. 配備と依存

```mermaid
flowchart LR
    subgraph PRODUCT["製品プロセス群"]
        MAIN["Electron main"]
        SETUP["audio-setup"]
        PLAY["audio-play"]
        FEED["audio-feed"]
        TAP["audio-tap"]
        DISK[("復元 journal")]
        MAIN --> SETUP
        MAIN --> PLAY
        MAIN --> FEED
        MAIN --> TAP
        MAIN --> DISK
    end
    subgraph AUDIO["macOS 音声サービス"]
        CA["coreaudiod"]
        DRIVER["NinjaMic AudioServerPlugIn"]
        CA ---|"ロード"| DRIVER
    end
    HW["物理入出力"]
    MEET["会議アプリ"]
    SETUP -->|"設定 API"| CA
    PLAY -->|"出力 IO"| CA
    FEED -->|"入力 IO"| CA
    TAP -->|"process tap"| CA
    CA --- HW
    MEET -->|"入力 IO"| CA
```

| 単一障害点 | 利用者への影響 | 必須の事実 |
|---|---|---|
| main | 調停・表示・再生制御を喪失 | 実行中 main には返らない。**次回起動で journal 回収** |
| audio-setup | 経路変更・復元が不能または不明 | exit / signal / 期限到達 / 終端確認 / 再観測 |
| audio-play | AI 送出停止 | exit / IO エラー / 送出進捗停止 |
| audio-tap | 相手音声 STT 停止 | ready 失敗 / exit / tap invalidation |
| coreaudiod | 複数レーン同時停止 | デバイス消滅 / IO エラー / helper 終了 / 観測失敗 |
| driver | 仮想入力不能 | IO エラー / 診断差分 / 独立録音試験 |
| 会議アプリ | 相手への伝送停止 | **汎用 CoreAudio 観測では受信成功を証明できない**(D9) |

無音は故障の事実ではない。正当な無音と区別するため、PCM 振幅ではなく callback / frame の進捗を見る。

**設計の沈黙 DEPLOY-1**: 各 helper が上表の事実を既に返すかは未確認。「ログがある」で代用せず、
main へ戻る構造化結果として一覧化する。

---

## 図8. driver のリングと保存則

```mermaid
flowchart TB
    POOL["Initialize 時に確保する総量 8MiB"]
    POOL --> A["context A の領域"]
    POOL --> B["context B の領域"]
    POOL --> NN["残り context の領域"]
    WA["WriteMix A"] -->|"同一絶対 frame は A だけ置換"| A
    WB["WriteMix B"] -->|"同一絶対 frame は B だけ置換"| B
    A --> RD["reader: 各 context を 1-pass snapshot"]
    B --> RD
    NN --> RD
    RD --> VALID["sequence 偶数・前後一致・frame/世代一致・有限値"]
    VALID --> SUM["有効な寄与を各 1 回だけ加算"]
    VALID --> MISS["不正・競合・未公開は無音寄与 + 診断"]
    SUM --> OUT["gain 適用後に入力 PCM"]
```

保存則は「device cycle」ではなく **device 世代と絶対フレーム**をキーに定義する。

> y[世代, frame, ch] = Σ(context ごとの最新寄与)

- 同一 context の再公開は、その context の値だけを置換する
- reader が 2 個あることを「音声が二重に消費された」とは扱わない
- cycle 識別子は観測用であって、保存キーの代用にしない

成立条件: 対象 frame への全寄与が読出しより前に公開済み / 読出し中に更新されない /
リングが上書き再利用されていない / context 領域が早期再利用されていない。

**1-pass・再試行なしという制約では、同時更新に遭遇した reader が全寄与を必ず返す保証はできない。**
snapshot 不成立を無音にする現方針は整合性の保証であって、無欠落の保証ではない。

**context 終了後の保持**: Stop の瞬間に寄与領域を消すと、読出し待ちの**末尾音声が消える**。
領域の再利用は、旧 callback の終端に加えて**その寄与の読出し期限が過ぎた後**とする。

---

## A. 加算規則 — 計測してから確定する

現行実装(2026-09-18 に私が入れた `contributor` 方式)は**反例がある**ので採用しない。

| 公開順(同一世代・同一 frame) | 期待 | 現実装 |
|---|---:|---:|
| A=1, B=2, B=3 | 4 | **3**(A の寄与が消える) |
| A=1, B=2, A=4 | 6 | **7**(A を二重計上) |

「1 cycle 内で各 context が同じ frame を高々 1 回しか書かない」という**検査していない前提**に依存していた。

| 候補 | 判定 |
|---|---|
| 1. cycle タグ方式 | **捨てる**。同一 cycle 内の同一 context 再公開を識別できない。context 間で cycle タグが一致する保証も未確認 |
| 2. context 別寄与保存(総量 8MiB を分割) | **本命**。保持長 R と context 数 N は計測後に確定。`R > 最大保持 frame 差 + 最大 callback 幅 + 安全余裕` |
| 3. 書込み側で旧寄与を減算 | **捨てる**。旧寄与の保存が結局必要で、総和更新の排他と丸め誤差が増える |
| 4. 非ゼロ優先(全チャンネル 0 の書込みは既存の非ゼロを消さない) | **保留**。slot もメモリも増えず RT コストも増えないが、保存則が汚い。§B で「非ゼロ寄与が複数 context から来るか」を確定してから可否を決める |

**8MiB の総量制約と必要な保持長・context 数を両立できなければ、現制約下では成立しないと判定する。**
正しさを cycle タグの仮定で埋めない。

### 設計の沈黙 HAL-1(最優先で埋める)

**`DoIOOperation` が device ごとに 1 本の I/O スレッドから逐次に呼ばれるか**は、添付コードと実測からは確定できない。
確定手順は 2 段階:

1. Apple SDK ヘッダ / 公式文書で、対象 callback の直列性・再入可能性の保証箇所を特定する
2. 実機で device 全体と context 単位の callback 重なりを観測する(§B)

1 台で並行が観測されないことは API 契約の証明ではない。
device 単位の非再入が契約として確認できれば、現行の device 全体 CAS は通常経路の音声破棄要因ではなくなり、
**不要な排他として削除できる**。ただし加算の反例は直らない。

---

## B. 最初に置く計測(最小集合)

RT 内では整形ログ・時刻文字列・ファイル I/O をしない。固定長記録と atomic counter だけ。

| counter | 確定すること |
|---|---|
| device callback 現在数 / 最大数 | device 単位の並行実行の有無(HAL-1) |
| context callback 現在数 / 最大数 | context 単位の並行実行の有無 |
| `admit_mix` 失敗の理由別件数 | 現実に音声を拒否しているか |
| reader snapshot 失敗の理由別件数 | 同時公開・未公開・世代違い・保持長不足の区別 |
| trace overflow | 取れた trace を完全な証拠として使えるか |

固定長イベント: `event(enter/exit/read/start/stop) / hostTick / operation / clientID /
contextGeneration / deviceEpoch / currentSampleTime / inputSampleTime / outputSampleTime / frameCount / result`。

ここから計算する: 同一 `世代+context+frame` への再公開 / context 間の cycle タグ差 /
WriteMix 公開と ReadInput の前後関係 / 最大 context 数 / Stop 後に必要な末尾保持時間 / 必要リング長 /
input-output の約 1024 frames 差の符号と変動。

**一般利用時に音声 payload を trace しない。** 波形試験は既知トーンで別に行う。

---

## C. Route 調停器の型

状態は 5 項目。`current` / `lastOn.ok` / 公開 phase の別保存は**持たない**。
ID は opaque で、renderer の `SpeakState` は変えない。

```ts
type Intent =
  | { kind: 'off'; requestId: RequestId }
  | { kind: 'on'; requestId: RequestId; sessionId: string }

interface InputDevice { uid: UID; kind: 'physical' | 'ninja' | 'other-virtual'; available: boolean }

type Observation =
  | { kind: 'unknown' }
  | { kind: 'known'; revision: number; at: Millis; defaultInput: UID | null; inputs: readonly InputDevice[] }

type Journal =
  | { kind: 'unloaded' } | { kind: 'absent' } | { kind: 'corrupt'; reason: string }
  | { kind: 'open'; id: JournalId; restoreUID: UID }

type Effect =
  | { kind: 'recover'; id: OperationId }
  | { kind: 'observe'; id: OperationId }
  | { kind: 'save-journal'; id: OperationId; journal: Extract<Journal, { kind: 'open' }> }
  | { kind: 'set-input'; id: OperationId; target: UID; purpose: 'enter' | 'restore'; journalId: JournalId }
  | { kind: 'clear-journal'; id: OperationId; journalId: JournalId }

interface PendingEffect { effect: Effect; requestIdAtIssue: RequestId; deadline: Millis; status: 'running' | 'overdue' }

type FailureReason =
  | 'observation-failed' | 'journal-failed' | 'no-physical-input' | 'no-ninja-input'
  | 'external-drift' | 'operation-unsettled' | 'budget-exhausted' | 'recovery-unconfirmed'

interface Budget { now: Millis; deadline: Millis; attempts: number; limit: number; failure: FailureReason | null }

interface RouteState {
  intent: Intent; observed: Observation; journal: Journal
  pending: PendingEffect | null; budget: Budget
}

type RouteView =
  | { kind: 'recovering' } | { kind: 'idle'; input: UID } | { kind: 'preparing' }
  | { kind: 'active'; sessionId: string; input: UID; observedAt: Millis }
  | { kind: 'restoring' } | { kind: 'uncertain'; operationId: OperationId }
  | { kind: 'fault'; reason: FailureReason }

type Command =
  | { kind: 'on'; requestId: RequestId; sessionId: string }
  | { kind: 'off'; requestId: RequestId }
  | { kind: 'retry'; requestId: RequestId }

type Outcome =
  | { kind: 'recovered'; journal: Exclude<Journal, { kind: 'unloaded' }>; observation: Extract<Observation, { kind: 'known' }> }
  | { kind: 'observed'; observation: Extract<Observation, { kind: 'known' }> }
  | { kind: 'journal-saved' }
  | { kind: 'input-set-terminal'; reportedOK: boolean }
  | { kind: 'journal-cleared' }
  | { kind: 'failed-terminal'; reason: FailureReason }

type Fact =
  | { kind: 'tick'; now: Millis }
  | { kind: 'device-invalidated' }
  | { kind: 'deadline-reached'; operationId: OperationId }
  | { kind: 'effect-issued'; pending: PendingEffect }
  | { kind: 'effect-terminal'; operationId: OperationId; outcome: Outcome }

interface Decision { view: RouteView; effects: readonly Effect[] } // effects の長さは 0 か 1
declare function reduce(state: RouteState, event: Command | Fact): RouteState
declare function derive(state: RouteState): Decision
```

実行規則(型だけでは言えないので明文化する):

- `derive` は時計を読まない。`budget.now` を使う
- `reconcile` は `effect-issued` を先に反映してから port を実行する
- `pending !== null` なら新しい効果を発行しない
- 期限到達は `overdue` にするだけで `pending` を**消さない**
- 遅延終端も同じ `effect-terminal` へ戻す
- `input-set-terminal` を受けても**入力 UID を更新しない**。観測を無効化し、次に `observe` する
- 終端未確認の強制取消しを `failed-terminal` と呼ばない
- stale な operation ID は現在状態へ適用しない。ただし adapter 側では未回収操作として記録し異常にする

### Speak / Meeting との境界

```ts
type RouteResult =
  | { kind: 'ready'; requestId: RequestId; input: UID }
  | { kind: 'restored'; requestId: RequestId; input: UID }
  | { kind: 'superseded'; requestId: RequestId }
  | { kind: 'failed'; requestId: RequestId; reason: FailureReason }

interface RouteBoundary {
  request(command: Command): void
  settled(requestId: RequestId, waitDeadline: Millis): Promise<RouteResult> // 待機の期限切れは処理の取消しではない
  snapshot(): RouteView
  subscribe(listener: (view: RouteView) => void): () => void
}
```

同じ効果への戻り道は `effect-terminal` だけ。`settled` と `subscribe` は同じ状態からの読出しであって、
2 つの復元実装ではない(D6)。Speak は cancel 受付時に送出許可を**同期的に**失効させる。
Route の完了待ちで Listen/STT を止めない(CORE-1)。

### 不変条件と検査

`wantsOn` は導出値(`intent.mode === 'on' ∧ budget.failure === null`)。
**開始に失敗した ON は `intent` を裏で書き換えず、失敗の事実から復元側へ導出する**ので、
不変条件もこの導出後の意図で書く(BFS 探索器が最初に見つけた述語の誤りがこれだった)。

| ID | 利用者から見える形 | 機械で言える形 | 検査 |
|---|---|---|---|
| RA-10 | 効果は同時に 1 つしか走らない | `derive` の effect は 1 つ以下、`pending` 中は 0 | `audioRouteModel.test.ts` |
| RA-11 | 「送出中」は仮想マイクを観測できたときだけ | `view=active ⇒ wantsOn ∧ journal=open ∧ pending=null ∧ 観測=ninja` | `audioRouteModel.test.ts` |
| RA-12 | 「生声に戻った」は物理入力を観測できたときだけ | `view=idle ⇒ ¬wantsOn ∧ journal=absent ∧ pending=null ∧ 観測=physical` | `audioRouteModel.test.ts` / `audioRouteGhost.test.ts` |
| RA-13 | クラッシュしても復元先を失わない | `set-input` の発行時に `journal=open` | `audioRouteModel.test.ts` / `audioRouteGhost.test.ts` |
| RA-14 | 復元責務は勝手に消えない | journal の open→absent は `clear-journal` の終端だけ | `audioRouteModel.test.ts` |
| RA-15 | 期限は取消しではない | `tick` で `pending` を落とさない | `audioRouteModel.test.ts` / `audioRouteGhost.test.ts` |
| RA-16 | 設定応答を観測の代わりにしない | `set-input` 終端後は `observed` が無効化される | `audioRouteModel.test.ts` |

探索器の環境側に置く ghost state(製品状態には入れない): 実際の OS 既定入力 / 生存 helper と未終端変更 /
durable journal / 発行済・解消済の責務 ID / AI 送出許可 / Listen・STT へ発行した効果。

`outcomes(set-input)` には**「失敗応答だが OS は変更済み」を必ず含める**(これが P2 の本体)。
期限後にも terminal outcome を発生させる。外部 writer は pending と無関係に OS 状態を変えられる。

---

## D. 段取り

### 今日(実機のデバイス操作はしない。fake port まで)

| 項目 | 対応する経路 |
|---|---|
| OFF は journal なしでも観測して復元する | P1 |
| 初期状態を `unknown` にする(起動時の実入力を決めつけない) | P1 |
| ON 失敗を `real` へ丸めない | P2 |
| 照合の例外を成功にしない | P4 |
| OFF 完了は物理入力を照合してから | P2 |
| 全終了経路が同じ復元結果を受け取る | P3 |
| preparing 中の失敗・取消しでも責務を回収する | P3 |
| 全変更操作の遅延終端追跡・期限後に操作を重ねない | 図4-3 |
| ON 前の journal 生成、再適用で上書きしない | D2 |

**P2 の代入だけ直しても同じ事故クラスは残る。** 上記はまとめて入れる。

fake port の合格条件(独立試験):
① journal なし・既定が仮想マイクから OFF で物理入力へ復元 ②ON が失敗を返したが実際は変わっている
③照合不能を ready にしない ④1 回目/2 回目の ON が期限後に成功 ⑤OFF が期限後に成功し、その間に新 ON
⑥preparing 中の cancel / 会議終了 ⑦復元先消滅(fallback あり/なし) ⑧既に別の物理入力へ手動変更済み
⑨journal 保存失敗では仮想マイクへ変更しない ⑩journal 解消失敗で成功を偽装せず再試行可能
⑪すべての停止原因が同じ復元結果を受け取る ⑫Route 失敗から Listen/STT 停止・音声破棄を発行しない

**今日の完了表現は「②の対象経路を fake port で検証済み、実機未検証」。**

### 次段(必須だが今日ではない)

drift 再試行予算の区間単位化(P5) / 起動時復元失敗の持続通知(P6) / 通知優先 + poll 補助 /
driver 所有権プロトコル撤去(D7) / context 別領域と計測 build(D8・§B) / 実機検証。

**5 機械の再構成は採らない。** 必要な境界の事実だけ移す。

---

## 残す機構 / 消す機構

| 残す | 消すと壊れる利用者挙動 |
|---|---|
| アプリ内で唯一の設定 port | 終了後に別経路が仮想マイクへ戻す |
| 復元 journal | クラッシュ後に実マイクへ戻す手掛かりを失う |
| 未終端操作の追跡 | OFF 後の遅延 ON で無音に固着する |
| 観測と要求の分離 | 切替失敗を成功として表示する |
| 有界 retry と異常表示 | 他アプリとの奪い合いが永久に続く |
| driver の device / context 寿命 | 古い発話や別 context の音が混入する |
| context 別寄与 | 再公開で他人の音が消える / 二重加算される |
| slot snapshot 整合性 | 異なる frame の channel が混ざる |
| 最小診断 counter | 無音事故と正当な無音を切り分けられない |

消すもの: `current` と `lastOn.ok` の二重正本 / Route 外からの既定入力変更 /
同じ復元効果の `await` 版と投げっぱなし版 / 期限を成功・終端へ丸める処理 /
driver の single-active-writer / `nmwd` / 所有権依存の `nmwr` /
`IsRunningSomewhere` を送達証明と呼ぶ契約 / 旧 Promise チェーン / 説明できない cycle タグ規則。

## 関連

- [AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17](AUDIO-MEETING-RECONCILER-BOUNDARY-2026-09-17.md) — 継ぎ目 A〜H の棚卸し
- [BOOST-RECONCILER-2026-09-17](BOOST-RECONCILER-2026-09-17.md) — 同じ形の先行実装と BFS 探索器
- [PRINCIPLES CORE-3](../PRINCIPLES.md#core-3)(既定デバイス)、[CORE-1](../PRINCIPLES.md#core-1)(レーン独立)
- 実測記録 `.local-diagnostics/vmic-20260918/`(リポジトリ外・Git 追跡外)
