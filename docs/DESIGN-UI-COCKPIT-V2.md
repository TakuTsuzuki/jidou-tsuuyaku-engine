# DESIGN-UI-COCKPIT — コクピットUIの設計と決定の経緯

> **役割**: UIの情報設計・操作アクセス経路・未実装フェーズのオーナー。
> **実装済みの振る舞いは [SPECS.md](SPECS.md) S21〜S26 が正**(本書は決定の経緯と設計意図)。
> **更新条件**: UIの構成・操作設計を変えるとき。実装したら SPECS へ行を足す。
> **読み方**: §2(IA)と §2.7(操作アクセス経路の設計原則)だけで実装の大半に足りる。
> §1・§9.2・§11 は決定の経緯([CORE-0b](PRINCIPLES.md#core-0b) の「前提」に相当)。
>
> **状態(2026-09-03)**: §2〜§4・§10 は S21〜S26 として実装済み。
> §7(字幕レール・background動作・surface分離)は S60 として実装・実Electron検証済み。
> §8(オフライン劣化)は S24 として**予約・未実装**。
> §3(画面共有セーフティ)は S22-1 として実装当日に**廃止**
> ([archive/SPECS-retired.md](archive/SPECS-retired.md))。
> `COMMERCIAL-SPEC.md` は**未作成**(構想のみ。本書中の参照は保留の意)。
>
> **多言語UI改訂状態**: 2026-08-21 最終独立監査 GPT 3/3 + K3 GO（BLOCKER 0 / P1 0）・TDD着手可・実装/実音声評価未着手。

## 改訂の経緯

> 2026-08-10 起草。
> **v1.1 2026-08-10 ユーザーレビュー反映**: ①右パネルは**リアルタイム議事録のみ**
> (話者パネル・「いまの翻訳」カードは削除。最新訳は発話ログ最下部で追う)
> ②左サイドバーは**上下貫通**(Macのメモ.app型。ヘッダーは右側領域のみ)
> ③**Inkdown連携は廃止**(ローカルアプリ連携のため商用版で不要とユーザー判断)。
> **v1.2 2026-08-10 追反映**: ④設定画面の再構成(§10。Inkdown削除+現在のマイク等の
> デバイス状態表示を新設)。
> **v1.3 2026-08-10**: ⑤SpeakBar の配置を再検討(ヘッダー直下案→撤回)し、
> **発話ログカラム下端の「固定ドック」**に確定(§2.5 に3案比較の設計判断を記録)。
> **v1.4 2026-08-10**: ⑥カラム境界(サイドバー|中央、発言ログ|議事録)を
> **ドラッグでリサイズ可能**に(§2.6。幅は永続化、最小幅未満で折りたたみへスナップ)。
> **v1.5 2026-08-10(実装時のユーザーフィードバック=macOS標準準拠)**:
> ⑦パネル開閉は矢印ボタンをやめ**ヘッダー両端のmacOS標準トグル**(sidebar.left /
> sidebar.trailing相当のSVGアイコン)へ。各パネルは表示/非表示の2状態(48px折りたたみ
> ストリップは廃止) ⑧サイドバーを**メモ.app型**に: フォルダ(すべての会議+ユーザー
> フォルダ)で整理し、右クリックのネイティブメニューで**名前を変更/フォルダへ移動/
> Finderで表示/ゴミ箱へ入れる**(削除はTrash=可逆)、ダブルクリックでinlineリネーム。
> メタは userData/history-meta.json(会議本体のmd/wavは無改変)。実装仕様は SPECS.md
> S26-5(v3)/S26-6 が正。
> **v1.6 2026-08-10(同上)**: ⑨ヘッダーの情報設計を確立(SPECS S26-7が正):
> 左端=セッション操作の因果順(**● 開始が先頭**→同時通訳→言語)、右端=状態+補助。
> 低頻度操作(スレッド更新/議事録書き出し)は「…」ネイティブメニューへ収納、
> アプリ名表示と絵文字アイコン(🔄🛡📝)は全廃。
> **v1.7 2026-08-10**: ⑩操作アクセス経路の設計原則を§2.7に明文化(SPECS S26-8が正)。
> **v1.8 2026-08-10**: ⑪**共有セーフモード(§3.2-1の🛡トグル)は撤回**(ユーザー判断):
> サイドバー非表示+contentProtection(既定ON)と機能重複し第3のモードは混乱の元。
> §3の画面共有セーフティはcontentProtection(S22-2)一本に単純化。
> ⑫全域のテキスト用右クリックメニュー(選択→コピー/編集欄→カット等)と
> 発言ログセグメントの右クリックコピーを追加(S26-8⑥⑦)。
> **v1.9 2026-08-10**: ⑬**ペインメニューの階層フォールバック**(S26-8⑧⑨⑩):
> 発言ログ・議事録パネル上の右クリックは「オブジェクト→ペイン→グローバル
> (新しい会議/設定…)」の3層メニューを必ず出す(無反応の禁止)。各ペインヘッダに
> 「…」を置き同一メニューを左クリックでも開ける。メモ.app同様、本文中のどこからでも
> 保存・設定へ移行できる冗長性を規範とする。
> **v1.10 2026-09-01**: ⑭headerの操作と状態を再分離。Commercialの未認証状態を
> `ログイン` / `ログイン後に利用状況` / `モード: ローカル` /
> `クラウド利用: ログイン後に確認`の4 capsuleで表す設計を撤回。非操作の
> `ローカル処理`+唯一の`Login`操作へ集約する。録音/同時通訳は囲い付きチップと
> ON/OFF文字の二重表示をやめ、ラベル+スイッチへ統一する。狭幅は意図的な複数行とし、
> 折り返しによる偶発的なボタン列を作らない(SPECS S26-7(v3))。
> **v1.11 2026-09-03(ユーザー決定)**: ⑮会議中の主表示を、全機能を常時見せるコクピットだけでなく
> **相手の原文+自分向け訳に集中した縦長の字幕レール**として提供する。明示起動は本体を表示し、
> ウィンドウを閉じてもsessionは継続でき、字幕レールだけでも使える。session状態とsurface状態を
> 別の軸にし、window生成が二重captureを始める設計を禁止する。⑯themeはdark固定を撤回し、
> macOS appearanceへ自動追従する。彩度の低いgraphite/warm-neutral、1色のaccent、hairline、
> わずかな面の明度差で階層を作り、虹色・発光・大面積gradient・装飾的なAI表現を使わない。
> ⑰v1.10の録音/同時通訳の常設switchも撤回し、native overflowへ収納する。実行中だけ小さな
> semantic indicatorを残し、主操作「開始」と言語選択へ視線を集中させる。
> 位置づけ: **商用化仕様書(COMMERCIAL-SPEC.md、別スレッド執筆中)のUI章の詳細版**。
> 課金UI(プラン画面・残量表示)は本書では**枠の確保のみ**行い、詳細は仕様書側に委ねる。
> 主参考: **Kanary Voice**(https://kanary.download/ja/voice、キャプチャ
> `../../confidential/references/commercial-ui/kanary-voice-ui.png` ※root秘匿領域・Git追跡外)。
> 補助参考: Aqua Voice(左ナビ構造)・Nani!?(設定+課金動線)。詳細は COMMERCIAL-BRIEF.md §2。
> 全体思想: **シンプルさ最優先**。参考アプリの機能を足すのではなく、現行機能を**全維持**したまま
> 構造だけを商品らしく組み替える。

## 0. 参照文書と用語

- 要求: [REQUIREMENTS.md](REQUIREMENTS.md)(本書は特に R9 LiveMinutes / R16 話者分離 /
  R18 録音 / R19 通訳2方式 / R20 スレッド初期化 / R22-3 再生ハイライト / R23 言語対称性 /
  R24 資料注入に触れる)
  - 注: 依頼文の「R20議事録」は ID 対応上 R9(リアルタイム議事録)+S5/S12(保存)を指す。
    R24 は本体リポジトリ側で追記済み(2026-08-09。本ワークツリー分岐後のため未反映)の
    「資料コンテクスト注入」であり、本書はその内容を前提に UI の枠を設計する
- 実装仕様: docs/SPECS.md(現UIは S3 発言ログの2直交軸 / S13 スレッド初期化 / S15-2 文ハイライト /
  S18 スクロール・カラオケ)。**本書の新規挙動は実装前に SPECS.md へ S21〜S26 系として登録する**
- 現行実装: src/renderer/src/App.tsx、components/(HeaderBar / TranscriptPane / LiveMinutesPane /
  SpeakBar / SettingsModal / SetupGuideModal)、style.css
- 「仮想マイク」= S6-1 で解決されるAI音声注入口(実体は S30-14 で NinjaMic 16ch に一本化。
  本書は「仮想マイク」と表記し特定製品名に依存しない)

## 1. 現行コクピットUIの棚卸し(刷新後も全機能維持)

現行は「ヘッダー / 中央1カラム(発言ログ+LiveMinutes縦積み) / 下部SpeakBar」+モーダル2種。

| 現行画面要素 | 実装 | 対応仕様ID | 刷新後の行き先 |
|---|---|---|---|
| 🔄 スレッド更新(確認ダイアログ付き) | HeaderBar | R20 / S13-1 / S26-7 | 低頻度操作として常設せず「…」ネイティブメニューへ収納(履歴設計 §4 により「初期化=現セッションの保存完了+新セッション開始」の意味づけを明確化) |
| `相手の言語`→`自分の言語`の常設2 select | HeaderBar | S1-1 / S11-1 / R23 | profileの使用言語を候補にし、1 select変更は編集対象fieldだけを更新する。same-language pairも選択可能。mode/opener/popoverは置かない。ライブ切替・訳バックフィル S11-2 は維持 |
| ● 開始 / ■ 停止 | HeaderBar | R1〜R9 起点 | セッション操作群の先頭。画面で唯一の高emphasisボタンとする |
| 音声保存 / 同時通訳 | HeaderBar | S47 / R19 v4 / S8-10 | 常設controlから外し「…」ネイティブメニューへ収納する。実行中だけ小さなsemantic dotを表示し、capsule・ON/OFF文字・独立switchを並べない。同時通訳の説明は「翻訳AI音声のみを相手へ送出」とする |
| 📝 議事録(手動エクスポート) | HeaderBar | S12-3 / S5-1 | ヘッダーに維持(自動保存 S12-1 は継続。エクスポート=登録フォルダへの書き出しと再定義。**Inkdown連携は廃止**=§9.4) |
| ⚙ 設定 | HeaderBar | S2-9 / S2-10 | ヘッダーに維持 |
| 処理状態・利用状況・認証操作 | HeaderBar | S26-7 / S54 | 状態はplain label、操作は1つのbutton。契約・mode・将来操作を複数badgeに分解しない |
| 発言ログ(表示形式×発話者の2直交軸) | TranscriptPane | S3-1〜S3-9 | **中央カラム**へ。全縦を占有(ユーザー決定)。表示filterは両laneの保存データを変更しない |
| partial グレー表示・訳プレースホルダ | TranscriptPane | S3-6 / S3-2 | 維持 |
| stick-to-bottom+↓ボタン | TranscriptPane | S18-2 | 維持(中央カラムへ継承) |
| ペインヘッダ固定(2軸表示controlを常時表示) | TranscriptPane | S18-3 | 維持 |
| 話者ラベル(me / S1 / S2 / S?) | TranscriptPane | S10-1〜S10-4 | 維持(発言ログ内の表示のみ。集計パネルは見送り=§5) |
| Live Minutes ペイン | LiveMinutesPane | R9 | **右パネル**へ移設し構造化(§6)。currentIssue/points/decisions/openQuestions のデータは互換維持 |
| SpeakBar idle(PTTヒント+ドラフト入力→Enter発話) | SpeakBar | S4-1 | **発話ログカラム下端の固定ドックへ**(§2.5 v1.3。機能は無変更) |
| SpeakBar recording/translating(partial表示) | SpeakBar | R6/R7 / S8-9 | 維持 |
| SpeakBar speaking 文ハイライト(済/再生中/未) | SpeakBar | R22-3 / S15-2 | 維持 |
| SpeakBar live カラオケ2段表示 | SpeakBar | S18-1 | 維持。**live 中の説明文言「原声+AI訳を送出中」も R19 v4 へ修正**(§9.3) |
| ⚠︎ 相手に未送出(仮想マイク経路警告) | SpeakBar | S8-4改2 | 維持(ヘッダーの経路ヘルス表示 R11-2 に将来統合) |
| 設定モーダル(APIキー/PTTキー/会議ブリーフ/用語集/保存先) | SettingsModal | S2-9 / S2-10 | **§10 の節構成へ再構成**: アカウント枠+音声デバイス状態表示を新設、**Inkdown連携トグルは削除**(§9.4) |
| セットアップ診断モーダル | SetupGuideModal | S6-7 | 維持(設定内導線のまま) |

**不変条件の再確認**: 本刷新は renderer の情報設計のみを対象とし、音声経路(キャプチャ層神聖・
タップ方式・仮想マイク切替)、IPC 定数(src/shared/ipc.ts)、APIキーの main 専有、R23 言語非
ハードコードには一切触れない。純関数(transcriptView / playbackPosition / micResolve 等)は
テストごと無改修で流用する。

## 2. 新IA: 3カラム構成(ユーザー決定の骨格)

### 2.1 全体ワイヤーフレーム(通常時・Listen中)

左サイドバーは**上下貫通**(Macのメモ.app型)。ヘッダー・コンテンツはサイドバーの
右側領域に収まる。**SpeakBar は発話ログカラム下端の「固定ドック」**(v1.3。設計判断の
経緯と3案比較は §2.5): 最新の相手発話(stick-to-bottom でログ末尾)の真下に自分の
発話状態が並び、注視点が1箇所に集まる。

```
┌──────────┬─────────────────────────────────────────────────────────────┐
│ ◀ 履歴    │ ヘッダー [🔄] 自動通訳くん [日本語 ⇄ English・字幕][変更][同時◯–●] │
│ [🔍検索] │  [🛡][🪟] (LLM:OpenAI)(status…)  [📝][⚙]          [■ 停止]    │
│ ┌──────┐ ├──────────────────────────────────┬──────────────────────────┤
│ │今日   │ │  発言ログ [訳＋原文|原文] [両方|相手のみ|自分のみ] │ リアルタイム議事録 │
│ │▸Q3計画│ │ ┌──────────────────────────────┐ │           [コピー][再生成] │
│ │ 25:30 │ │ │ S1  こんにちは、今日は…       │ │  いまの論点: …            │
│ ├──────┤ │ │     Hello, today we…         │ │  概要: …                  │
│ │昨日   │ │ │ me  では見積もりの話を…       │ │  主張:                    │
│ │▸Acme社│ │ │     Then, about the quote…   │ │   S1 …                   │
│ │ 31:15 │ │ │ S2  (en訳を生成中…)          │ │   me …                   │
│ ├──────┤ │ │ …                            │ │  決定事項: …              │
│ │過去7日│ │ │ (最新の原文+訳がここへ流れる)  │ │  アクションアイテム: …     │
│ │▸定例  │ │ │                          [↓] │ │  未解決の問い: …          │
│ └──────┘ │ ├──────────────────────────────┤ │                          │
│          │ │ 🎙 me ●聞いています…/カラオケ  │ │ ← 発話ドック(固定・       │
│          │ │ (idle時: ドラフト入力欄)       │ │    スクロールしない)       │
│          │ └──────────────────────────────┘ │                          │
└──────────┴──────────────────────────────────┴──────────────────────────┘
```

- **中央カラム=発言ログが全縦**(ユーザー決定 1)。LiveMinutes を下から追い出したことで、
  縦に伸びる唯一のコンテンツに全高を割く。S18-2/S18-3 はそのまま適用。
  **「いまの翻訳」の専用表示は置かない**(v1.1): stick-to-bottom(S18-2)により最新の
  原文+訳が常に最下部へ流れてくるため、それで足りる。専用の訳ビューが欲しい場面は
  フローティング字幕小窓(§7)に一本化する
- **右パネル=リアルタイム議事録のみ**(v1.1): 「今どういう話が行われているか」を
  構造化議事録(§6)として常時更新表示する。話者パネル・翻訳カードは置かない。
  縦に伸びるためパネル内スクロール
- **左サイドバー=過去ミーティング一覧**(ユーザー決定 3)。上下貫通で、検索を最上部に
  配置。今日/昨日/過去7日/それ以前でグルーピング(Kanary 準拠)。行=タイトル+時間長
  (+日付)。選択で閲覧モード(§2.3)。完全非表示時は右側領域が左端まで広がる
- ヘッダーはサイドバー右側領域に置き、アプリ名はOSタイトルバーに任せる。「■ 停止 / ● 開始」は
  最初に読める最重要位置。狭幅では状態・言語・セッション操作を意図的に別行へ再配置する

### 2.2 各カラムの状態遷移

| カラム | 通常(idle) | 録音中(Listen中) | live中(同時通訳) | 折りたたみ | 完全非表示 |
|---|---|---|---|---|---|
| 左サイドバー(上下貫通) | 履歴一覧+検索 | **自動で折りたたみ**(集中モード。手動で再展開可) | 同左 | アイコン幅(48px)。今日の件数バッジのみ | **0px+トグルも消す**(§3 共有セーフ時は必ずこの状態。右側領域が左端まで拡張) |
| 中央(発言ログ) | 直前セッションの続き or 空状態ガイド | ライブ書き起こし(現行どおり) | 同左+me行はS-T由来 | 不可(常時表示) | 不可 |
| 右パネル(リアルタイム議事録) | 前セッションの議事録 or 空状態 | LiveMinutes 周期更新 | 同左 | パネル全体(→中央が広がる) | 可(表示メニューから) |
| 発話ドック(ログカラム下端固定=旧SpeakBar) | idle表示(ドラフト欄) | phase表示(recording/translating/speaking) | liveカラオケ2段 | 不可 | 不可(通訳状態の可視化は安全上必須=R19) |

閲覧モード(履歴選択時)の中央/右パネルは §4.3。ウィンドウ幅が閾値(初期値 1080px)未満に
なったら右パネルを自動で折りたたみ、左サイドバーをオーバーレイ化する(値は config へ)。
ウィンドウ全体が広くても左右ペインのリサイズで中央だけが狭くなり得るため、発話ドックは
中央ペイン自身のinline sizeを基準にする。中央が520px以下ではドラフト入力を上段、
`逐次通訳する`と`話す`を下段へ折り返し、いずれも画面外・隣ペイン・別controlの下へ入れない。
1013×592、900×592、320×900、200% zoomを固定fixtureとし、開始、同時通訳、相手/自分の言語、
料金、設定、逐次通訳、入力、話すの各controlがviewport内かつcenter hit-test可能であることを検査する。

### 2.3 モード概念: ライブ ⇔ 閲覧

刷新後のコクピットは2モードを持つ(Kanary と同型):

- **ライブモード**: 現行と同一。現在のセッション(録音中 or 停止直後の未初期化スレッド)を表示
- **閲覧モード**: 左サイドバーで過去会議を選択した状態。中央=保存済みトランスクリプト、
  右=保存済み議事録+話者統計。**読み取り専用**(再翻訳・編集は将来)。ヘッダーの
  「● 開始」「同時通訳」等のライブ操作は閲覧中も常に操作可能で、利用者が開始・通訳キー・
  `ライブへ戻る`を明示操作した時だけライブモードへ復帰する。受動的な新規発話の到着では
  閲覧中のfocus、選択、scrollを変えず、「現在のセッション」行の未読件数と`aria-live=polite`の
  `現在の会議に新しい発話があります`をtransitionごとに1回更新する。新着だけで閲覧を強制解除しない
- Listen 中に閲覧モードへ入ってもパイプラインは一切止めない(キャプチャ層神聖)。
  中央の表示を切り替えるだけで、ライブ側の新着はサイドバー先頭の「現在のセッション」行に
  バッジ(未読件数)で示す

### 2.4 「いまの翻訳」の扱い(v1.1 で決定)

右パネルへの翻訳カードは**置かない**(2026-08-10 ユーザー判断: 最新の訳は発言ログの
最下部へ流れてくるので専用表示は不要。右下に置く合理性が薄い)。
専用の訳ビューが必要な場面はフローティング字幕小窓(§7)に一本化する。
`subtitleLine` 純関数(最新相手発話の自言語訳を1つ選ぶロジック)は小窓専用となる。

### 2.5 SpeakBar 配置の設計判断(v1.3 で確定。3案比較の記録)

SpeakBar が表示するものは (1) コンテンツ=自分の発話partial・送出訳カラオケ
(会話タイムラインの一部)と (2) 状態表示=逐次通訳フェーズ、すなわち**「生声が相手に
届いていない区間」の安全表示**(R6/R19)の2種類。後者はスクロールで消えてはならない。

| 案 | 内容 | 判定 |
|---|---|---|
| A) ヘッダー直下の独立バー(v1.2案) | 更新頻度の高い情報を上へ集める意図だったが、stick-to-bottom(S18-2)により**最新の相手発話は常にログ下端**へ流れるため、縦長ウィンドウでは注視点が画面上下に分裂する(近接の原則に反する) | 撤回 |
| B) ログ最終行としてインライン | 「1本のタイムライン」のメンタルモデルは最良。しかし①上へスクロールした瞬間に安全表示が画面外へ消える(R19と相性最悪)②AI送出中も相手finalが挿入され続け(R21)、カラオケを追い読みする行が上下にガタつく | 不採用 |
| **C) 発話ログカラム下端の固定ドック** | チャットアプリのコンポーザーと同型。ログ末尾(最新相手発話)の真下に固定表示: 注視点1箇所+スクロールで消えない+幾何学的に安定。idleのドラフト欄も「ここに書けば me として発話」の位置的意味が通る。live中は S-T がmeセグメントをログへ書く(S17-5)ため、ドックは現在文カラオケのみで役割重複なし | **採用** |

