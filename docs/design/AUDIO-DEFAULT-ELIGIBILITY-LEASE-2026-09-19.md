---
id: engine/audio-default-eligibility-lease
type: design
status: draft
tags: [audio, driver, simul, consecutive]
updated: 2026-09-19
---

# 仮想マイクが OS 既定デバイスになれる資格を「通訳区間だけのリース」にする設計

> **役割**: NinjaMic が **アプリ不在でも** OS の既定入力・既定出力・system 既定(警告音)へ選ばれない構造を決める。
> 前提の調停器は [AUDIO-ROUTE-RECONCILER-2026-09-18](AUDIO-ROUTE-RECONCILER-2026-09-18.md)(実装済み)。本書はその上に
> **3 つだけ**機構を足し、**2 つ**の機構を driver から消す。実測の正本は
> [RUNLOG-VMIC-DELIVERY-2026-09-19](../runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md)。作業順は
> [WORKPLAN-VMIC-2026-09-19](WORKPLAN-VMIC-2026-09-19.md)。
> **更新条件**: 図1〜図7 の構造が変わるとき、または「設計の沈黙」HAL-1〜HAL-3 が実測で埋まったとき。
> **読み方**: §0 の決定表だけで全体。図は構造解析のためにあり、描けない箇所は沈黙として番号を振った。
> 正本規範は `~/agent-principles/AUDIT-CONVERGENCE.md`。

## 0. 決定

前任(2026-09-18)と Astra(answer-5 / answer-6)の案を、翌朝の実測(runlog §0〜§3)で検算してから確定した。
**引き継ぎ書の「完了」のうち①(ドライバ側の到達)は閉じていない**。本書は③(既定資格)を主題にしつつ、
同じ 1 回の driver 導入に①の是正と音量の罠を同梱する理由を §6 に書く。

| # | 決定 | これを消すと壊れる利用者挙動 |
|---|---|---|
| D10 | driver は **出力・system 出力の既定資格を常に辞退**(`canBeDefault(output)=0`、`canBeDefaultSystem=0`) | Bluetooth が切れた瞬間に macOS が NinjaMic を既定出力に選び、利用者は再生音を失う。**アプリ停止中でも起きる**(実地 2026-09-18) |
| D11 | **入力の既定資格はリース**(`nmil`)。有効なリース中だけ `canBeDefault(input)=1`。TTL は driver 固定 10 s、更新は保持者が 2 s ごと | アプリ不在時に macOS の入力再割当て・利用者の手動選択が NinjaMic へ落ち、次回起動まで相手に無音が届く |
| D12 | リース保持者は **長寿命 helper 1 個**(`audio-setup hold <restoreUID>`)。責務は「リース更新」と「**親の死(stdin EOF)を検知したとき**、既定入力が NinjaMic なら `restoreUID` へ戻す」の 2 つだけ | 通訳中にフォースクイット/クラッシュすると、次回起動まで相手に無音が届く |
| D13 | **時間で分ける**: main が生きている間、既定入力を変えるのは Route だけ。main が死んだ瞬間から保持者だけ。同時に発行する経路は無い(保持者は `release` を受けた後は復元しない) | 同じ効果に戻り方が 2 通りあり、片方の失敗が握り潰される(D6 の再発) |
| D14 | driver から **volume / mute control を撤去**(入出力とも)。入力読み出しに gain を掛けない | 既定出力にされた間の音量キー、または会議アプリの「マイク音量自動調整」で通訳音声が -38 dB になり実質無音(実地 2026-09-19、数値一致) |
| D15 | driver のリングを **context 別領域**へ戻し、device 全体の排他 `admit_mix` を**計数**に変える。**診断カウンタ**を read-only property で公開する | 全二重の読み手(録音アプリ・一部会議アプリ)が参加した瞬間から通訳音声が 100% 消える(実地 2026-09-19)。計数が無いと次の 1 回導入でも原因を特定できない |
| D16 | driver 導入は **0.1.6 / build 7 を 1 回**。順序は「アプリ側を fake で完成 → 新アプリが旧 driver を検出して開始拒否 → driver 導入 → 実機 4 点」 | driver を先に入れると入力資格 0 で現行アプリが切替不能になる |