- 見た目は「🎙 me のタイムライン行」としてログのセグメント表示と揃え、フェーズごとの
  色(recording=赤系/speaking・live=アクセント)で状態を示す。表示内容・phase遷移・
  S15-2/S18-1 のハイライトロジックは現行 SpeakBar と同一(コンポーネントの移設+装飾変更)
- ドッグフードで A と比較したくなった場合に備え、レイアウト切替は CSS グリッドの
  配置替えだけで済む構造にしておく(開発用トグル。製品設定には出さない)

### 2.6 カラム幅の調整(リサイズスプリッタ。v1.4)

2つの縦境界は**ドラッグで左右にシーク可能**にする(Macのメモ.app・Finderと同型):

- **境界①: 左サイドバー|コンテンツ領域**、**境界②: 発言ログ|リアルタイム議事録**。
  境界にホバーでカーソルが col-resize に変わり、ドラッグ中はライブでレイアウト反映
- **最小幅**: サイドバー 180px / 発言ログ 360px / 右パネル 240px(初期値。config へ集約)。
  サイドバーは最小幅を下回るドラッグで折りたたみ(48px)へスナップ、さらに引き切ると
  完全非表示(§2.2 の状態と連動)。非表示後はtoolbar buttonまたはView menuで復元し、0px境界の逆dragを
  必須にしない。右パネルも最小幅を下回るドラッグで折りたたみへスナップ