**採らない案**(理由は 1 行):

- アプリ側で既定出力を監視して戻す(Astra B): アプリ停止中に効かず CORE-3 に反する。
- 出力 stream を持たない device(Astra C): 原因は宣言値であって PCM 経路ではない。RT の作り替えは過剰。
- `IsHidden`(Astra D): 会議アプリの選択肢から消え、可視性と資格を混同する。
- guard を「既定入力変更の唯一の実行者」にする(Astra answer-6 §0): Route の port 契約(terminal = 子プロセス close)が崩れ、
  新終端定義・guard 寿命管理・新 fact 2 種が要る。前任の単純化を維持する(§7)。
- flock で guard の二重起動を防ぐ(Astra 2.2): リース自体が排他になる。残る穴は「coreaudiod 再起動 + 旧保持者が復元中」の二重偶然だけで、
  どちらの復元先も物理入力なので害は無い(§7-2)。
- driver 内に expiry timer と通知: ゲッターの遅延評価で十分。expiry は保持者の `release` で通知されるのが通常経路(§3.3)。

### 保証の限界(先に書く)

1. **資格を 0 に戻しても、既に選ばれている既定入力/出力が自動で元へ戻る保証は無い**(HAL-3)。戻すのは Route / 保持者 / 次回起動の journal 回収。
2. **親と保持者が同時に死ぬ**(電源断・coreaudiod と同時にクラッシュ)場合は、その場では戻らない。journal が次回起動で回収する。
3. **親が生きたままハングする**と EOF が来ないので保持者は復元しない。リースは main の生存とは独立に更新され続ける(保持者は自律)。
4. macOS が動的な資格をどの程度再評価するかは**未計測**(HAL-2)。導入直後の 1 分の実測で確定し、駄目なら成功扱いにしない。

---

## 1. 図1. 権限と DFD — 既定デバイスと資格に到達する writer

```mermaid
flowchart LR
    subgraph APP["アプリ(main 生存中)"]
        R["Route 調停器"]
        H["audio-setup(短命)"]
        J[("復元 journal")]
        R -->|"保存・解消"| J
        R -->|"set-default-input"| H
        R -->|"spawn / release"| K
    end
    K["audio-setup hold(長寿命・保持者)"]
    K -->|"acquire / renew / release"| L
    K -.->|"EOF のときだけ set-default-input(restoreUID)"| CA
    subgraph DRV["NinjaMic driver(coreaudiod 内)"]
        L[("入力リース nonce / expires")]
        E["canBeDefault(input)=lease?1:0 / output=0 / system=0"]
        L --> E
    end
    U["利用者のシステム設定"]
    A["他アプリ(BT 再ネゴ・マイクテスト)"]
    OS["macOS の既定デバイス再割当て"]
    CA["CoreAudio 設定 API"]
    D[("OS 既定入力 / 既定出力 / system 既定")]
    H --> CA
    U --> CA
    A --> CA
    OS --> CA
    E -->|"候補に入るか"| OS
    E -->|"set を黙って無視するか"| CA
    CA --> D
    D -->|"観測"| R
```

**構造判断**: 既定デバイスへの writer は 5 系統で、うち 3 系統がアプリの外にある(前設計と同じ)。**本設計が足すのは writer ではなく
「候補資格」の門**(E)であり、外部 writer 全部がこの門を通る。門の鍵(L)を持つのは保持者 1 プロセスだけ。
アプリ内の writer は Route(main 生存中)と保持者(main 死後)で**時間で排他**(D13)。

**設計の沈黙 HAL-2**: coreaudiod が `canBeDefault` を**いつ読むか**(device 生成時に固定 / `PropertiesChanged` で再読 / 選択のたびに読む)は
SDK ヘッダに記述が無い。実測でしか埋まらない。導入直後の手順は作業書 §5。