- **ダブルクリックで既定幅へリセット**(境界ごと)
- dragは任意の高速操作であり唯一の経路にしない。各pane headerへ常時表示の`幅`menu buttonを置き、
  `狭くする / 既定幅 / 広くする / 折りたたむ`をsingle-clickで実行できるようにする。増減は32px、
  最小/最大でclampし、dragと同じ永続化reducerを通す。これはWCAG 2.2 SC 2.5.7の非drag single-pointer経路である
- dividerは24×24 CSS px以上のhit areaを持つfocusable `role=separator`とし、visible dividerはmacOS標準の
  thin styleを維持する。`aria-orientation=vertical`、`aria-valuemin/max/now`、対象paneを指す
  `aria-labelledby`/`aria-controls`を持つ。Left/Rightで8px、Shift+Left/Rightで32px、Home/Endで最小/最大、
  Enterでcollapse/直前幅restore、double clickで既定幅にする。変更値はpolite statusへ操作完了時だけ通知する
- paneを完全非表示にしても、残るtoolbarの`サイドバーを表示`/`議事録を表示`buttonとmacOS View menuの同名commandを
  必ず残す。0px境界の逆dragだけを復元経路にしない。button/menu/separatorは同じcommandを呼び、pane非表示中の
  focusが消える場合は復元buttonへfocusを移して理由を1回announceする
- **永続化**: 各カラム幅は UserSettings の UI 状態として保存し、再起動後も復元する
  (§2.2 の折りたたみ/非表示状態と同じ器)。ウィンドウリサイズ時は発言ログ列だけが
  伸縮する(サイドバー・右パネルは固定幅を維持=flex-grow は中央のみ)
- 発言ログ内部の描画は可変幅前提(現行どおり折り返し)。カラオケ・stick-to-bottom は
  幅変更の影響を受けない(isNearBottom は高さ基準)

### 2.7 操作アクセス経路の設計原則(v1.7、S26-8。仕様として全操作に適用)

macOS HIGの定石を本製品の規範として明文化する。**以後、操作を追加する際は必ず本節の
マトリクスへ行を足してから実装する。**

**原則(定石)**

1. **オブジェクト指向の直接操作(名詞→動詞)**: 操作は「その結果が現れる対象の上」に
   置く。ユーザーはまず画面上の対象を見つけ、操作はそこから発見する。
   例: 議事録の書き出しは議事録パネルの上、会議の削除は会議行の上
2. **冗長アクセス経路(redundant access paths)**: 主要操作は最低2経路で提供する —
   (a) 対象上の可視コントロール(左クリック) (b) コンテキストメニュー(右クリック)
   (c) メニュー(…/メニューバー) (d) キーボードショートカット。
   **「右クリックのみ」「メニューのみ」の操作を作らない**(発見可能性の担保)
3. **ホバー/focus露出**: リスト行の副次操作は常時表示せず、pointer hoverまたは行内`focus-within`で
   「…」menu buttonを露出し、Tabで到達可能にする。buttonは非表示中もaccessibility treeから消さず、
   `aria-label="{会議名}のその他の操作"`、`aria-haspopup=menu`、`aria-expanded`を持つ。Enter/Spaceで開き、
   Arrow/EscapeはAPG menu buttonに従う。行上のShift+F10/ContextMenu keyでも同じmenuを開く
4. **クリッカブルステータス**: 状態表示(バッジ・警告)は飾りではなく、クリックで
   その状態を扱える場所へ飛べる入口にする。
   例: LLMバッジ→設定のAPIキー節、経路警告→診断
5. **破壊的操作**: 直接操作には置かず(誤クリック防止)、メニュー経由+可逆
   (Trash)または確認ダイアログのみとする

**全操作×アクセス経路マトリクス**(◎=既存 / ★=本仕様で追加)

| 操作 | 対象上の直接操作(左クリック) | 右クリック | …メニュー | キーボード |
|---|---|---|---|---|
| Listen開始/停止 | ◎ ヘッダー「● 開始」 | — | — | — |
| 同時通訳ON/OFF | — | — | ◎ ヘッダー「…」のnative checkbox | — |
| 字幕レール表示 | ◎ 字幕レールの「本体」/閉じる | — | ◎ ヘッダー「…」 | ◎ ⌃⌥Space |
| pair変更 | ◎ Headerの`相手の言語`→`自分の言語`常設select | — | — | ◎ Tab/矢印、select 1操作=pair+current modeのatomic command |
| 逐次通訳 | ◎ ドラフト欄+🔊 | — | — | ◎ Fn2回/⌥Space |
| 新しい会議(スレッド更新) | ★ サイドバーヘッダの新規会議ボタン(square.and.pencil相当。メモ.appの新規ノートと同位置) | — | ◎ | — |
| 議事録を書き出す | ★ 議事録パネルヘッダ「書き出す」(確定発言がある時のみ活性) | — | ◎ | — |
| 議事録をコピー | ◎ 議事録パネルヘッダ | — | — | — |
| 共有セーフON | ★ サイドバーヘッダのシールドボタン(隠す対象=サイドバー自身の上に置く。原則1) | — | ◎ チェック項目 | ◎ ⌘⇧H |
| 共有セーフOFF | ◎ ヘッダーのインジケータ | — | ◎ | ◎ ⌘⇧H |
| 会議を開く(閲覧) | ◎ 行クリック | — | — | — |
| 会議のリネーム | ◎ 行ダブルクリック | ◎ | ★ 行ホバー「…」→同メニュー | Enter(将来) |
| 会議のフォルダ移動/Finder表示/削除 | ★ 行ホバー「…」ボタン(左クリックで右クリックと同じネイティブメニュー) | ◎ | — | — |
| フォルダ作成 | ◎ サイドバーヘッダ「+」 | — | — | — |
| フォルダのリネーム/削除 | ◎ ダブルクリック+★ ホバー「…」 | ◎ | — | — |
| 設定を開く | ◎ ⚙ボタン+★ LLMバッジクリック(→APIキー節へスクロール) | — | — | ◎ ⌘, |
| 診断を開く | ◎ 設定内ボタン+★ SpeakBar「⚠相手に未送出」クリック | — | — | — |
| パネル開閉 | ◎ pane headerの幅menu/非表示時toolbar button/スプリッタ | — | ◎ View menu | ◎ separatorのEnter/矢印 |
| ライブ表示へ戻る | ◎ バナー+「現在のセッション」行 | — | — | — |

- ★の共有セーフONボタン追加に伴い、ヘッダーの常設ボタン最小化(S26-7)は維持する
  (サイドバーヘッダ内なのでツールバーは増えない。サイドバー非表示中は…メニュー/⌘⇧Hが経路)
- 設定モーダルへの「節ジャンプ」は開くときのスクロール位置指定で実現(APIキー/音声デバイス)

## 3. 画面共有セーフティ(製品要求として設計)

商用上の要求: **画面共有時に過去の会議名・内容・機微情報が映ることを防ぐ**(ユーザー決定 3)。
要求仕様へは R25 系(仮。COMMERCIAL-SPEC 側の採番に従属)として起票する。

### 3.1 脅威の整理(何が映るとまずいか)

| 情報 | 所在 | 深刻度 | 対処 |
|---|---|---|---|
| 過去会議のタイトル・日付・相手名 | 左サイドバー | 高(他社名・商談の存在自体が漏れる) | 共有セーフモードで完全非表示 |
| 過去会議の内容 | 閲覧モード中央/右 | 高 | 同モードで閲覧モードを強制解除 |
| 会議ブリーフ(議題・参加者・用語集)・APIキー設定状態 | 設定モーダル | 中 | 同モード中は設定を開くとブリーフ/アカウント節を伏せる(汎用設定のみ表示) |
| 現在の会議の要約・発言ログ | 中央/右 | 低(いま話している内容そのもの) | 既定では隠さない(オプションで右パネルも隠せる) |
| 状態メッセージ(エラー等) | ヘッダー | 低 | 維持(製品運用上必要) |

### 3.2 仕様

1. **ワンアクション**: ヘッダーの 🛡 トグル+グローバルショートカット(既定 ⌘⇧H、設定で変更可。
   PTTキーとの衝突は fn-listener に触れず Electron の globalShortcut で登録)。ONで即時に:
   左サイドバーを完全非表示(トグルボタンごと)+閲覧モードを強制解除+設定モーダルの機微節を
   マスク。OFFで元のレイアウト(折りたたみ状態含む)を復元
2. **状態の可視化**: ON中はヘッダーの 🛡 がアクセント色に点灯+ツールチップ「共有セーフ中:
   履歴・ブリーフを非表示」。画面上の目立つバナーは置かない(バナー自体が共有画面に映り
   「何か隠している」ことを示すため、点灯のみに留める)
3. **ウィンドウ除外(より強い既定)**: Electron `BrowserWindow.setContentProtection(true)`
   (macOS: `NSWindow.sharingType = .none`)により**コクピット本体を画面キャプチャ・共有から
   除外**できる。これを設定「画面共有にこのアプリを映さない」(既定ON提案、§11 Q2)として
   提供する。ONなら Zoom/Meet の画面共有・録画にアプリが黒塗り/非表示となり、3.1 の全項目が
   原理的に漏れない。🛡 トグルは「アプリを意図的に見せながら履歴だけ隠す」ケース
   (デモ・レクチャー)向けの補完となる
4. **フローティング字幕小窓**(§7)は独立に contentProtection 既定ON(自分専用の字幕であり
   相手に見せる理由がない)
5. **永続化**: 🛡 の状態はセッションを跨いで保存しない(会議が終わったのに隠れたまま
   「履歴が消えた」と誤認する事故防止)。contentProtection 設定は UserSettings に永続化

## 4. 会議履歴のアプリ内閲覧(一覧・閲覧・検索)

### 4.1 現状と課題

S12-1 により停止時に `userData/recordings/<stamp>.wav`、`transcripts/<stamp>.md`、
`minutes/<stamp>.md` を自動保存(stamp=`meeting-YYYYMMDD-HHmmss`)。md は
`renderTranscriptMarkdown`(src/shared/transcriptMarkdown.ts)の
`- **[MM:SS] speaker**: 原文` + `  - 言語名: 訳` 形式。アプリ内から見る手段がなく、
タイトル・時間長・話者などのメタデータも保存していない。

### 4.2 データ設計(既存保存形式との互換)

方針: **md は互換のため従来どおり保存し続け、新たに機械可読のサイドカーを併存させる**
(§11 Q1 で選択肢比較。以下は推奨案A)。

```
userData/
  recordings/<stamp>.wav          … 現行どおり(R18ローテーション対象)
  transcripts/<stamp>.md          … 現行どおり(人間可読・外部エディタ互換)
  transcripts/<stamp>.jsonl       … 新規: TranscriptSegment を1行1JSONで追記保存
  minutes/<stamp>.md              … 現行どおり(MinutesGenerator出力)
  minutes/<stamp>.json            … 新規: 構造化議事録(§6のスキーマ)
  sessions/index.json             … 新規: セッションメタの一覧(下記)
```

- **segments(jsonl)**: スキーマは既存 `TranscriptSegment` そのまま(id/speaker/lang/text/
  translations/isFinal/startMs/endMs)。停止時一括ではなく**final 採択ごとに追記**
  (S19-4 の調停通過点にフックし、⌘Q 時のロスも S12-4 と同水準に抑える)。
  追記は録音と同じ非同期キュー原則(S6-10改: STT経路を同期I/Oでブロックしない)
- **index.json**: 1セッション1エントリ
  `{ stamp, title, startedAt, durationMs, myLang, meetingLang, segmentCount,
     hasMinutes, hasRecording }`(話者パネル見送り=§5 に伴い話者統計は持たない。
     必要になれば jsonl から再集計できるので index には入れない)。
  title は「ブリーフ agenda → 構造化議事録の概要1行目 → stamp の日時表記」のカスケードで決定。
  停止時に更新し、破損時はディレクトリ走査から再構築(index は**キャッシュであり正本は
  各ファイル**とする — 壊れても会議データは失わない)
- **旧セッションの互換読み込み**: index に無い `transcripts/*.md` は起動時走査で発見し、
  md を逆パース(行頭 `- **[MM:SS] speaker**:` の正規表現。`renderTranscriptMarkdown` と
  対になる `parseTranscriptMarkdown` 純関数+ラウンドトリップテスト)してエントリを生成。
  パース不能行は原文のままプレーン表示に落とす(ベストエフォート)
- **検索**: index のタイトル・日付での絞り込み+全文検索は jsonl/md の逐次 grep
  (数百セッション×数千行の規模では全文インデックス不要。1秒未満で走査できる想定。
  遅くなったら SQLite FTS への移行余地を index 設計に残す)
- **削除**: 履歴行のコンテキストメニューから(recordings/transcripts/minutes/jsonl を
  セットで Trash へ)。R18 の容量ローテーションは wav のみ対象のまま(テキストは軽量なので
  自動削除しない)

### 4.3 閲覧モードの画面

- 中央: 保存済みセグメントを TranscriptPane と同じレンダラで表示(2軸の表示切替も有効。
  partial は存在しないので全行 final)。上部に会議メタ(日時・時間長・言語ペア)と
  「📂 mdを開く」「🔊 録音を開く」導線
- 右: minutes/<stamp>.json の構造化議事録。json が無い旧セッションは md をそのまま表示
- 録音再生(波形+シーク、Kanary の上部プレイヤー相当)は**将来枠**(Phase 3)。
  初回リリースは Finder で開くに留める(シンプルさ優先)

## 5. 話者推定パネル(v1.1 で採用見送り)

**右パネルへの話者集計(参加者別の発話回数・比率)は置かない**(2026-08-10 ユーザー判断:
不要。右パネルはリアルタイム議事録に一本化=§6)。

- 発言ログ内の話者ラベル(me / S1 / S2 / S?)は**現行どおり維持**(S10-1〜S10-4 無改修。
  これは削除対象ではない)
- 検討していた集計パネル・話者表示名編集・段階ロードマップ(ch分離集計→T21再校正→
  diarization V2)は本設計から除外する。将来復活させる場合は本書 v1.0(git履歴)の §5 と
  DIARIZATION.md を起点に再設計する。diarization 自体の改善は TASKS.md T21 として
  UI と独立に継続

## 6. 要約パネル(LiveMinutes の構造化)

### 6.1 現状とのギャップ

- ライブ側(R9): `LiveMinutes = {currentIssue, points[], decisions[], openQuestions[]}` を
  LiveMinutesPane が表示
- 確定側(S12-2): MinutesGenerator が md(## 概要 / 主な論点 / 決定事項 /
  アクションアイテム / 未解決・次回への持ち越し)を生成
- Kanary の要約構成: **概要 / 決定事項 / アクションアイテム / 未解決の問い**(+レビュー項目)

既にプロンプト構成は Kanary とほぼ同型であり、**ギャップは「ライブ側にアクションアイテムと
概要が無い」ことと「確定側が非構造化mdである」ことの2点**のみ。

### 6.2 設計

型を1つに統合する(R9 のデータ互換を保ちつつ拡張):

```ts
/** 右パネル要約(ライブ・確定共用)。既存 LiveMinutes の上位互換 */
interface StructuredMinutes {
  overview: string          // 概要(ライブ中は currentIssue を「いまの論点」として先頭に含める)
  currentIssue?: string     // ライブ専用: いま議論している論点(確定時は overview へ吸収)
  points: Array<{ speaker: string; text: string }>  // 既存互換(誰が何を主張しているか)
  decisions: string[]       // 決定事項
  actionItems: Array<{ owner?: string; text: string; due?: string }>  // 新規
  openQuestions: string[]   // 未解決の問い
}
```

- **ライブ側**: LiveMinutesGenerator のプロンプトへ actionItems / overview を追加するだけの
  拡張(周期・トリガは現行維持)。右パネルは overview→決定→アクション→未解決の順で表示し、
  currentIssue は先頭に強調表示(現行の「今のissue」の視認性を維持)
- **確定側**: MinutesGenerator に JSON 出力レーンを追加し `minutes/<stamp>.json` へ保存
  (§4.2)。**md 出力は現行プロンプトのまま維持**(旧セッション互換・外部共有用)。LLM 失敗時は現行どおり
  「生成失敗」注記で md のみ(S12-2)、json は欠損可
- **操作**(Kanary 準拠): 「コピー」= md 整形でクリップボードへ /
  「再生成」= 確定側のみ(閲覧モードで過去会議の要約を再生成→上書き保存。
  オフライン復帰後の後追い生成の口=§8)
- R23: 要約言語は自分の言語設定に追従(現行 MinutesGenerator の lang 引数どおり)。
  R24 の資料注入が入った場合、要約プロンプトへも同じ蒸留物枠組みが乗る(本書では枠のみ)

## 7. 会議を邪魔しない字幕レールとbackground動作

前提(CORE-0b): 通訳中に最も頻繁に必要なのは「相手がいま何と言ったか」と、その直前数件を
短期記憶の外へ退避すること。履歴・議事録・設定は会議後または必要時に本体で見ればよく、
会議中ずっと3カラムを前面へ置く必要はない。一方、明示起動時から小窓だけを出すと初見利用者は
製品全体と開始状態を理解しにくい。そこで本体を標準面、字幕レールを補助面とし、どちらも同じ
process-wide sessionを読むだけにする。

### 7.1 sessionとsurfaceの直交

```text
session: inactive | starting | active | stopping | failed
surface: hidden | main | caption-rail | main+caption-rail
```

- 明示的なFinder/Dock起動は本体を必ず表示する。Dock再activationも本体を復元する
- `Command+W`または最後のwindowを閉じてもmacOSではapp/sessionを終了しない。`Command+Q`だけが
  既存の有界cleanupを通ってappを終了する。表示0枚でもcapture/STT/保存はmain processで継続する
- windowのopen/closeはsurfaceだけを変え、`LISTEN_START`を暗黙に呼ばない。hotkeyの「クイック字幕」
  だけは明示コマンドとして、inactiveなら1回だけStartして字幕レールを表示する
- 二つのwindowは同じstatus/transcript streamを購読するviewであり、音声process・meeting ID・
  billing sessionを作らない。片方のrendererが落ちても音声はmainで継続する(CORE-1/CORE-6)

### 7.2 字幕レールのwindow契約

- 別 `BrowserWindow`: frameless・resizable、既定420×520、最小320×180。`alwaysOnTop('floating')`、
  `visibleOnAllWorkspaces(true, { visibleOnFullScreen: true })`。`showInactive()`で表示し、Zoom/Meetや
  presentationのkeyboard focusを奪わない。`screen-saver` levelはsystem UIまで覆うため使わない
- 最初は現在displayの右端へ16pt余白で置く。移動・resize後のboundsを保存し、display構成変更後は
  `screen.getDisplayMatching`のworkAreaへclampする。画面外の保存値をそのまま復元しない
- `setContentProtection(settings.screenShareProtection)`を本体と同じauthorityから適用する
- toolbar以外はpointer操作を要求しない。上端のdrag region、閉じる、常時前面の状態、
  「本体を開く」を持つ。閉じてもsessionは継続するとtooltipとaccessible nameで明示する
- `Control+Option+Space`を既定のクイック字幕hotkeyとする。登録失敗時は既存shortcutを奪わず、
  本体statusへ「ショートカットを登録できませんでした」と1回だけ出す。既存`Option+Space`の
  逐次通訳hotkeyとは別commandであり、同じgestureへ二つの意味を重ねない
- caption surfaceは同一のself-contained preloadを`--jido-surface=caption`で分岐し、closed command
  (`caption:close` / `caption:open-main`)とstatus/transcript/language snapshotだけを公開する。
  status/transcriptは既存payloadを全rendererへbroadcastし、API key・token・音声PCMは渡さない

### 7.3 表示仕様

```
┌───────────────────────────────────────────────┐
│  エクスポートは今四半期にCSV対応します。          │ ← 自分向け訳・主
│  We're committing to CSV in this quarter.      │ ← 相手の原文・従
│                                                │
│  では価格の確認に進みましょう。                  │
│  Let's move on to pricing.                     │
└───────────────────────────────────────────────┘
```

- **相手レーンだけ**を履歴として表示し、自分の常時文字起こしは既定で混ぜない。通訳送出中だけ、
  最下部の小さな状態行で送出訳を示す。自分専用windowは必要性が実測されるまで追加しない
- 自分向け訳を17px/semiboldの主情報、相手原文を12px/regularの従情報とする。訳がまだ無いpartialは
  原文を主位置に一時表示し、確定訳到着で同じcard内を更新する。言語ペアは本体に追従し、独自selectは置かない
- rendererは最大100発話を保持するが、既定高さでは新しい3件程度だけが見える。下端が最新で、
  縦に伸ばすほど過去が増える。手動で上へscrollしたらauto-followを停止し、新着を勝手に追わず
  `新しい発話 N件・最新へ`を出す。最新へ戻した時だけfollowを再開する
- idleの大きな空状態や設定説明は置かない。開始前は「クイック字幕は待機中」、active無発話時は
  「聞いています」の1行だけ。10秒無発話で全windowを薄くする演出は、見失いや状態誤認を生むため撤回する
- cardを囲いすぎず、group間の余白と1px separatorで履歴を形成する。speaker番号は複数相手が実際に
  確定した場合だけ小さく表示し、内部`S?`やengine名を見せない

### 7.4 視覚言語(theme / material / motion)

- system light/darkへ即時追従し、製品内のtheme toggleは置かない。darkは黒ではなく低彩度graphite、
  lightは純白ではなくwarm-neutralをcanvasにする。accentは低彩度blue 1色に絞り、success/warning/dangerは
  状態の意味がある箇所だけで使う
- gradientは大面積の装飾に使わず、canvas上の2〜3%の明度差とtoolbarのごく薄い縦方向toneだけに限定する。
  glow、紫-青gradient、glassmorphism、星・sparkle・ロボットicon、過剰なpillを禁止する
- 面の階層は`canvas / surface / raised`の3段、境界は半透明hairline、shadowはfloating windowとpopoverだけ。
  controlsを全て枠で囲わず、主action 1つ・通常action・plain stateの3階層を守る