**設計の沈黙 HAL-3**: 資格が 1→0 になったとき、既に NinjaMic を既定にしている macOS が別デバイスへ切り替えるか。
本設計は**切り替えないと仮定**して復元経路を残す(切り替えるなら保持者の復元は冪等に空振りする)。

---

## 2. 図2. ER — 所有域と多重度

```mermaid
erDiagram
    RouteState ||--o| JournalRecord : "journal(open)"
    RouteState ||--o| Pending : tracks
    Pending }o--|| Effect : issues
    RoutePort ||--o| LeaseHolder : "spawns 新"
    LeaseHolder ||--o| InputLease : "holds 新"
    JournalRecord {
        string id
        string restoreUID
    }
    LeaseHolder {
        int pid
        string restoreUID
        bool releaseSent
    }
    InputLease {
        bytes16 nonce
        uint64 expiresAtTicks
    }
```

| 関係 | 上限 |
|---|---|
| main 内の Route | 1 |
| Route port が持つ保持者 | **0..1**(ON 区間の間だけ 1) |
| driver 内の有効リース | **0..1**(acquire は busy で拒否。奪わない) |
| リース 1 個が覆う既定入力の変更 | 0..N(再適用しても取り直さない) |
| 保持者 1 個が行う復元 | **0..1**(EOF のときだけ、しかも既定入力が NinjaMic のときだけ) |

保存則(前設計 図2 と同じ): 生成した復元責務 − 解消した責務 ∈ {0,1}。保持者は journal を**読まず・消さず**、`restoreUID` を引数で受けるだけ。
journal の writer は Route 1 本のまま。

---

## 3. 図3. 状態遷移

### 3.1 driver の入力リース

```mermaid
stateDiagram-v2
    [*] --> free: Initialize / coreaudiod 再起動
    free --> active: acquire(nonce) → expires=now+TTL、通知
    active --> active: renew(同 nonce) → expires 延長
    active --> free: release(同 nonce) → 通知
    active --> expired: now ≥ expires(ゲッターの遅延評価)
    expired --> active: acquire(新 nonce) → 通知
    expired --> free: release(旧 nonce は失敗、状態不変)
    free --> [*]: coreaudiod 終了
```

- `canBeDefault(input)` = `state==active ∧ now<expires`。`expired` は **通知されない**(timer を持たない)。通常経路では保持者の `release` が 1→0 の通知を出す。
- `acquire` は `free` / `expired` のときだけ成功。`active` 中の別 nonce は busy(奪わない)。同 nonce の acquire は renew と同じ。
- 所有者識別は **nonce だけ**(PID 照合をしない。SDK の `inClientProcessID` は Host 要求で 0 になりうる)。悪意あるローカルプロセスへの認可境界ではない。
- `expired` を別状態に描いたのは「renew では復活しない」を機械で言うため。実装は `expires_at` の比較 1 つ。

### 3.2 保持者(`audio-setup hold`)

```mermaid
stateDiagram-v2
    [*] --> acquiring: 起動(引数 restoreUID)
    acquiring --> held: acquire 成功 + 資格 readback=1 → stdout held
    acquiring --> exited: busy / property 不在(旧 driver)→ stdout busy|unsupported
    held --> held: 2 s ごと renew 成功
    held --> exited: stdin "release" → release → stdout released
    held --> restoring: stdin EOF(親の死)
    held --> exited: renew 失敗(coreaudiod 再起動等)→ stdout lost
    restoring --> exited: 既定入力が NinjaMic なら restoreUID へ set → 観測 → release → stdout restored|restore-skipped
    exited --> [*]
```

- `restoring` は **EOF からしか入らない**(D13)。`release` を受けた後に EOF が来ても復元しない。
- `restoring` の復元先は `restoreUID` だけ。一覧に無い / 入力を持たない場合は **何もしない**(`restore-skipped`)。選択規則を Swift に持ち込まない(main の `selectPhysical` が唯一)。次回起動の journal 回収が拾う。
- 復元の期限 5 s。期限超過でも release して終わる(責務は journal に残る)。