- fontはsystem UI。数字はtabular、本文は日本語/Latinとも行高1.45以上。mainの密度は8pt grid、
  captionは12pt基準。interactive targetは最低28×28pt、keyboard focus ringは色だけでなく2px outline
- motionは120〜180msのopacity/transformに限定し、`prefers-reduced-motion`では無効化する。
  transcript arrivalでlayoutを跳ねさせず、scroll位置をユーザーから奪わない

## 8. オフライン劣化動作のマトリクス

原則(ユーザー決定 5): **ローカルで完結できる部分はオフラインで動く**。クラウド依存部分は
「グレーアウト/キュー/後追い」のいずれかへ明示的に劣化する。判定は「OpenAI 到達性」
(S2-6 のキー検証+実呼び出し失敗)を単一の真実源とし、ヘッダーへ「オフライン」バッジを出す。

| 機能 | オンライン(OpenAIキー有) | オフライン+ローカルLLM(Ollama)有 | 完全オフライン(ローカルLLM無) |
|---|---|---|---|
| 相手ch書き起こし(R2) | ✅ ローカルwhisper | ✅ 同左 | ✅ 同左 |
| me書き起こし(R5) | ✅ ローカルwhisper | ✅ 同左 | ✅ 同左 |
| 発言ログの訳＋原文(R3/R5) | ✅ OpenAI | ✅ Ollama(S2-3 の既存フォールバック) | 🔶 原文のみ+**訳は後追いバックフィル**(復帰時に S11-2 の既存機構で未生成訳を埋める) |
| 逐次通訳(R6〜R8) | ✅ Realtime | 🔶 ローカル段階パイプライン(S8-1 フォールバック: whisper+Ollama+ローカルTTS縮退) | ⛔ グレーアウト(SpeakBar に理由表示) |
| 同時通訳(R19) | ✅ Realtime/simul | 🔶 simulエンジン(S16-4: ローカルLLM翻訳。TTS段が要クラウドのため品質・可否は要実測→当面グレーアウト+理由表示) | ⛔ グレーアウト |
| LiveMinutes(R9) | ✅ | ✅ Ollama(品質注記) | ⛔ パネルに「オフライン中は要約を停止中。停止時に後追い生成できます」 |
| 確定議事録(S12-2) | ✅ | ✅ Ollama | 🔶 md は「生成失敗」注記で保存(現行)→**復帰後に閲覧モードの[再生成]で後追い**(§6.2) |
| 録音保存(R18) | ✅ | ✅ | ✅ |
| 履歴の一覧・閲覧・検索(§4) | ✅ | ✅ | ✅ |
| 話者分離(S10) | ✅ ローカル埋め込み | ✅ | ✅ |
| フローティング字幕(§7) | ✅ | ✅(訳は Ollama) | 🔶 原文のみ |
| 会議ブリーフ・設定 | ✅ | ✅ | ✅(APIキー検証のみ不可) |

- **キュー/後追いの実装原則**: オフライン中に「未生成の訳・要約」を新規キューとして
  持たない。訳は S11-2(未生成ターゲットのバックフィル)、要約は §6.2(再生成)という
  **既存の冪等な再生成機構を復帰時に叩くだけ**にする(新規の永続キューは複雑さの源)
- **将来のローカルLLM要約**(ユーザー指定の言及事項): S2-3 の優先順位に「ローカルLLM を
  明示既定にする」設定を追加すれば、要約・翻訳列は完全オフライン列でも ✅ になる。
  さらに将来、蒸留(R13)・要約専用の小型ローカルモデル同梱はオフライン完結の完成形として
  COMMERCIAL-SPEC の検討事項へ送る(本書では枠のみ)
- 課金制移行(COMMERCIAL-BRIEF §5: サーバプロキシ経由)後は「オンライン」列の到達先が
  運営プロキシに変わるだけで本マトリクスの構造は不変。**プロキシ障害時に本表の
  「完全オフライン」列へ滑らかに落ちること**が商品要件(フェイルオープン: 原声と
  書き起こしは必ず生き残る)

## 9. 実装フェーズ分割と既存仕様への影響

### 9.1 フェーズ分割案

| フェーズ | 内容 | 根拠 |
|---|---|---|
| **P1(初回リリースに入れる)** | ①3カラム骨格(上下貫通サイドバー+SpeakBarのログ下端ドック化+右パネル議事録+中央全縦化+リサイズスプリッタ§2.6)②履歴データ設計(jsonl+index+md逆パース)と一覧・閲覧 ③要約の構造化(StructuredMinutes+右パネル表示)④画面共有セーフティ(🛡+contentProtection)⑤オフラインバッジとグレーアウト表示 ⑥設定画面の再構成(§10。Inkdown削除+デバイス状態表示)⑦stale文言修正(§9.3) | 商用の顔になる骨格+「履歴が見える」「共有しても安全」は商談デモの前提条件 |
| **P2** | ①字幕レール(S60で実装済み) ②全文検索 ③要約の後追い再生成・コピー | 字幕レールはsession非依存window基盤へ収束済み。検索は履歴データが溜まってから価値が出る |
| **P3** | ①録音プレイヤー(波形+シーク)②R24 資料注入UI(設定の添付欄)③課金UI実装(COMMERCIAL-SPEC 確定後)④ローカルLLM明示既定の設定 | 依存先(商用仕様書・サーバ側)が未確定 |

各フェーズとも完了の定義(CLAUDE.md)に従う: 純関数(subtitleLine /
parseTranscriptMarkdown / liveKaraokeWindow 等)へテストを先に書き、音声経路非接触を
typecheck+既存 E2E(V1/V2/V5/V8)の無退行で確認する。

### 9.2 既存 S18 系仕様への影響一覧

| 仕様ID | 現内容 | 刷新後 | 影響 |
|---|---|---|---|
| S18-1 | live カラオケ2段(SpeakBar) | SpeakBar に残置。P2 で小窓にも同データを表示 | **無改修**(表示先が増えるだけ。純関数 liveKaraokeWindow を共用) |
| S18-2 | stick-to-bottom+↓ボタン | 中央カラムへ継承。閲覧モードでは追従無効(静的表示) | **軽微**(isNearBottom 無改修。閲覧モード分岐を追加) |
| S18-3 | ペインヘッダ固定 | 中央カラムの2軸表示control+右パネルヘッダへ拡張 | **軽微**(CSSのみ) |
| S15-2 | speaking 文ハイライト | SpeakBar に残置 | 無改修 |
| S13-1 | スレッド初期化 | 意味の明確化: 初期化前に現セッションを履歴へ確定保存してから空にする(現行は破棄) | **要仕様更新**(S13-1 v2。確認ダイアログ文言も「保存して新しい会議を開始」へ) |
| S12-1〜3 | 3階層保存 | jsonl/json/index の併存追加(md・wav は無変更) | **追記**(S26系で新規IDを起こし S12 は触らない) |
| S3 系 | 発言ログの表示形式×発話者2軸 | 中央カラムで常時表示し、320pxで意図的に折り返す | S3-1〜S3-9で実装済み |
| S10 系 | 話者分離 | 発言ログの話者ラベル表示のみ継続(話者パネルは見送り=§5) | なし |
| S5-1 | 議事録の登録フォルダ保存+Inkdown連携 | Inkdown連携を削除し登録フォルダ保存のみに(§9.4) | **要仕様更新**(S5-1 v2) |
| S2-10 | 会議ブリーフ | 設定内に R24 添付欄の枠を追加(P3) | 追記 |

新規挙動の仕様IDは **S26(履歴・レイアウト・操作)・S21(右パネル)・S22(画面共有保護)・S23(字幕小窓)・
S24(オフライン劣化)・S25(設定画面・デバイス状態表示)** を提案
(S19 まで使用済み。実装時に SPECS.md へ正式登録)。

### 9.3 棚卸しで検出した既存の不整合(刷新時に同時修正)

- ~~HeaderBar の同時通訳ツールチップ×2 と SpeakBar live 表示の「生声(原声)+AI訳を
  ミックスして送出」文言が **R19 v4(翻訳AI音声のみ送出)と矛盾**(v3 時代の残骸)~~
  → 対処済み。現在は「翻訳AI音声のみを相手へ送出(生声を届けたい時はOFF)」表記。
  同じ v3 残骸が README にも残っていたため 2026-08-11 に同時修正した
- ~~SpeakBar の route 警告ツールチップが特定ドライバ名を名指ししている~~ → 対処済み。
  現在は「仮想マイクが未検出」表記で、S6-1 の抽象化に依存しない

### 9.4 廃止機能(2026-08-10 ユーザー判断)

- **Inkdown連携**(S5-1 の Vault 保存切替+設定トグル+InkdownStatus 検出): ローカル
  アプリ連携であり商用版に不要のため削除する。`UserSettings.inkdownIntegration`・
  `InkdownStatus`・検出コード・設定UIのトグルを撤去し、S5-1 は「登録フォルダへ保存」
  のみに簡素化(SPECS.md の廃止機能節へ記録。Copilot 削除と同じ扱い)。
  既存ユーザーの Vault に保存済みの md はそのまま残す(アプリは以後関知しない)

## 10. 設定画面の再構成(v1.2)

### 10.1 節構成の整理

現行の設定モーダルは「APIキー / 通訳キー / 会議ブリーフ / 保存先 / Inkdown連携 / 診断導線」
がフラットに並ぶ。刷新後は次の節構成へ(Aqua Voice の「1画面1目的」を1モーダル内の
節グルーピングとして適用):

| 節 | 内容 | 変更点 |
|---|---|---|
| アカウント | プラン・残量(枠のみ=§10.3) | 新設(プレースホルダ) |
| APIキー | OpenAIキー(BYOK・SafeSettings 方式は現行維持=S2-9) | 無変更(プロキシ移行後はアカウント節と入れ替わる想定) |
| 通訳操作 | 通訳キー(PttKey)選択 | 無変更 |
| 会議ブリーフ | 議題・参加者・役割・用語集(S2-10)+資料添付欄の枠(R24・P3) | 添付枠を追加 |
| **音声デバイス** | **現在の解決状態の読み取り専用表示+診断導線**(§10.2) | **新設** |
| 保存 | 議事録の保存先フォルダ | **Inkdown連携トグルを削除**(§9.4) |
| **言語** | 自分の言語、会議で使う相手の言語、Apple local翻訳readiness | 2 native selectだけを本文最下部へ置く。検索・checkbox・matrix・wizardは置かない |

### 10.2 音声デバイス状態の可視化(新設)

マイクは自動追従(S7-7: システム既定入力と同一の実機へ固定解決/S7-18: デジタル無音
デバイスの自動フェイルオーバー)であり選択UIは置かないが、**まれに意図と違う解決に
なったとき、ユーザーが現状を確認できる場所がない**(現状は console.log のみ)。
読み取り専用のステータス表示を設ける:

- **自分のマイク**: いまアプリが実際にキャプチャしている実マイク名(renderer の解決結果)。
  システム既定入力(`systemMicLabel`)と一致していれば「システム既定に追従中」、
  S7-18 フェイルオーバー発動中は「◯◯が無音のため ◇◇ へ自動切替中」と理由つきで表示
- **仮想マイク(AI音声注入口)**: 検出状態 ✅/⚠(S6-1 の解決結果ラベルを表示。
  ⚠時は SpeakBar の「相手に未送出」警告と同根であることを案内)
- **会議音声タップ**: 稼働状態(相手ch無音警告 S7-17 と連動した ✅/⚠)
- **[診断を実行]**: 既存のセットアップ診断(SetupGuideModal・S6-7)への導線を本節へ統合
- 実装ノート: 実マイクの解決結果は renderer ローカルにあるため App の state 経由で
  モーダルへ渡すだけ(新規IPC不要)。仮想マイク・タップ状態は AppStatus の拡張
  (main→renderer の既存 push)。**デバイス選択UIは置かない**(自動追従の不変条件
  S7-7 を崩さない。手動固定が欲しいという要望が出たら別途設計)

### 10.3 課金UIの枠(詳細は COMMERCIAL-SPEC.md へ委譲)

本書では**場所の予約のみ**を行う:

- **設定モーダル最上段の「アカウント」節**(Nani!? 型): サインイン状態/プラン名/
  残量メーター/「プランを管理」ボタンのプレースホルダ。BYOK(現行 APIキー節)とは
  排他表示になる想定(プロキシ移行後は APIキー節が消える)
- **ヘッダーのステータス領域に残量バッジ**(LLMバッジの隣)の枠。表示単位(通訳時間
  換算等)・警告閾値・残高切れ時の会議中挙動(警告→猶予→停止)はすべて仕様書側の管轄
- 左サイドバー最下部に小さなアカウントカード(Aqua Voice 型)を置く案もあるが、
  共有セーフティでサイドバーごと消える設計(§3)と相性が良い(隠したい情報が同居する)

## 11. 未決事項(要ユーザー判断)と決定済み事項

### 11.1 決定済み(2026-08-10 ユーザーレビュー)

- 右パネル=リアルタイム議事録のみ。話者パネル・「いまの翻訳」カードは置かない
  (旧 Q3/Q5 はこれにより解消)
- 左サイドバーは上下貫通(Macのメモ.app型)。ヘッダーは右側領域のみ
- **SpeakBar は発話ログカラム下端の固定ドック**(v1.3。ヘッダー直下案は注視点分裂の
  ため撤回。3案比較=§2.5)
- カラム境界はドラッグでリサイズ可能・幅は永続化(v1.4=§2.6)
- 設定画面は §10 の節構成へ再構成し、現在のマイク等のデバイス状態を可視化(v1.2)
- Inkdown連携は廃止(§9.4)
- レイアウト骨格・その他の設計はレビュー済み(「ざっくりこれで大丈夫」)
- themeはsystem appearanceへ自動追従する(v1.11で旧dark固定決定を上書き)。製品内toggleは置かず、
  dark/lightの双方を同じsemantic tokenとcontrast基準で検証する

### 11.2 未決(選択肢+推奨)

| # | 論点 | 選択肢 | 推奨 |
|---|---|---|---|
| Q1 | 履歴の保存形式 | **A) md維持+jsonl/json/index併存**(互換完全・実装小・grep検索) / B) SQLite一本化(検索強いが移行・破損リスクと依存が増える) / C) md逆パースのみ(追加ファイルなしだが訳の構造が劣化) | **A**。正本=ファイル、index=キャッシュの原則が R18/S12 の思想と揃う。将来 B へ移行する場合も jsonl が移行元になる |
| Q2 | 本体ウィンドウの contentProtection(画面共有にアプリを映さない)の既定 | A) 既定ON(最安全。ただし「アプリを見せたい」デモ時に映らず戸惑う) / B) 既定OFF+🛡と独立の設定 / C) 初回起動時に選ばせる | **A**(商用の既定は安全側。設定でOFF可+OFF時も🛡で履歴は隠せる)。ただしOS/共有ソフト側の挙動差(黒塗りか透明か)の実機検証を P1 受け入れ条件に含める |
| Q6 | スレッド初期化(🔄)の意味変更 | A) 初期化前に自動で履歴へ確定保存(§9.2 S13-1 v2) / B) 現行どおり破棄(確認ダイアログのみ) | **A**(履歴一覧が製品の顔になる以上、「消える」操作は商用で許容しがたい)。停止済みスレッドの再初期化時も同様 |
| Q7 | 左サイドバーの Listen 開始時の挙動 | A) 自動折りたたみ(§2.2。集中+うっかり共有への防御) / B) そのまま | **A** |

## 12. 受け入れの観点(実装フェーズで SPECS.md へ展開する際の下書き)

- 3カラムの折りたたみ・非表示・スプリッタ幅(§2.6)の復元がウィンドウリサイズ・
  再起動を跨いで一貫する。最小幅未満へのドラッグが折りたたみへ正しくスナップする
- splitterはpointer drag、pane headerの幅menu、keyboard separatorの3経路が同じ幅/reducerへ収束する。
  pointer-onlyでdragせず`狭い/既定/広い/折りたたむ/復元`を完走し、Full Keyboard Accessでは
  Left/Right、Shift+Left/Right、Home/End、Enterを完走する。role/value/controls、24×24 target、focus ring、
  200% zoom時のfocus-not-obscuredを自動AX/component testとmacOS実機で検査する
- hover「…」は行focusでも露出し、Tab、Enter/Space、Arrow、Escape、Shift+F10で同一menuを操作できる。
  pane完全非表示後もtoolbarとView menuの復元commandが残り、0px境界dragを要求しない
- 閲覧中の受動発話100件で閲覧対象、focus、選択、scrollは不変、未読badgeとpolite通知だけ更新する。
  Start/通訳キー/`ライブへ戻る`の明示操作時だけライブへ遷移する
- 🛡 ON→サイドバー・閲覧モード・設定機微節が1操作で消え、OFF で完全復元する。
  contentProtection ON 時に Zoom/Meet/QuickTime 録画へアプリが映らない(実機)
- 履歴: 旧形式 md のみのセッションが一覧に出て閲覧できる。stamp 互換。Inkdown 連携の
  削除後も既存 Vault へ保存済みの md が壊れない(アプリは以後touchしないだけ)
- 字幕レール: 非既定言語ペア(zh含む)で、訳主/原文従、相手レーンだけ、manual scroll中の新着保持、
  resizeで履歴量が増える。表示/close/reopenでmeeting ID・capture process数が変わらない
- 明示起動でmain 1枚、`Command+W`後はprocess/session継続、Dock activationでmain復元、
  `Control+Option+Space`でfocusを奪わずcaption 1枚だけが現れる。shortcut競合時は既存ownerを奪わない
- 320×180/420×520/720×240と複数displayのworkArea変更で、toolbar・最新訳・最新へbuttonが画面外へ出ない
- system light/dark、Increase Contrast、Reduce Motionで意味・階層・focusが保たれ、色だけの状態表現がない
- 設定の音声デバイス表示: 表示されるマイク名が実際のキャプチャデバイスと一致し、
  S7-18 フェイルオーバー発動時に理由つきで追従する(実機)
- オフライン: ネットワーク遮断状態で ✅ 列の機能が全て動き、グレーアウト理由が表示される。
  復帰後にバックフィル・再生成が成功する
- 既存 E2E(V1/V2/V5/V8/V11)が UI 刷新後も緑(音声経路非接触の証明)

## 13. 旧初回言語セットアップ案（superseded・実装禁止）

> この節以下は2026-08-21時点の57言語/T104案を履歴として残したもので、現行UIの正ではない。
> 現行はroot [Language Settings V2](../../docs/product/LANGUAGE-SETTINGS-V2.md)と
> [SPECS S11-4](SPECS.md)を正とし、初回wizard、検索、checkbox、capability matrix、setup draft IPCを実装しない。
> 実装済み画面はHeaderの`相手の言語`→`自分の言語`、Settings最下部の同じ2 select、
> Apple端末readiness、上部の同時toggle、下部の`逐次通訳する`である。

### 13.1 設計判断

言語を国数やproviderの宣伝上の対応数で並べると、STT、翻訳、TTS、Commercial relayのどこかが
未対応のmodeを選べる虚偽UIになる。表示元はroot多言語対応仕様のpair graphを持つ
`language-capabilities.json`とし、57 target metadataは検索へ出すが、current primaryとの往復available tupleだけを
check可能にする。日本語freshの
出荷必須bundleは日本語、English、简体中文、한국어で、6方向の全基本提供gateがgreenでなければreleaseをfailする。
国旗は国と言語を誤って一対一対応させるため使わない。

「母語」ではなく「自分が主に話す言語」と呼ぶ。これはUI localeではなく、字幕の翻訳先、議事録、
通訳方向の既定値である。相手側も必ず具体的な言語を選ぶ。旧`auto`はremote STTとmy-laneの
通訳先を1値に潰し、暗黙に英語音声を作るため、初版のheader/wizardから外す。多言語自動認識は、
認識設定と具体的な送出先を契約で分離した将来phaseとする。

### 13.2 起動状態

```text
起動
  └─ settings hydrate中 ──失敗──> 読込エラー(開始不可・再試行)
             ├─ profileなし/要確認 ─> 初回wizard ─保存成功─> ready
             └─ profile有効 ───────────────────────────────> ready
```

hydrate中またはprofile未完了時は、cockpit上のmodalを重ねず同じBrowserWindow内の専用
`language-setup` routeを表示する。cockpitの会議操作をDOM/accessibility treeへ同時に載せず、rendererの仮初期値
`auto/ja`で開始できてはならない。mainも未完了profileの開始IPCを拒否する。

### 13.3 Wizard wireframeとcopy

同じBrowserWindow内の専用in-window routeとして表示する。`dialog`/`aria-modal`、背景`inert`、focus trap、backdropは
使わない。routeのmain見出しへ初期focusを置き、`1/3`の視覚表示とscreen-reader用`ステップ1/3`を持つ。
window close/`Command+W`は現在Step/draftのflush ACK後に終了し、失敗時はwindowを維持する。`Command+Q`は
S30-11の最大8秒quit guard内でflushを再試行後、失敗/timeoutでも終了する。保存成功を表示せず、次回は直近の
保存成功checkpointから再開する。profileはcompleteにせず、mainのStart gateを維持する。

```text
┌──────────────────────────────────────────────┐
│ 言語設定                                  1/3 │
│ 最初に、自分が主に話す言語を選びます         │
│ 字幕・議事録・通訳で、あなた向けの既定言語として使います。│
│ アプリの表示言語とは別です。                  │
│                                               │
│  [ 言語を検索                       ] [クリア] │
│  [東アジア][東南アジア][南アジア][欧州]        │
│  [中東・アフリカ][その他]                      │
│  自分が主に話す言語                           │
│  ( ) 日本語  ( ) 英語 / English               │
│  ( ) 中国語（簡体字） / 简体中文               │
│  ( ) 韓国語 / 한국어                            │
│                                   [次へ]       │
└──────────────────────────────────────────────┘

┌──────────────────────────────────────────────┐
│ 仕事や会話で使う言語を選びます           2/3 │
│ 仕事や会話で使う言語を選んでください。         │
│ 選んだ言語だけを会議中の一覧に表示します。     │
│ あとから設定で変更できます。                  │
│                                               │
│  選択中                                       │
│  [✓] 日本語  基本言語                         │
│  おすすめ                                     │
│  [✓] English       ✓ ビジネス品質確認済み: 逐次・クラウド │
│  [✓] 中国語（簡体字）          利用可能         │
│  [✓] 韓国語 / 한국어              利用可能       │
│  [東アジア][東南アジア][南アジア][欧州]        │
│  [中東・アフリカ][その他]                      │
│  [ 言語を検索                       ] [クリア] │
│  利用可能なすべての言語（おすすめを除く）      │
│  [ ] Tiếng Việt                              │
│      ローカル 字幕✓ 逐次✓ 同時—                │
│      クラウド 字幕✓ 逐次✓ 同時 利用可能         │
│                              [戻る] [次へ]     │
└──────────────────────────────────────────────┘

┌──────────────────────────────────────────────┐
│ 通常の通訳方向と機能を確認します         3/3 │
│ 既定の相手の言語 [ English ▾ ]                │
│ 会議開始時の機能   [文字起こし・翻訳] [逐次] [同時] │
│                                               │
│  自分の発話  日本語 → English                 │
│  相手の発話  English → 日本語                 │
│                                               │
│                 [戻る] [設定を完了]           │
└──────────────────────────────────────────────┘
```