### 3.3 Route(変更なし)

Route の 5 項目状態・`derive`・View は前設計 図3 のまま。変わるのは port の**効果の実行内容**だけ(§4)。

---

## 4. 効果の実行(port)— 効果の種類は増やさない

| 効果 | 現行 | 本設計 |
|---|---|---|
| `recover` | journal 読み | 同じ |
| `observe` | `status` | 同じ。**ただし保持者を持っているのに保持者が `release` 前に終端していたら** `failed-terminal('audio_route_lease_lost')` を返す(観測の一部として「鍵を失った」を報告) |
| `save-journal` | 書く | 同じ |
| `set-input(enter, restoreUID)` | `set-default-input ninja` | **保持者が無ければ spawn し `held` を待つ** → `set-default-input ninja`。busy / unsupported なら `failed-terminal`(`enter` 失敗 = 有限回再試行) |
| `set-input(restore)` | `set-default-input physical` | 同じ → 終端後に保持者へ `release\n` を送り stdin を閉じる(結果は待たない) |
| `clear-journal` | 消す | 同じ |

`Effect.set-input` に `restoreUID` を足す(`derive` 手順 13 で `target.uid` が手元にある)。model の分岐は増えない。
`failed-terminal` の扱いは現行どおり: `observe` 失敗は `blocked` → `fault` → Speak が送出許可を失効し OFF を要求 → `set-input(restore)` → `idle`。
「保持者が死んだら送出を止めて戻す」は**新しい遷移ではなく、既存の観測失敗の遷移**で表す。

### 4.1 シーケンス 正常 ON → OFF

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant P as Port
    participant K as Holder
    participant H as AudioSetup
    participant V as Driver
    participant C as CoreAudio
    S->>R: ON
    R->>P: save-journal(restoreUID)
    R->>P: set-input(enter, restoreUID)
    P->>K: spawn hold restoreUID
    K->>V: nmil acquire(nonce)
    V-->>C: PropertiesChanged(canBeDefault input)
    K->>V: canBeDefault(input) readback
    K-->>P: held
    P->>H: set-default-input ninja
    H->>C: set
    H-->>P: close
    P-->>R: set-terminal
    R->>P: observe
    P-->>R: NinjaMic
    R-->>S: ready
    S->>R: OFF
    R->>P: set-input(restore)
    P->>H: set-default-input physical
    H-->>P: close
    P->>K: release + stdin close
    K->>V: nmil release
    V-->>C: PropertiesChanged(canBeDefault input)
    P-->>R: set-terminal
    R->>P: observe
    P-->>R: physical
    R->>P: clear-journal
    R-->>S: restored
```

### 4.2 main が通訳中に SIGKILL

```mermaid
sequenceDiagram
    participant M as Main
    participant K as Holder
    participant V as Driver
    participant C as CoreAudio
    participant B as Bootstrap
    M-xK: 死(stdin の書込み端が閉じる)
    K->>K: EOF を検知
    K->>C: 既定入力を観測
    C-->>K: NinjaMic
    K->>C: set-default-input restoreUID
    K->>C: 再観測
    K->>V: nmil release
    K-->>K: 終了(journal は残る)
    B->>B: 次回起動 recover → journal open → observe → 既に物理入力 → clear-journal
```

### 4.3 保持者だけが死ぬ(通訳中)

```mermaid
sequenceDiagram
    participant S as Speak
    participant R as Route
    participant P as Port
    participant K as Holder
    participant V as Driver
    K-xP: close(release 前)
    R->>P: observe(2 s 周期)
    P-->>R: failed-terminal(lease_lost)
    R-->>S: fault(送出許可を失効)
    S->>R: OFF
    R->>P: set-input(restore)
    P-->>R: set-terminal
    R-->>S: restored
    Note over V: リースは TTL 10 s で失効(通知なし)