上のbadgeは状態差を示す説明用fixtureであり、現時点の言語品質合格を表明するものではない。実画面はcurrent
manifestのpair/mode/path集約結果だけを表示する。

Step 1/2はいずれも57 targetのmetadata検索、地域filter、section dedupeを常に提供する。Step 1は
current editionで少なくとも1言語とのany practical bidirectional edgeを持つ候補だけをradioにし、edgeのない検索一致は
`現在この言語から始められる通訳の組み合わせはありません。`と別の説明領域へ1回表示する。OS localeがeligible
catalogにあればおすすめradioを事前選択するが、次へ押下を確認とする。未対応localeは未選択で始める。
Step 2はprimaryとの往復available tupleだけをcheck可能にする。
選択中→おすすめ→地域filter→検索→全候補の順にし、section間の重複を作らない。
検索0件は「一致する言語がありません。検索条件を変えてください。」と表示し、隣接「検索をクリア」を置く。
各rowはcurrent UI localeの表示名と`<bdi lang="{canonical BCP47}" dir="auto">`で隔離したendonym、pair相対の
`ローカル/クラウド × 字幕/逐次/同時`summaryを持ち、各cellを厳格gateなら
「✓ ビジネス品質確認済み」、基本gateだけなら「利用可能」、rowなしなら「利用不可」と文字で示す。compact summaryにも
「✓ ビジネス品質確認済み: 逐次・クラウド」のようにscopeを含める。57 checkboxの無整理表示と全選択を禁止する。
詳細はcheckboxとは別のnative button`{language}の利用可能な機能を表示`で開閉し、`aria-expanded/controls`と
caption/row/column header付きnative tableを使う。hover tooltipを唯一導線にせず、Escapeで閉じた時は起点focusへ戻す。
tuple未提供のlisted languageはおすすめへdisabled checkboxとして混ぜず、検索結果の説明領域へ分離する。
基本言語checkboxはchecked/disabledだけに頼らず「基本言語のため必須」と
隣接説明する。別言語1件以上を必須にし、Step 3で具体的な相手言語、初期mode、両方向previewを確認する。
同一言語だけの文字起こし専用profileはprovider生成・課金も含む別契約がないためT104では表示しない。

保存中は最終CTAだけをdisabledにしspinnerと「保存しています」を出す。二重押下は同一commandへ収束する。
成功応答前に閉じない。失敗copyは「言語設定を保存できませんでした。入力内容は保持されています。
もう一度お試しください。」で、error summaryへfocusし、再試行を同じ画面に置く。

### 13.4 Headerと設定

Headerは現在pairを`相手の言語`→`自分の言語`の順の2つの常設selectで明示する。combined opener、mode表示/選択、
popoverは置かない。1 select変更は変更後pairとcurrent modeを1 atomic commandで送り、pairだけ先行確定しない。

- 両selectはenabled+active pinの全候補を列挙し、もう一方の現在値と同じoptionをdisabledにする。
- command/pending中はpending pairを表示して両selectをdisabledにする。
- 失敗時はcurrent pairへrollbackし、inline alertで理由と再試行可能性を示してcontrolを再有効化する。
- `言語を管理`: 設定の言語節へ直接移動する隣接buttonまたは設定menu。select内へactionを混ぜない。
- 切替中はpending pairを表示し、隣接statusへ
  「{target}に切り替えています。録音と議事録は続いています。」を出す。
- 成功は「{target}に切り替えました。次の発話から反映します。」、失敗は
  「切り替えられませんでした。{old}のままです。録音と議事録は続いています。」と1回announceする。
- retryable cloud縮退は「クラウドへ再接続しています」、terminalは
  「クラウド処理は利用できません」と分け、terminalで再接続中と表示しない。

設定の言語節はWizard Step 1〜3と同じ`LanguageChecklist`/方向preview/`会議開始時の機能`mode control/copyを使う。
profile primary/defaultからpreferred pairを導出し、profile+pair+preferredMode+snapshotRevisionを1 command/1 atomic writeにする。
Settings保存はidle/meeting中ともcurrent runtime/activeEpochを変えず、Header Applyだけが会議へ反映する。追加と非active削除は
保存後すぐheader候補へ反映する。会議中にactive言語をuncheckedにした場合は保存を許し、checkboxの下へ
「現在の会議で使用中です。別の言語へ切り替えるか、会議が終わると一覧から外れます。」を表示する。
runtime各pairが参照中だけheaderへpinし、別pair stableまたはmeeting終了時にdesiredへ収束する。設定操作だけでSTT再起動、relay交換、過去100件の
backfillを起こさない。現在meetingの変更はheaderの明示操作だけである。

### 13.5 状態の分離

```ts
interface LanguageProfileDraft {
  schemaVersion: 1
  catalogRevision: string
  catalogManifestSha256: string
  primaryLanguage: KnownLanguageId | null
  enabledLanguages: readonly KnownLanguageId[]
  defaultMeetingLanguage: KnownLanguageId | null
  preferredMode: 'listen' | 'consecutive' | 'simultaneous' | null
  confirmedThroughStep: 0 | 1 | 2
  migrationNotice: 'none' | 'legacy_pair' | 'legacy_auto' | 'repair'
  removedLanguageConfirmation: null | {
    previousPrimary: KnownLanguageId
    nextPrimary: ProfileLanguageId
    removed: readonly KnownLanguageId[]
  }
}

interface LanguageSetupProgressV1 {
  storageVersion: 1
  kind: 'incomplete'
  progressRevision: number
  catalogRevision: string
  catalogManifestSha256: string
  currentStep: 1 | 2 | 3
  draft: LanguageProfileDraft
}

interface LanguageProfileV1 {
  schemaVersion: 1
  catalogRevision: string
  catalogManifestSha256: string
  status: 'complete'
  primaryLanguage: ProfileLanguageId
  enabledLanguages: readonly ProfileLanguageId[]
  defaultMeetingLanguage: ProfileLanguageId
}

interface EpochPair {
  activeEpoch: number
  catalog: { catalogRevision: string; catalogManifestSha256: string }
  pair: { myLanguage: ProfileLanguageId; meetingLanguage: ProfileLanguageId }
  mode: 'listen' | 'consecutive' | 'simultaneous'
  displayPath: 'local' | 'direct' | 'relay'
  applications: {
    local: { kind: 'not_required' } | { kind: 'required'; directionalCapabilityIds: readonly [string, string] }
    cloud:
      | { kind: 'not_required' }
      | { kind: 'required'; path: 'direct' | 'relay'; directionalCapabilityIds: readonly [string, string] }
  }
}

interface AppliedApplicationEpoch {
  activeEpoch: number
  catalog: EpochPair['catalog']
  pair: EpochPair['pair']
  mode: EpochPair['mode']
  application: 'local' | 'cloud'
  path: 'local' | 'direct' | 'relay' // shared正本ではdiscriminated union。local↔local、cloud↔direct|relayだけ
  directionalCapabilityIds: readonly [string, string]
}

interface LanguageRuntimeState {
  preferredPair: { myLanguage: ProfileLanguageId; meetingLanguage: ProfileLanguageId } | null
  preferredMode: EpochPair['mode'] | null
  committed: EpochPair | null
  pending: EpochPair | null
  localApplied: (AppliedApplicationEpoch & { application: 'local'; path: 'local' }) | null
  cloudAttempt: (AppliedApplicationEpoch & { application: 'cloud'; path: 'direct' | 'relay' }) | null
  cloudApplied: (AppliedApplicationEpoch & { application: 'cloud'; path: 'direct' | 'relay' }) | null
  snapshotRevision: number
  epochCounter: number
  phase: 'stable' | 'starting' | 'switching' | 'degraded'
  localApplication:
    | { kind: 'not_required' }
    | { kind: 'pending' }
    | { kind: 'applied' }
    | { kind: 'unavailable'; reason: string }
  cloudPath: 'none' | 'direct' | 'relay'
  cloudApplication:
    | { kind: 'not_required' }
    | { kind: 'pending' }
    | { kind: 'applied' }
    | { kind: 'degraded'; retryable: true; reason: string }
    | {
        kind: 'unavailable'
        retryable: false
        reason:
          | 'forbidden' | 'frozen' | 'nonretryable_4403'
          | 'catalog_stale' | 'unsupported_language_pair'
          | 'credential_missing' | 'credential_invalid'
          | 'provider_unavailable_nonretryable'
      }
}

type LanguageSnapshot = LanguageRuntimeState & (
  | { hydration: 'loading' }
  | ({ hydration: 'needs_setup' } & NeedsSetupPayload)
  | { hydration: 'ready'; profile: LanguageProfileV1 }
  | {
      hydration: 'error'
      issue:
        | { kind: 'future_version'; foundVersion: number }
        | { kind: 'catalog_update_required'; foundRevision: string; currentRevision: string }
        | { kind: 'read_error'; retryable: true }
        | { kind: 'catalog_integrity_error'; retryable: false }
        | {
            kind: 'setup_progress_corrupt'
            reason: 'malformed_json' | 'schema_invalid' | 'step_invariant' | 'invalid_storage_version'
            rawSha256: string
          }
        | { kind: 'setup_progress_future_version'; foundVersion: number }
    }
)
```

上記は説明用抜粋であり実装時に型を複製しない。`src/shared/types.ts` /
`languageProfile.ts`からT104 §5の共通型をimportし、UI独自unionを作らない。

mainを唯一のownerとする。rendererはsnapshotを描画し、commandを送るだけである。profile保存とpair整合化を
1回のvalidation・1回のfile commitで行い、main push/応答のsnapshotRevisionが現在以上の場合だけUIへ適用する。
別windowや古いmodalの遅着応答で巻き戻さない。新しいschemaを古いbinaryが理解できなければread-only errorにし、
既知fieldだけで上書きしない。

Wizard未完値は完成profileへ仮値を入れず、nullableな`LanguageProfileDraft`で表す。完成状態の永続化の唯一正は
`{languageProfile, preferredPair, preferredMode, snapshotRevision}`で、未完了UI復元だけはmain-ownedの
`LanguageSetupProgressV1`を別fileへtemp write + fsync + atomic renameする。progressはStart正本ではなく、完成settingsが
あれば完成settingsを優先して残存progressを削除するため二重正本にならない。close/`Command+W`はflush ACKまで
teardownを遅延し、失敗時はwindowと入力を維持する。`Command+Q`は8秒deadline内でflush再試行後に必ず終了し、
保存成功を誤表示せず次回は直近成功checkpointから再開する。復元時はcatalog revision/hashをcurrent/accepted predecessorのexact
artifactで再検証し、integrity/update required/policy blockedを区別して暗黙fallbackしない。complete commit成功時にclearし、
commit後clear前crashも次回hydrateで回収する。旧root `myLang/meetingLang`はmigration入力として
だけ読み、V1保存成功後に削除する。profile/pair/mode/revisionは1 atomic writeにする。mode欠落・unknown・現在pathで
unavailableならStep 3へ戻し、別modeへ暗黙fallbackしない。`LISTEN_START`はpair/modeを受け取らずexpected snapshot revisionだけを受け、mainが
controller lock内で最新preferred pair+modeを同時snapshotし、local/cloud別capability planを検証する。

progress save/flush/hydrate retry/corrupt resetのIPCはT104 §5のclosed `LanguageSetupLifecycleCommand/Result`だけを使う。
main採番`progressRevision` CAS、window内1 save in-flight+latest coalesce、close要求時のsequence/revision一致flush ACK、
main採番`hydrateGeneration`一致、stale/late result無視を必須とする。`currentStep = confirmedThroughStep + 1`に違反する
progress、truncated/malformed/schema不一致、storageVersion欠落/非数値/1未満、persisted revision 0は
`setup_progress_corrupt`、数値storageVersion>1はread-only `setup_progress_future_version`としてrawを保持する。
corruptのraw SHA一致atomic quarantine+fsync成功ACK後だけfresh revision 0へ進み、失敗/staleではraw/UIを保持する。
corruptは`未完了の言語設定を復元できませんでした。`+`最初から設定`/`終了`、futureは
`この未完了の言語設定は新しいバージョンで作成されています。アプリを更新してください。`+`アプリを更新`/`終了`に固定し、
futureへresetを出さない。file不在だけrevision 0、persisted progressは1以上とし、I/O/catalog分類と混ぜない。

### 13.6 会議中の言語epoch

active pinは`committed / pending / localApplied / cloudAttempt / cloudApplied`各tupleの言語和集合からdesired languagesを
引いて導出し、new pairがstableになった時点で不要になったold pinを即時解除する。

profile/settings CAS用snapshotRevisionと音声/session用activeEpochを分離する。active pairまたはmode command受理時に
`pending={pair,mode,displayPath,applications,activeEpoch:++epochCounter}`を不可分に作り、command前のPCM/callback/WS readyと後のものを
同じsessionへ混ぜない。failed/superseded epochを再利用しない。captureと
AudioJournalは止めず、PCM envelopeへactiveEpochを付ける。旧epoch PCMを
新pairのrelayへ送らない。old sessionでdrainできない旧分もlocal STT・録音・議事録は継続し、cloud派生結果が
欠けた場合だけengine-local `language_switch_cloud_gap`をmeeting/fromEpoch/toEpoch/laneごとに1回記録する。server由来wire
`translation_gap`をclientが捏造しない。

local切替はnew sessionをreadyまでprepareしてからpointerをpublishし、その後oldを閉じる。prepare失敗なら
oldを実動のまま維持して失敗を1回表示する。processingMode=localはedition共通でcloudPath noneとなりlocal appliedでstable。
Personal direct/Commercial relayは、local requiredならlocal publish後、local not_requiredのcloud-onlyならphrase/capture境界後に
session開始し、current generation readyとのrequired application joinでstableとする。cloud-onlyではlocal prepare/readyを0件にする。
初回startも同じpending→ready/degraded/terminal遷移を使う。切替途中にavailabilityが一度でも
低下したらlive自動再開権を破棄し、後続readyでもS39-4/T102どおりsimulはidleを維持する。

逐次はrecording/translating/speaking中の1発話を旧pairで完走し、次発話から新pairにする。live phraseは
**最初の音声byteがplayback queueへ受理された時点**で旧pairとしてcommit済みとし、そのphraseは
playback drain完了まで完走する。まだ1 byteも受理されていない旧target phraseはcancelする。drain完了を
switch境界とし、それ以後の旧target生成と未送出音声をcancelする。new activeEpochの
current-generation ready後に次phraseから再開し、1 phraseへ複数言語を混ぜない。raw voiceへ勝手に戻さない。
rapid変更は最新activeEpochだけがcommitできる。cloud POSTを許可する唯一の正は、required local publish後または
local not_requiredのphrase/capture境界後に作る`cloudAttempt`である。quota復帰はこれだけを使い、nullならPOST 0。
A/e1 committed→B/e2 attempt→C/e3 pendingではCのbarrier前はB/e2、barrier後はC/e3を使う。initial cloud-onlyの
POST後ready前もattemptを保持する。T102どおりsimulはidleのまま。

meeting publishと同じdurable writeで`meeting.json.initialCapabilitySelectionV2={eventVersion:2,initialSelection:EpochPair(e1)}`を
成功/初回cloud POSTより前に保存する。切替前crashでも現在settingsから再構成せず、初区間mode/application IDsを復元して次epoch=2。
baseline失敗時はmeeting/session/success 0。session logは開始pairを互換維持し、v2 `language_pair_changed` eventへ
`eventVersion:2`、meeting-relative `at`、activeEpoch、互換from/to、
正本`fromSelection/toSelection={pair,mode,displayPath,applications}`、
`requested/local_applied/cloud_applied/degraded/superseded/failed`のstageを追記する。mode-onlyはfrom/toが同じでも
selection差を記録する。requestedだけではepochを適用せず、local/cloud appliedをlane別境界としてfoldする。
同一meetingのcrash recoveryは全stageの最大epoch+1を次に割り当てる。v1 pair-only eventからmodeを捏造せず、
exportは最終selectionを全会議へ遡及適用せず変更履歴を表示する。`eventVersion`欠落はv1 pair-only、2で
selection field欠損はcorruptとして適用0、未知versionはraw保持+unsupportedでselection適用0とする。legacy baseline欠落は
開始pairをimplicit e1としてcounterだけ予約し、mode/application IDsを捏造しない。baselineはfield欠落だけがlegacyである。
fieldが存在するpartial、`eventVersion!==2`、`activeEpoch!==1`、application ID不整合はraw保持してcorrupt/unsupportedを表示し、
現在settingsからのfallback、meeting resume、session作成を0にする。開始pairのpair-only履歴表示は許すが、実行可能selectionへ昇格しない。
selectionにpinしたcatalog revision+SHA-256のcurrent/accepted predecessor immutable artifactだけでIDを検証する。
unknown catalogは更新必須、known hash不一致はcorrupt、current policy denyはblockedとしてresume 0にし、current graphから旧IDを推測しない。
失敗時は履歴上部のpersistent recovery panelへT104 §9.1の固定copyを出す。corrupt/blockedは`履歴を開く`/`新しい会議を開始`、
future/update requiredは`更新を確認`も出す。見出しへinitial focus、本文はpolite live regionで1回だけ通知し、raw reason/hash/IDは表示しない。

### 13.7 Existing install migration

| 入力 | wizard draft | 開始可否 |
|---|---|---|
| settings fileなし | OS localeがcatalog内ならprimary候補。jaならavailable ja/en/zh-Hans/koをおすすめcheck済み | 完了まで不可 |
| 旧 concrete pair | primary=旧my、旧ja/en/zhだけをja/en/zh-Hansへlossless移行、default相手=旧meeting。koは自動追加しない | 1回の確認完了まで不可 |
| 旧 field欠落 | 読めるmyだけ候補、default相手は未確定 | 具体値確認まで不可。same pairは正当な議事録pairとして保持 |
| 旧 auto | primary=旧my、既存3候補だけを移行、相手は未確定。旧英語fallbackを説明 | 具体値確認まで不可 |
| invalid/corrupt | 有効値を捏造せず修復wizard | 完了まで不可 |
| 将来schema | read-only errorとupgrade案内 | 古いbinaryでは不可・上書き禁止 |

catalog更新で非primary・非defaultだけが消えた場合はdesiredから外して1回通知する。primaryまたは
defaultMeetingが消えた場合は別言語を捏造せず再確認する。
既存transcript/translation/historyは変更しない。

locale事前選択は`ja-*`、`en-*`、`ko-*`、`zh-CN/zh-SG/zh-Hans`だけを各catalog IDへ写像する。
`zh-TW/zh-HK/zh-MO/zh-Hant`を簡体字`zh-Hans`へ黙って寄せず未選択にする。

### 13.8 Visual・a11y・parity

- 初回設定は専用in-window routeで、`main` landmark、route見出し、screen-reader用step名を持つ。
  `dialog`/`aria-modal`/focus trap/背景inert/backdropは0。window close/`Command+W`はdraft flush成功後に終了し、
  失敗時はwindow維持。`Command+Q`は最大8秒で終了し、保存成功表示0、次回は直近checkpointから復元する。
  profile complete/Start許可は0。
- 言語群は`fieldset/legend`とnative checkbox/radio。validationは先頭summaryへfocusし各項目を
  `aria-describedby`で結ぶ。endonym要素は`bdi[lang][dir=auto]`とし、方向は矢印だけでなく文章のaccessible nameを持つ。
- capability詳細はnative button+`aria-expanded/controls`+semantic tableとし、hover-only導線を禁止する。
- interactive targetは24×24 CSS px以上またはWCAG 2.2 SC 2.5.8のspacing例外を満たし、macOS主要controlは
  28×28pt相当を標準とする。focus ringは常時可視でsticky/scroll/overlayに隠れない。
- keyboard、macOS Full Keyboard Access、VoiceOver、200% zoom、400% text spacing、reduced motion、
  system light/darkの双方で意味と階層を維持しながら配色が追従することとcontrastを検証する。色だけのstatusは禁止。
- Personal/Commercialはcatalog、controller、Wizard、Checklist、Header、Settings節を共用する。同じfixtureの
  DOM/accessibility tree/screenshotにedition差を許さない。
- profileはlocal-only。network、login、課金状態に依存せず、言語設定だけでCommercial IPC/APIを増やさない。

TDD受入では、(1) setup routeのmodal属性0・close/Cmd+Wはmain atomic flush ACK後終了・失敗時window維持・
Cmd+Qは8秒以内再試行後に必ず終了・保存成功表示0・直近checkpoint復元・catalog identity再検証・
complete後clear/crash回収・Start 0に加え、progress revision CAS、rapid-save coalesce、stale/late ACK、rename前後crash、
stable-key JSON+LF UTF-8 canonical equality、malformed/truncated/step不整合/invalid version/revision 0分類、
future read-only、raw SHA resetのatomic quarantine成功/失敗/stale/response loss、hydrate generation連打/late resultを検証する。
(2) Step 1/2の57検索とorphan説明、
(3) ar/he/fa/urのbidi isolationと方向accessible sentence、(4) capability詳細のkeyboard/VoiceOver/Escape focus return、
(5) 100%/200% zoom・400% text spacingでtarget size/focus-not-obscured、(6) system light/dark双方でsystem appearanceへ追従したWCAG 2.2 AA contrast、
(7) Headerの2 selectのlabel/value/order/AX、same option disabled、pending disabled、atomic command、rollback/retry、
combined opener/mode/popover不在、(8) Personal/Commercial同fixtureのDOM/AX/PNG parityを
component test→Playwright Electron→macOS実機の順で先にredにする。

実装の型、migration、TDD順、対象ファイルは
[T104実装packet](briefs/T104-first-launch-language-profile.md)を参照する。
公式候補、pair graph、品質昇格、初回おすすめ、検索/設定の詳細は
[root多言語対応仕様](../../docs/product/LANGUAGE-SUPPORT-SPEC.md)を正とする。