```

### 4.4 クラッシュ後の起動が旧保持者の復元と重なる

```mermaid
sequenceDiagram
    participant B as Bootstrap
    participant R as Route
    participant P as Port
    participant K as OldHolder
    participant C as CoreAudio
    B->>R: 起動 → recover(journal open)
    K->>C: (復元中)set-default-input restoreUID
    R->>P: observe
    P-->>R: NinjaMic または物理入力
    R->>P: set-input(restore)(必要なら)
    Note over R,K: 両者の復元先は物理入力。順序が入れ替わっても最終状態は物理入力
    K->>K: release → 終了
    R->>P: clear-journal
```

### 4.5 アプリ不在で Bluetooth が切れる

```mermaid
sequenceDiagram
    participant BT as Bluetooth
    participant OS as macOS
    participant V as Driver
    BT-xOS: ヘッドセット消滅
    OS->>V: canBeDefault(input) / (output) / system
    V-->>OS: 0 / 0 / 0(リース無し)
    OS->>OS: 他の候補(内蔵マイク・内蔵スピーカー)を選ぶ
```

---

## 5. 図5. 時間と期限

```mermaid
gantt
    title 期限の長さ比較(同一原点へ正規化)
    dateFormat X
    axisFormat %s
    section driver
    リース TTL 10s            :t, 0, 10
    保持者 renew 周期 2s      :n, 0, 2
    section 保持者
    acquire→held 上限 2s      :a, 0, 2
    EOF 後の復元上限 5s       :e, 0, 5
    section Route
    一操作 5s(enter は spawn 込み) :r, 0, 5
    active 中の観測周期 2s     :p, 0, 2
    起動回復 15s               :b, 0, 15
```

| 重なり | 判断 |
|---|---|
| TTL 10 s > renew 2 s × 4 | 保持者が 3 回連続で renew を落としても資格は保つ(coreaudiod の一時停止に耐える) |
| Route 一操作 5 s ⊃ acquire 2 s + set 応答 | enter の spawn を同じ 5 s の中に置く。超えたら `uncertain`(現行と同じ回収) |
| active 観測 2 s ≦ TTL | 保持者の死は最悪 2 s + 観測 1 回で fault になる。資格が消える(10 s)より先 |
| EOF 後の復元 5 s < TTL 10 s | 復元中も資格が生きている(HAL-3 が「切り替える」側でも競合しない) |
| 起動回復 15 s > 旧保持者の復元 5 s | 起動回復が旧保持者の復元を待てる(busy は enter 側だけの話で recover には無関係) |

**設計の沈黙 TIME-2**: 保持者の spawn(Swift helper 起動)の実測時間は未計測。dev の swiftc リビルドは `prepare` で先に済ませる(現行と同じ)。

---

## 6. 図6. lock 順と直列化

```mermaid
flowchart TB
    subgraph APP["アプリ側"]
        I["Route intent(最新要求)"]
        Q["Route 調停(未終端効果 ≤ 1)"]
        PH["port: 保持者ハンドル(0..1)"]
        SH["audio-setup 短命(set / status)"]
        I --> Q --> PH
        Q --> SH
    end
    subgraph DRV["driver 側(非 RT)"]
        CTRL["control mutex(client 登録・Start/Stop)"]
        LM["lease mutex(nmil / canBeDefault getter)"]
        NOTE["PropertiesChanged は両 mutex 解放後"]
        LM --> NOTE
    end
    subgraph RT["driver 側(RT)"]
        ADM["device admission(計数。排他ではない)"]
        REG["context 別領域(1 領域 1 writer)"]
        SLOT["slot seqlock(odd/even)"]
        ADM --> REG --> SLOT --> RD["reader 1-pass 合算"]
    end
    SH --> OS["CoreAudio 設定"]
    PH -->|"stdin"| K["hold"]
    K -->|"property"| LM
```

| 機構 | 守る対象 | 消すと壊れる挙動 |
|---|---|---|
| Route 未終端効果 ≤ 1 | OS 設定操作の順序 | OFF 後に古い ON が成立する |
| driver lease mutex(control mutex と**入れ子にしない**) | リース状態の read-modify-write | 二重 acquire / 通知の取りこぼし |
| device admission の**計数** | Stop/Remove 時の in-flight callback の排水 | 旧 callback が次の device 寿命へ PCM を混ぜる |
| context 別領域 | 書き手同士の非干渉 | 読み手の無音 WriteMix が通訳音声を消す・拒否する(実地 2026-09-19) |
| slot seqlock | frame snapshot の整合性 | channel が混ざった音 |

消すもの: device 全体の排他 `admit_mix`(CAS `OPEN→OPEN+1`)/ 1 slot 内の contributor 探索(枠の取り合い)/ volume・mute control。
据え置き(混ぜない): writer 所有権 `nmws` / `nmwd` / `nmwr`(D7 は次の版)、channel・format・latency・UID、client 寿命の再設計。

**設計の沈黙 HAL-1(一部埋まった)**: in-process で 2 context を並行に呼ぶと `nmby` で書き手が拒否される(runlog §3)。
実 HAL が同じ interleaving で呼ぶかは未確定だが、**排他を計数に変えれば interleaving に依らず拒否は起きない**。残りは計数で確定する。

---

## 7. 図7. 配備と依存

```mermaid
flowchart LR
    subgraph PRODUCT["製品プロセス群"]
        MAIN["Electron main"]
        HOLD["audio-setup hold(ON 区間だけ生存)"]
        SETUP["audio-setup(短命)"]
        PLAY["audio-play"]
        DISK[("復元 journal")]
        MAIN -->|"stdin pipe(書込み端は main だけ)"| HOLD
        MAIN --> SETUP
        MAIN --> PLAY
        MAIN --> DISK
    end
    subgraph AUDIO["macOS 音声サービス"]
        CA["coreaudiod"]
        DRIVER["NinjaMic 0.1.6"]
        CA --- DRIVER
    end
    HOLD -->|"nmil / canBeDefault"| CA
    SETUP -->|"設定 API"| CA
    PLAY -->|"出力 IO"| CA
    MEET["会議アプリ(入力専用 or 全二重)"] -->|"入力 IO"| CA
```

| 単一障害点 | 影響 | 必須の事実 |
|---|---|---|
| main | 保持者が EOF で復元 | 保持者の stdout に `restored` / `restore-skipped`(次回起動が読める場所には残さない。journal が正) |
| 保持者 | 資格が TTL で失効。復元の安全網を失う | main は `observe` で `lease_lost` を受ける |
| coreaudiod | リース消滅・資格 0 | 保持者の renew 失敗 → `lost` → main は fault |
| driver(旧版) | `nmil` 不在 | 保持者が `unsupported` → enter 失敗 `audio_route_driver_outdated`。起動時の `planNinjaMicInstall` も `update` |

**設計の沈黙 DEPLOY-2**: 保持者の stdin 書込み端が **main 以外に継承されない**ことは実装で保証する(`stdio: ['pipe','pipe','pipe']`、
他 helper の spawn に `detached`/継承を使わない)。継承されると EOF が来ない。テストは作業書 C4。

---

## 8. driver 側の契約(`nmil` と資格)

| selector | scope | element | Get | Set | 型 |
|---|---|---|---|---|---|
| `nmil`(0x6e6d696c) | Global | Main | 状態 snapshot 16 B | acquire / renew / release 24 B | `kAudioServerPlugInCustomPropertyDataTypeCFPropertyList`(CFData)、qualifier None |
| `dflt` canBeDefault | Input | Main | `lease active ? 1 : 0` | 不可 | u32 |
| `dflt` canBeDefault | Output | Main | 0 | 不可 | u32 |
| `sflt` canBeDefaultSystem | Input / Output | Main | 0 | 不可 | u32(input は HAL が非公開。返しても届かない) |
| `dflt` / `sflt` | Global / 他 element | — | `HasProperty=false`、Get/Size は `UNKNOWN_PROPERTY` | — | SDK 契約どおり非対応 |

Get 16 B(little-endian): `u32 version=1 | u32 status(0 free / 1 active) | u64 remaining_ms`。nonce は返さない。
Set 24 B: `u32 version=1 | u32 command(1 acquire / 2 renew / 3 release) | u8[16] nonce`。
結果: `NO_ERR` / `nmlb`(busy: 別 nonce の有効リース)/ `nmlx`(renew・release の nonce 不一致または失効)/ `BAD_PROPERTY_SIZE` / `ILLEGAL_OPERATION`(version・command 不正)。
時計は `mach_absolute_time`(sleep 中も進む単調時計)。TTL 10,000 ms は driver 定数で、client は延長できない。

`HasProperty` / `GetPropertyDataSize` / `GetPropertyData` / `SetPropertyData` / `IsPropertySettable` は**同じ address 妥当性関数**を通す(前任の草案は `GetPropertyData` だけで scope 分岐していた。それが「宣言値のテストが 1 件も無い」状態の直接原因)。

### 8.1 D15 リング(概要。詳細は前設計 図8 §A の「候補 2」)

- 領域 `R=4`(現行の `CONTRIBUTIONS` と同数)× 16,384 frames × 128 B = 8 MiB。領域の所有者表 `region_owner[R]: AtomicU64`(context id | 世代)。
- WriteMix: 自分の領域を線形探索(R 件)。無ければ空き領域を CAS で取る。無ければ `region_overflow` を数えて捨てる(黙らない)。
- 1 領域 1 writer なので slot の seqlock に writer 同士の競合が無い。同じ context が並行に呼ばれる想定外のケースは reader が torn として無音にする。
- 領域の解放: `RemoveDeviceClient` の retire 完了後(既存の排水待ち)。Stop では解放しない(再開で同じ領域)。
- ReadInput: R 領域の同一 frame を 1-pass で読み、公開済み(token・frame・mute epoch・seq)の寄与だけ合算。
- device admission: `compare_exchange(OPEN, OPEN+1)` → phase が OPEN なら `+1`(CAS loop、排他しない)。Stop/Remove の排水は現行どおり。
- 計数(read-only `nmdc`、固定長 128 B): admit 失敗理由別 / ring write 失敗理由別 / region overflow / reader 非公開理由別 / callback 同時数の最大(device・context)。

---

## 9. 不変条件と検査

`wantsOn` 等の導出は前設計 §C と同じ。RA-10〜16 は不変。

| ID | 利用者から見える形 | 機械で言える形 | 検査 |
|---|---|---|---|
| RA-20 | アプリ不在時に NinjaMic が既定出力・警告音・既定入力に選ばれない | driver: リース無しで `canBeDefault(input)=0`、output=0、system=0。scope 無視の変異で RED | driver property test(cargo)+ ABI harness(`lease` mode)+ 実機 BT 切断 |
| RA-21 | 通訳中は既定入力に切り替えられる | driver: acquire 後だけ input=1。app: `set-input(enter)` の前に `held` を観測 | driver property test + `audioRouteGhost.test.ts` |
| RA-22 | 誰も奪えない・誰でも取れない | driver: active 中の別 nonce acquire は busy、失効後の renew は復活しない、同 nonce は冪等 | driver property test |
| RA-23 | main が生きている間に保持者は既定入力を変えない | 保持者は EOF からしか `restoring` へ入らない。`release` 後の EOF では変えない | `audioRouteGhost.test.ts`(T42/T48)+ `audioSetupHold.test.ts`(実 helper × 導入済み driver: held→release、EOF not-ninja、busy。2026-09-20)|
| RA-24 | main が死んだら数秒で生声に戻る | EOF → NinjaMic なら restoreUID へ set → 観測 → release。復元先は restoreUID だけ | `audioRouteGhost.test.ts`(T43/T44/T48b)+ `audioSetupHold.test.ts`(renew 12.5 s、EOF 経路)/ 実機 SIGKILL(runlog §6) |
| RA-25 | 保持者が死んだら「送出中」を維持しない | active 中の `observe` が `lease_lost` を返し `fault`。journal は保持 | `audioRouteGhost.test.ts` |
| RA-26 | 旧 driver では開始しない | `nmil` 不在 → enter 失敗 `audio_route_driver_outdated`。`planNinjaMicInstall(build 6)` は `update` | `audioRouteGhost.test.ts` / `ninjaMicIdentity.test.ts` |
| RA-27 | 音量・ミュートで通訳音声が消えない | driver: volume/mute control が object model に無い。Read Input に gain を掛けない | driver property test + 実機 `VolumeScalar` 読み |
| RA-28 | 全二重の読み手が参加しても通訳音声が消えない | driver: 2 context 並行 WriteMix で書き手の拒否 0、読み手の合算に書き手の寄与が残る | ABI harness(`concurrent` mode)+ cargo ring test + 実機 `audio-record` 15 回 |
| RA-29 | 無音の原因を driver の計数で言える | `nmdc` が admit / write / region / reader の失敗理由別件数を返す。全部 0 で無音なら driver 外 | ABI harness + 実機 |

探索器(BFS)の環境状態に足すもの: `lease(nonce, expiresAt)` / `holder(alive, releaseSent, stdinOpen)` / `eligibility(input)`。
ghost の `set-default-input NinjaMic` は **資格 0 なら `ok:true` で no-op**(実測した HAL の振る舞い。Teams Audio で確認)。

---

## 10. 閉じない範囲(明記)

| 経路 | なぜ閉じないか | 何が拾うか |
|---|---|---|
| 親と保持者の同時死 | 復元する主体が無い | 次回起動の journal 回収。資格は TTL で失効 |
| 親が生きたままハング | EOF が来ない | watchdog は Speak 側(既存)。保持者は renew を続ける |
| 資格 0 でも既に選ばれた既定が自動で戻らない(HAL-3) | OS の挙動 | Route / 保持者 / 次回起動 |
| 利用者が Audio MIDI 設定で NinjaMic の音量を触る | D14 で control が無くなるので**触れない** | — |
| Chromium が入力を「特定デバイス固定」にしている | 既定入力に追従しない(前設計の限界 1) | S6-14 経路ヘルスの案内 |

---

## 11. 前任の単純化 4 点の再検討(結論: 4 点とも維持、1 点を更に削る)

1. **guard = リース保持 + 親の死のときの復元**: 維持。加えて**復元先の選択規則を Swift に持たせない**(restoreUID 1 本、無ければ skip)。Astra の「共通 fixture で両実装の規則不一致を検査」は不要になる。
2. **flock 無し**: 維持。二重偶然(coreaudiod 再起動 + 旧保持者復元中)の帰結は「物理入力 → 物理入力」で無害(図 4-4)。
3. **driver に timer 無し**: 維持。expiry の通知は無いが、通常経路(release)で通知され、異常経路は TTL で自然失効する。
4. **nonce だけ**: 維持。PID は Host 要求で 0 になりうる(SDK ヘッダ)。

追加で削ったもの: guard の journal 読み(引数化)/ `prepared` イベント / `enter`・`restore` コマンド(保持者は set をしない)/ operationId の往復。

---

## 関連

- [AUDIO-ROUTE-RECONCILER-2026-09-18](AUDIO-ROUTE-RECONCILER-2026-09-18.md) — Route の 5 項目状態・RA-10〜16・図8(リングの保存則)
- [RUNLOG-VMIC-DELIVERY-2026-09-19](../runlogs/RUNLOG-VMIC-DELIVERY-2026-09-19.md) — 本設計の前提になった実測
- [WORKPLAN-VMIC-2026-09-19](WORKPLAN-VMIC-2026-09-19.md) — コミット単位の作業書
- driver 外部仕様の正本は `../../../drivers/docs/SOFTWARE-SPECIFICATION.md`(作業書 D 段で §8 をそこへ移す。本書は proposal)
- [PRINCIPLES CORE-3](../PRINCIPLES.md#core-3) / [AP-100](../ANTIPATTERNS.md#ap-100)
