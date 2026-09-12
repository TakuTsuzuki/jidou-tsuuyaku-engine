# 要求仕様

> **役割**: 何を作るかの**唯一の正**。R番号とV番号のオーナー。
> **更新条件**: ユーザーが要求を追加・変更したとき。実装都合では変更しない。
> **読み方**: R1〜R27が要求、§Vが受け入れ検証。SPECS.md は本書に従属する。

> 2026-08-05 起草。**この文書が唯一の正**であり、[SPECS.md](SPECS.md)(実装仕様)は本書に従属する。
> 受け入れ判定は §V のセルフチェックがすべて✅であること。

## ゴール

言葉の違う相手とも、内容を理解し、自分の言葉で話し、記録を残せる多言語会議アプリ。
文字起こしと議事録を基本に、翻訳、逐次通訳、同時通訳を提供し、Google Meet等の会議アプリに依存しない。
以下 R1〜R10 が**実機で同時に**成立していること(個別にではなく)。

### 表記原則(2026-08-07 ユーザー指示)

本書は特定の言語名で要求を書かない。すべて**「自分の言語」「相手の言語」**
(それぞれ ja / en / zh)のパラメータで記述する。旧`auto`は認識方法と通訳先を混同し、
自分発話を英語へ暗黙fallbackしていたため、R26のprofile完成後は新規UIから選べない。
具体的な言語名が現れるのは「既定値」「E2Eフィクスチャ」の注記のみ。
特定言語ペアを前提にした実装は言語切替で壊れる(実地で多発)ため、R23で要求として禁止する。

## R1〜R3: 相手の声

| ID | 要求 |
|---|---|
| R1 | 相手の発話は**そのまま自分の耳**(イヤホン/スピーカー)に聞こえる |
| R2 | 同時に**発話ログへ相手の言語の原文**が書き起こされる |
| R3 | 原文と同時に**自分の言語への翻訳が並記**される |

## R4〜R5: 自分の声(通常時)

| ID | 要求 |
|---|---|
| R4 | 自分の発話は**生声のまま相手に届く**(パススルー) |
| R5 | 同時に発話ログへ**自分の言語の原文が残り、相手の言語の訳も並記**される |

## R6〜R8: 通訳モード

| ID | 要求 |
|---|---|
| R6 | **登録した発話アシストキー**で逐次通訳を開始する（S60-8。組み合わせキー/修飾単独の押し方を設定）。自分の言語での発話はアプリが受け止め、**生声は相手に届かない** |
| R7 | (v2, 2026-08-06 ユーザー指示)受け止めた自分の言語の発話はフレーズごとに相手の言語へ**裏で先行変換**するが、**翻訳音声の送出は終了タップの後**。録音中に相手へ音声を流さない=「話し終える→その後AI音声が話す」の交互進行で、**生声・訳のオーバーラップは仕様違反**。もう1タップ(確定)で溜めた訳を順次送出し、送出完了でidle→生声パススルーへ復帰。**2026-09-10 OWNER承認**: 逐次翻訳が失敗・空応答・拒否応答・利用不能なら、自動送話を止める。原文を保持し、失敗理由と未送出を表示して訳の再試行を選べる。再試行は文字の訳を更新し、自動では送話しない |
| R8 | 通訳モード中に拾うのは**自分のマイクの音声のみ**。相手の発話が割り込んでも、拾わない・訳さない・相手に返さない |

## R9: リアルタイム議事録

| ID | 要求 |
|---|---|
| R9(v4) | 会話の途中でも「何を議論しているか、何が決まり、次に誰が何をするか、何が未解決か」を短時間で把握できる議題別要約を表示する。原文の全発言を表示へコピーしない。相づち・言いよどみを論点にせず、提案と合意、依頼と完了を区別する。要約は確定原文を入力とし、生成済み議事録を事実入力へ戻さない。原文IDの実在確認は出典の検証であり、意味の正確さの保証ではない。元の発言は必要時に展開して確認できる。要約失敗は議題と分離して表示し、原文を保持して再試行可能にする。簡潔・標準・詳細は全議題を保持して説明の深さを変える。実モデルの会話例を人が読み、相づち、提案、合意、担当、未解決が適切に区別されていることを検証する。詳細議事録の保存・全原文の保持はS49に従う |

## R10: 自己回復(モグラ叩きの根絶)

| ID | 要求 |
|---|---|
| R10 | どのモード遷移・エラーの後でも R1〜R9 が壊れたままにならない。フェーズ詰まり(例: 発話中のままListenが止まる)・STT/WSセッション死亡は検出する。**録音Startは言語profile・翻訳capability・課金・仮想マイクで拒否せず**、権限・AudioJournal実書込・system tap readyだけをcritical gateとする。STT初回失敗時も録音とjournalを継続し、1/2/4/8/16秒の有界再試行後は手動再試行へ案内する。AudioJournal保存先の空き容量が500MiB未満なら警告するが、Startは拒否しない |

## R11: 音声経路は macOS の既定入出力に揃える(2026-08-11 ユーザー訂正)

**アプリは会議アプリのデバイス設定を操作しない。** macOS の既定入出力に揃え、
会議アプリ側は「システムと同一(Same as System)」に設定されている前提で動く。
通訳区間だけ**既定入力**を仮想マイクへ切り替えれば、会議アプリはそれに自動で追従する
(切替と復元の規則は [PRINCIPLES CORE-3](PRINCIPLES.md#core-3))。

| ID | 要求 | 自動化レベル |
|---|---|---|
| R11-1 | **会議アプリのデバイス設定を検知・変更しない**。特定アプリ(Meet/Zoom/Teams)に依存する処理を持たない | — |
| R11-2 | **経路の実効性を検証**する: CoreAudioで「仮想マイクを**誰かが**読んでいるか」を監視する(**どのアプリかは問わない**)。**通訳区間の開始時**に検証し、**同時通訳(live)は区間が長いため区間中も継続**する。通知は**状態が変わったときだけ**出す(同じ状態で鳴り続けない)。経路が死んでいるのに気づけない状態を根絶する | 完全自動 |
| R11-3 | 会議アプリのマイク/スピーカーが**「システムと同一」以外に固定**されている場合、通訳AI音声は相手に届かない。R11-2 で検知し、**「システムと同一」へ変更するようその場で案内**する(設定の代行はしない) | 検知=自動 / 変更=ユーザー |

> **R11-1 と R11-3 が両立する理由**: 検知の対象は**会議アプリの設定ではなく経路の実効性**である。
> `isVirtualMicInUse()` は CoreAudio に「この UID を**誰か**が読んでいるか」を聞くだけで、
> どのアプリかを問わない。**会議アプリを一切覗かずに**「設定が別デバイスに固定されている」状態を
> 「仮想マイクを誰も読んでいない」という形で観測している。
>
> **前提(R11-2 の検証頻度)**: 会議アプリのデバイス設定はセッション中に変わらないのが通常。
> ただし**通訳を始めた後に会議へ参加する**ことは起こりうるため、長時間走る同時通訳(live)では
> 開始時の1回では足りない。逐次通訳は区間が数秒〜数十秒なので開始時の検証で足りる。
> **通知を状態変化時に限る**のは、同じ警告が鳴り続けると麻痺して読まれなくなるため
> ([AP-19](ANTIPATTERNS.md#ap-19) の逆で、鳴りすぎも気づけなさを生む)。

> **訂正の経緯(2026-08-11 ユーザー)**: 旧 R11 は「Meet/Zoom/Teams の起動状態を自動検知し、
> Zoom/Teams のデバイス設定を**アプリ側から自動で切替える**(アクセシビリティ権限)」と書いていた。
> これは**方針と異なる**。正しくは「アプリに揃えるのではなく macOS の既定入出力に揃える」。
> 旧 R11-1/R11-3(アプリ検知・アプリ設定の自動切替)は**撤回**する。
> 実装調査でも、会議アプリのデバイス設定を操作するコードは**存在しなかった**
> (`osascript` の使用は仮想マイクドライバの pkg インストールのみ)。
> つまり実装が正しく、要求文書だけが方針と食い違っていた。

## R12〜R14: 通訳の質(文脈通訳・継続学習・トークンコスト)

| ID | 要求 |
|---|---|
| R12 | **通訳は逐語訳ではなく文脈通訳**であること。ここまでの自分の発言・会議の流れ(最低限、議事録相当を圧縮したコンテキスト)を踏まえ、代名詞・省略・専門用語を正しく解決した自然な訳を出す。逐次性(R7)は維持する |
| R13 | (拡張)**議事録が溜まるほど通訳精度が上がる**こと。過去の議事録から「ユーザーがよく話す内容・用語・言い回し」を学習し、以後の通訳・翻訳に反映する |
| R14 | **トークンコストの抑制**。過去の議事録を生のままプロンプトへ投入しない。会議後に圧縮した成果物だけを持ち回り、プロンプトへの注入は上限トークン内に収める |

### R12〜R14の設計方針(実装ノート)

- **文脈の注入(R12)**: 通訳セッション開始時に「会議ブリーフ+当会議のローリング要約+用語集+直近発言」を
  圧縮コンテキスト(上限付き)としてモデルinstructionsへ渡し、会議進行に応じて定期更新する。
  `gpt-realtime-translate` がinstructions/用語集注入を受け付けない場合は、instructions対応の
  Realtimeモデル(gpt-realtime系)による音声→音声通訳へ切替えて文脈対応を優先する(要調査タスク)
- **継続学習(R13)**: 会議終了ごとにバッチで議事録から3つの小さな成果物へ**蒸留**する:
  (a) 用語集(term→訳語対)、(b) スタイルプロファイル(定型句・自分の言語→相手の言語の対訳ペア・話し方の特徴)、
  (c) トピック別要約。原文の議事録は保存のみで、プロンプトにはこの蒸留物だけを使う
- **コスト制御(R14)**: 蒸留物には固定トークン上限(例: 合計~2k tokens)を設け、超過時は再圧縮。
  必要に応じて議題との関連で過去要約をtop-k選択して注入(全量投入の禁止)。蒸留はローカルLLMでも可

## R15〜R17: v3アーキテクチャ(タップ方式・話者分離・発話集約)

Zoom実地テスト(2026-08-06)の知見: 既定出力を仮想デバイスへ切替えるリレー方式は
「音量制御が効かない・音が小さい・声が届かないことがある」を招いた。ユーザー提案により方式転換。

| ID | 要求 |
|---|---|
| R15 | **タップ方式(既定デバイス無変更)**: 「● 開始」でシステム既定出力・既定入力を**一切変更しない**。会議音声はCore Audioプロセスタップ(macOS 14.2+)で「実際に鳴っているシステム出力」から取得し、聞こえ方・音量操作はアプリなし時と完全に同一。自分の声はZoomが実マイクを直接使う(生声経路にアプリを挟まない)。**通訳モード区間のみ**既定入力→仮想マイク(NinjaMic 16ch)へ一時切替(=相手へは無音)し、AI音声をそこへ再生、終了時に即復元。旧方式(仮想デバイス2ch受信・リレー・常時パススルー)は廃止 |
| R16 | **話者分離(段階導入)**: 相手音声を話者ごとに識別しS1/S2…でログに表示する。第1段階の設計と第2段階の実装(S10: sherpa-onnx埋め込み+オンラインクラスタ)は完了。可変話者数(V2)は未着手。当初の段階分け=第1段階は設計(ローカル話者埋め込みクラスタリング/Deepgram diarizationの比較)、第2段階で実装 |
| R17 | **発話の集約(ブツ切れ禁止)**: providerの`completed`を製品上の発話確定と同一視しない。直接接続のクラウド相手ch・自分chは短い安定化窓で音声時刻順へ戻し、同一話者の連続する確定を近接時間内(~2秒)で1セグメントへ結合してから、**意味の通る単位で翻訳**する。安定化中に可変なのはログ末尾のdraftだけで、確定後は別発話IDで上書きしない。Appleは短時間の文字安定だけで強制確定せずnative確定、Whisperは既存VADの発話単位を使う。受理したfinalは原文IDを保持し、後着の別IDを連結しない。同一ID訂正は置換、撤回は削除とし、翻訳と議事録の根拠を一致させる。翻訳出力は訳文のみ(解説・注記の混入禁止)。相手音声のマイク回り込みはsystem tap参照AECでSTT前に抑制し、後段類似度ガードは補助防壁として残す |

## R18: 会議音声の録音保存(明示オプトイン)

| ID | 要求 |
|---|---|
| R18(v2) | 会議音声の永続保存(録音)は**既定オフ**で、相手の許可を得てユーザーが明示的にオンにしたセッションだけローカルへ保存する(製品の基本形は文字起こし・議事録アプリ=[SPECS S47](SPECS.md))。オンにした場合の保存総量は上限([SPECS S35-9](SPECS.md)、既定8GB)を超えた分だけ古い順に音声のみ自動削除(文字・議事録は永久保存)。録音した音声は誤訳検証・再現テストの素材を兼ねる(旧v1の「自動保存+1GBローテーション」は2026-08-24に上書き) |

## R19: 通訳モード(逐次 / 同時)

| ID | 要求 |
|---|---|
| R19 | (v4, 2026-08-08 ユーザー指示=EpiAgent完全準拠)通訳は2方式を**設定ではなくUI操作で使い分ける**: 登録した発話アシストキー=常に逐次通訳(R6-R8/S60-8)、ヘッダーのswitch(**Boost選択中だけ表示**=R25-4)=同時通訳ON/OFF(Listen中のみ有効。ONの間は発話アシストキー無効)。**同時通訳はPTT操作を使わない常時通訳**で、相手に届くのは**翻訳AI音声のみ**(v3の原声ミックスはクリップ・混濁の根源として廃止)。この区間は既定入力→仮想マイクへ切替え、AI訳を仮想マイクへ送出する。自分の生声を届けたい場合は同時通訳をOFFにする(生声のみ=素通し) |

## R20: スレッド初期化

| ID | 要求 |
|---|---|
| R20 | UIの1ボタンで**現在のスレッド(発言ログ・LiveMinutes・翻訳文脈)を初期化**できる。Listen中でも操作でき、以後の書き起こし・議事録・文脈注入は初期化後の内容だけを使う(新しい会議への切替を再起動なしで行う) |

## R21: ロスレス取込(2026-08-07 ユーザー指示)

設計の経緯は[archive/DESIGN-AUDIO-ENGINE-V4.md](archive/DESIGN-AUDIO-ENGINE-V4.md)(役割終了)。現行の正は本書と[SPECS.md](SPECS.md)。

| ID | 要求 |
|---|---|
| R21 | **スピーカー(システム出力タップ)に入った音声はすべて拾ったうえで、整合性のあるリアルタイム文字起こしを行う**。(a) 自分が話している間も相手の書き起こしが落ちない (b) 逐次通訳のAI音声送出中も相手の声は聞こえ続け、議事録に記録され続ける (c) キャプチャ〜STT投入の間で音声フレームを破棄しない(フェーズ・セッション状態・過負荷を理由にした破棄の全廃)。AEC等の信号処理は入力1フレームにつき処理済みまたはraw縮退をexact 1回返し、故障してもcaptureを止めない。採否判定はテキスト意味層だけで行う |

## R22: 通訳の逐語コミットと再生フィードバック(2026-08-07 ユーザー指示)

| ID | 要求 |
|---|---|
| R22-1 | **同時通訳は逐語コミット型**: 数秒ためたソースを逐次訳すが、**一度流し始めた訳を頭から書き換えない**(書き換えると送出済み音声と矛盾し支離滅裂になる)。話し始めた発話は必ず最後まで訳し切る(完走保証)。エンジン(gpt-realtime-translate / 自前SimulEngine)はこの不変条件を満たす範囲で性能により選択する |
| R22-2 | (撤廃 v8)動的ダッキングは原声ミックス廃止(R19v4)により対象消滅 |
| R22-3 | **再生位置ハイライト**: 逐次通訳のAI音声送出中、訳文の**どこまで再生されたかを文/フレーズ単位でUIにハイライト表示**する |

## R23: 言語対称性(2026-08-07 ユーザー指示)

| ID | 要求 |
|---|---|
| R23(v5) | **言語機能はCore-12の型境界と実行pair capabilityを分離する**。(a) 実装・prompt・閾値・UIへ特定pairを手書きしない (b) セッション中のpair切替後もR1〜R22を壊さない (c) 新機能は現SELECTABLEのja/en/zh-Hans/koと、qualification後の非既定Core言語を最低1件検証する (d) SELECTABLEを翻訳品質の根拠にせず、source/target/mode/path/provider snapshot別のqualified capabilityだけで翻訳を開始する。pathはlocal/direct/relay、旧`auto`はR26 migration読込互換だけに残し通訳先へ使わない |

## R24: 資料コンテクスト注入(2026-08-09 ユーザー指示。商談ユースケース)

| ID | 要求 |
|---|---|
| R24-1 | **自社資料の添付**: 商談前にピッチデッキ等の自社資料(PowerPoint/PDF/テキスト)を参考資料として添付でき、そのコンテクスト・ワードチョイス(製品名・技術用語・定型表現)に基づいて同時通訳・翻訳が調整される |
| R24-2 | **相手方資料の添付**: 相手企業のドキュメントも添付でき、両者のコンテクスト・語彙の中で訳語選択が最適化される(例: 相手社内の製品呼称・役職名を相手の流儀で訳す) |
| R24-3 | 添付資料はR13の蒸留物(用語集・スタイル・要約)と同じ枠組みへ変換して注入する(R14のトークン上限・top-k選択に従う。生の資料全文をプロンプトへ入れない) |

- 実装ノート: 資料→蒸留はpipeline/minutes系の蒸留器を再利用。会議ブリーフ(S2-10)の拡張として設定UIに添付欄を追加
- 知財ノート: root `confidential/intellectual-property/IP-ANALYSIS.md` M18に内部記録。
  通常実装者は [安全な索引](../../confidential/README.md)だけを参照する

## R25: 端末内標準と会議単位のクラウドブースト(2026-09-03 owner裁定)

2026-08-14の実声A/BではOpenAI Realtime transcriptionが最も安定し、whisper.cppには
反復幻覚、旧Apple実装には言語切替と偽無音注入の問題があった。2026-09-04の再設計は
言語別session、導入済みassetのみ、真のstreaming入力、volatile/final分離でこの前提を解消する。
採用は対応localeと再ベンチの範囲に限り、前提が変わる場合は再評価する(CORE-0b)。

| ID | 要求 |
|---|---|
| R25-1(v2) | **端末内モードをfresh installと日常会議の標準**とし、文字起こし・対応pairの逐次翻訳・議事録をクラウド利用枠なしで提供する。ローカルをベータ、劣化版、単なるフォールバックとして表示しない |
| R25-2(v4) | BoostのSTTは相手言語・selfLanguageをレーン単位で判定し、APPLE_SPEECH_LANGUAGES対応言語は端末内Apple優先・Whisper縮退、非対応/autoのみcloud（Personal=OpenAI Realtime transcription、Commercial=relay listen）とする。外部APIは通訳2方式の音声翻訳・議事録LLM・非対応言語のSTTに限定する。Boostの入場は、Personal版では認証付きAPI probeの2xx、Commercial版ではserver-authoritativeな認証・利用可否・残量のfresh proofで判定する。未確認、無認証の到達、期限切れproof、relay構成済みは「利用可能」の証明にしない |
| R25-3(v2) | クラウドSTTが開始できない、または継続不能になった場合は **端末内STTへ縮退**し、文字起こし・会議参加を継続する。端末内はR25-5のApple優先とWhisperフォールバックを同じ選択規則で使う。縮退で同時通訳等が利用不能になる場合は明示する |
| R25-4(v9) | 起動時にBoost利用可否を自動確認し、操作前に結果と必要な操作を表示する。確認は端末内エンジン準備を待たず、Boostの選択・課金とは分離する（2026-09-10 OWNER承認）。Headerの「ブースト」はswitchではなく、**現在または次に開始する1会議だけ**への入場を要求する`aria-pressed`付きtoggle buttonとする。signed-outは共通ログイン面、Free/利用枠不足は「Boost時間を追加」を主CTA、「プランを見る」を副CTAとする面、利用可否不明は有界再確認へ分岐し、業務状態をdisabledでdead endにしない。認証・残量・API・meeting generationのfresh proofが揃うまでBoost選択・cloud送信・予約・課金effectをcommitしない。入場後の表示はLocal、Boost active、Boost degradedの三態とし、degradedは橙色でBoost選択を保ちつつ実効laneのLocal縮退を単一文で示す。Boost再押下は開始中・degradedを含め、現在の逐次・同時発話、provider、音声route、relay reservationを停止確認してからLocalへ戻す。停止確認に失敗した場合はLocalを偽装せず、再試行可能な`boost-leaving`を表示する。同時通訳はBoost選択中だけ表示し、一時障害後も自動再開せず明示ONを要する。確認面・OFFの停止barrier・購入成功後の同一intent継続は、[処理モード状態モデル](../../docs/product/PROCESSING-MODE-STATE-MODEL.md)を正本とする |
| R25-5(v2) | **macOS 26+の端末内live STTは、明示localeのSpeechAnalyzer assetと音声認識権限が導入済みならApple SpeechAnalyzerを優先**する。`auto`、未導入、非対応、権限不備、起動失敗はwhisper.cppへフェイルオープンする。会議Startはasset download/TCC promptを行わず、明示的な端末内言語準備だけがこれを行う。Appleのvolatileは表示だけに使い、翻訳・話者分離・永続化・議事録はfinalだけで駆動する。偽無音keepaliveは禁止する |
| R25-6(v2) | Settingsは「一般 / 言語 / 会議 / 音声 / 保存とプライバシー / アカウント」の安定カテゴリへ分離する。processing modeは選択項目にせず、端末内を通常経路、ブーストを会議ごとの操作として説明する。通常項目は自動保存へ統一し、API key等のcredentialだけ明示保存する。modalは初期focus、Tab循環、Escape、入口へのfocus復帰を満たす |
| R25-7 | Boostは通訳lane・議事録LLM（非対応言語のレーンのみcloud STTも必須）とし、任意の同時通訳を加えた高性能bundleである。Commercialはserver-authoritativeな必須cloud laneのfresh availabilityが揃った場合だけ`boost-active`へcommitする。議事録だけの稼働中障害は`boost-degraded`として議事録を端末内処理へ縮退し、安全なSTT・翻訳・同時通訳は継続できる。復旧はgeneration / intent / account / relay epochを再検証し、過去発言をクラウドへ暗黙再送しない。Commercialの議事録はmetered relay以外へ直結しない |

実装済み動作の詳細は [SPECS S32/S61/S62](SPECS.md)、lane不変条件は
[PRINCIPLES CORE-1](PRINCIPLES.md#core-1)を正とする。

## R26: Language Settings V2(2026-08-22 owner裁定)

言語設定は`selfLanguage`と`otherLanguage`の2値に限定する。選択肢はrelease-localの
exact 12 / `SELECTABLE_LANGUAGE_IDS`から生成し、初回起動時だけmacOS優先言語列を参照する。
以後は完全stickyとし、動的catalog、57言語検索、wizard、mode/profile UIを日常の設定に戻さない。

| ID | 要求 |
|---|---|
| R26-1(v2) | fresh installは`app.getPreferredSystemLanguages()`をmainで1回だけ読み、決定したpairをV2 fileへ原子保存して直接cockpitを開く。初回wizard・完了操作・Start gateは設けない |
| R26-2(v5) | `LanguagePreferencesV2={schemaVersion:2,revision,selfLanguage,otherLanguage,selfLanguageSource,v1MtimeAtMigration}`をmainの専用store/serviceだけが保存する。rendererからはtyped snapshot/command IPCだけを使い、legacy `settings.json`の`myLang/meetingLang`書込と`LISTEN_SET_LANGS`を正本にしない |
| R26-3(v9) | Headerは`相手の言語`→`自分の言語`、Settingsの言語節は同じ2 selectだけとする。結合button、`聞く`、`使い方`、popover、検索、checkbox、地域filter、capability matrixは置かない。各selectは編集対象のfieldだけを更新し、反対fieldをswap/flipしない。same-language pairも正当である。pending中は両selectをdisable、失敗/timeoutは元値へrollbackする。アプリ表示言語はmacOS設定に追従し、対応する12言語以外は英語へfallbackする。Generalからの明示選択と既存のsystem/ja/en設定は互換保存し、変更してもmeeting pair・runtime・翻訳対象を変えない。対応集合・locale解決・RTLはS26-9に従う。fresh installはOS表示言語でchromeを直ちに描画し、選択wizardでStartを止めない |
| R26-4 | 会議中にruntime言語をprofileから外してもpairは黙って変えない。desired外でもcommitted/pending/local/cloudのいずれかが参照中なら「この会議で使用中」として残し、別pairがstableになれば解除、変更しなければ終了時にdesiredへ収束する。基本言語変更も会議中は次回から適用する。過去segment/翻訳/議事録を削除・再解釈しない |
| R26-5(v2) | `otherLanguage=null`を正常状態とし、非modal notice`相手の言語を選ぶと、翻訳と通訳を利用できます。`を出すがStartは常に操作可能とする。具体的otherが必要な翻訳/通訳操作だけをclosed reasonで拒否する |
| R26-6(v4) | active capability切替はactiveEpoch単位のlast-write-winsとし、pair/mode/display path/local・cloud別directional capability IDs/epochを不可分なtupleで保持する。Headerのpair変更とmode-only変更はいずれも新epoch、profile保存だけ同epochとする。failed/superseded epochを再利用せず、旧epochのcallback/ready/PCMを新selectionへ適用しない。capture、AudioJournal、議事録、meeting IDは継続。逐次は旧発話完走後、liveは確定済みphrase境界で移る。localは`not_required/pending/applied/unavailable`、cloudは`not_required/pending/applied/degraded/unavailable`を分離し、required applicationのjoin前にstableを名乗らない。cloud-only pairでlocal readyを捏造せず、cloud停止時も録音/議事録を続け翻訳/通訳をidleと表示する。料金surfaceの実効modeはSpeak実行状態に従い、`live=simul`、`recording/translating/speaking=consecutive`、`idle=listen`とする |
| R26-7(v3) | V2がない既存installはV1 profileを優先し、次にlegacy settings、最後にmacOS初期値の順で1回だけmigrationする。旧`auto`は`otherLanguage=null`、core外はOS列から安全再計算+`migration_review_required`とする。malformed/future V2 rawは上書きずread_errorとし、Startは止めない |
| R26-8(v4) | 言語UIはPersonal/Commercial共通component/copy/stateを使い、keyboard、Full Keyboard Access、Escape/focus return、320/934/1440px、200% zoom、light/dark/Increase Contrastを満たす。Core-12の順序、日本語名、native endonym、directionは実装から独立したhuman-reviewed fixtureと生成catalogの両方に一致させる。native selectの各optionは`lang`と`dir=auto`でendonymを示し、select外のArabic endonymは`bdi[lang=ar][dir=auto]`で隔離し、国旗・色・言語コードだけで表さない |
| R26-9(v5) | 製品選択肢はexact 12のstatic release定数とし、各言語のqualificationがgreenになったreleaseだけでSELECTABLEへ含める。言語追加はengine releaseで行い、動的catalog更新・57言語metadata UI・日常のsurfaceの品質matrix/badgeは作らない |
| R26-10(v3) | V2 pairの保存成功後だけLF-16をmain内部起動する。save failureはruntimeを変えない。distinct pairのactive翻訳はpreferences revisionをCASにしてsafe boundary後に新epochへ切り替え、same-language/`other=null`はPersonal/local/relayの通訳runtimeをphrase boundaryで物理停止してListenにexact pairを反映する。後続のdistinct pairは会議終了まで保持した最後のauthorized mode/pathからnew epochを再構築する。どの受理revisionも古いasync作業を無効化し、epochはrendererに公開せず旧callbackを無視する。local会議の課金通知dedupeはcloud epoch非依存のmeetingId fallbackを使う |
| R26-11 | Apple local翻訳はpairごとに`installed/supported/unsupported/unknown`をmainが保持する。Settings表示時と逐次通訳開始直前はcacheでなく強制probeし、有限timeout/失敗は事前状態がない場合unknown。既知supportedは一時失敗で降格せず、ユーザーの明示prepare成功後だけinstalledになる。installed以外はlocal翻訳featureだけを止め、録音/STT/AudioJournal/議事録は止めない |
| R26-12 | 同時/逐次通訳はaction直前にLF-15を実行し、現在のV2 pair、bundled static capability、認可selectionの実効pathを正として利用可能性を判定する。拒否はfeatureだけに限定し、Start/capture/STT/AudioJournal/議事録は継続する。認可された初回featureは既存runtime ownerがe1を作り、relay初回sessionに渡す |
| R26-13 | Personal BYOKはCommercial quotaへ未結線、CommercialはLF-18でcurrent feature laneを判定する。購入復旧single-flight中は開始から15秒以内（境界を含む）を`recovery_pending`、超過を`unknown`とし、quota failure/invalidは`unknown`、blocked/unentitled/seconds<=0は`exhausted`、positive+warnは`warning`、positiveは`available`とする。billing v1の`grace`は型予約のみで返さない |

## R27: OWNER同意済みローカル音声回帰コーパス

実音声不具合の修正は、OWNERが対象と回帰利用を明示したローカル音声による永続的な証拠を持つ。
保持と禁止境界の正は[root Security & Privacy §4.4](../../docs/security/SECURITY-PRIVACY.md#44-owner明示同意済みの恒久ローカル回帰コーパス)とする。

| ID | 要求 |
|---|---|
| R27-1 | raw音声は製品workspaceのGit追跡外領域に`0700/0600`で保持し、Git、GitHub、CI artifact、ログ、chat、cloud、外部providerへ送信しない。元ファイルを上書きも削除もせず、コーパスの削除は対象を特定したOWNERの新たな明示指示がある場合に限る |
| R27-2 | 追跡manifestはrawのSHA-256、sample rate、channel数、duration、capture stage、既適用gain、clipping不可逆性、内容非依存のscenario/期待結果/digestだけを閉じたshapeで持つ。音声本文、STT/翻訳本文、URL、元path、秘密値は0とする |
| R27-3 | legacy micの`post-stt-gain-v1`/6倍は安全に1/6変換し、飽和したsampleは復元不能と記録する。runnerはremote参照とpre-AEC micのexact 50ms pairを実AECに通し、AEC後に製品同等の6倍gainを適用したmeだけをSTTへ送る。新規mic収録は`pre-aec-raw16k`/gain 1に限る |
| R27-4 | AEC後のremote/me pairを単一monotonic clockから20msまたは50msの実時間cadenceで送る。20ms/50msの再frameは末尾を捨てずbyte-exactに戻り、AEC入出力数、両laneの時間差、欠落、cadence drift、STT final latency、translation latency、子process残留を数値上限で判定する |
| R27-5 | silent-near-endはremote finalを最低1件残し、accepted me finalを0件とする。double-talkはremoteと真正meをともに最低1件残し、speaker bleedをmeに採用しない。判定は本文を出力せず、productのVAD/STT/lane arbitration/translationを通したcount、latency、content digestで行う |
| R27-6 | 公開CIはrawを必要としないsynthetic fixtureで回帰機構を検査する。OWNER端末release gateは実コーパス、実AEC helper、実ローカルWhisper、実native translation helper、全scenarioの回帰digestを必須とし、不在と不一致を`RED`の非ゼロ終了にする。digestは本文を含まないSHA-256の有限allowlist（1〜4個）とし、ワイルドカードを禁止する。開発profileのtyped `SKIP`をrelease成功としない |
| R27-7 | 本要求は一般的な顧客・第三者音声の恒久保存権限に拡張しない。runnerは専用loopback portと自分が起動したPIDだけを所有し、動作中のアプリ、会議、音声再生、production、paymentへ作用しない |
| R27-8 | 本要求は一般的な顧客・第三者音声の恒久保存権限に拡張しない。runnerは専用loopback portと自分が起動したPIDだけを所有し、動作中のアプリ、会議、音声再生、production、paymentへ作用しない。rawとSTT/翻訳本文は標準出力、ログ、証跡に出さない |

## V: セルフチェック機構(受け入れテスト)

「直した」と報告する前に、**仮想エージェントで R1〜R9 を自動検証**する。

| ID | 検証 | 方法 |
|---|---|---|
| V1 | R2/R3 | **仮想会議相手**: 既知スクリプトの相手言語音声WAVを会議chへ注入 → 発話ログに相手言語の原文+自分の言語の訳が出ることを文字列で自動判定(既定フィクスチャ: 相手=en/自分=ja) |
| V2 | R5 | **仮想自分**: 既知スクリプトの自分言語音声WAVをマイク経路へ注入 → me原文+相手言語訳を自動判定(既定フィクスチャ: ja→en) |
| V3 | R7/R8 | 通訳モードON状態で自分言語WAV(+割り込みの相手言語WAV)を注入 → 仮想マイク出力の信号(RMS)と出力transcriptに**相手の言語のみ**が含まれることを自動判定。**複数の言語組合せで実行**(現行: ja→en / en→ja / zh→ja。R23) |
| V4 | R1/R4 | リレー出力・パススルー出力の信号RMSで導通を自動判定 |
| V5 | R10 | 各フェーズを強制遷移・強制エラーさせた後に V1 が再び通ることを自動判定 |
| V6 | R11-2 | **現状はユニット+モック**(`watchdog.test.ts`: 開始後に1回だけ警告 / 読まれていれば警告しない / idle復帰後は発火しない)。**実デバイスの開閉によるE2Eは未実装。前提にしていたT71(S33)は2026-08-15に完了したため、着手可能で未実装** —— 仮想マイクの開閉主体が renderer/main のどちらになるかで試験の書き方が変わるため、T71(音声I/Oの所有権をmainへ)の後に設計する |
| V7 | R12/R14 | 文脈依存の発話(代名詞・用語)を含むテストスクリプトで、注入コンテキストが訳へ反映されることをLLM判定。注入プロンプトのトークン数が上限内であることを機械判定 |
| V8(V12方式) | R19 | **S-Vネイティブ経路**: E2E専用でVoiceAgentの取込デバイスを仮想マイク(NinjaMic 16ch)へ上書きし、自分言語WAVを`audio-play`で仮想マイクへ再生 → `audio-feed`→VoiceAgent→通訳セッションの実経路で、翻訳音声受信バイト>0、480サンプル取込/送出カウンタ>0、S-T由来のme原文+実際の送出訳セグメント記録、OFF後idle復帰を自動判定(既定フィクスチャ: ja→en)。`/inject/mic`はlive音声へは使わない |
| V9(v2) | R5/R10 | **実マイク経路のクローズドループ**: 既知フレーズWAVを低ch full-duplex loopbackへ再生→main所有`audio-feed` 48k取込→16k STT lane→local Whisper→me final文言一致を自動判定する。低gain(-26dB)でBTマイク相当を模擬し、親shellのAPI keyへ依存しない。NinjaMic 16ch mono readbackのchannel-mix減衰を製品ゲイン不良と誤判定しないよう、測定器選択は製品の仮想マイク選択と分離する(`npm run test:e2e:mic`) |
| V10 | R18/R10 | **過去録音ソーク**: userData/recordings の実会議録音をリアルタイムペースで会議chへ注入+抜粋をV9経路(仮想マイクループバック)で自分chへ流し、状態応答・セグメント増加・idle維持を自動判定(`npm run test:e2e:soak`) |
| V11 | R21 | **両者同時発話ロスレス**: 相手ch(タップ)と自分ch(マイク経路)へ既知WAVを**同時に**注入し、(a)相手final・me finalの両方が出る (b)相手finalの到着が注入完了から5秒以内(推論直列化の再発検知) (c)speaking強制遷移中の相手ch注入でもfinalが出る (d)`/state`のch別流量カウンタでjournalDropped=0 を自動判定 |
| V12(v10) | R25 | `commercialHeaderUx.e2e.ts`はfresh/legacyのLocal開始、signed-out→AuthEntrySheet→同一intent再開、Free/残量不足→追加時間/プラン、unknown→有界再確認、ready→確認あり/なし、必須3 laneが揃ったBoost active、minutes-onlyを含むBoost degraded、Boost再押下→Local、320/934/1440pxを**visual/interaction oracle**として確認する。production-effectはpreviewで代用せず、実IPCとfake effect portsでfresh proof前のcloud送信・予約・課金=0、待機中Local/logout/generation変更の後着effect=0、初回入場失敗時のLocal維持、active後障害の選択維持+実効lane、議事録復旧時の過去発言再送=0、音声lane停止後の同時通訳自動再開=0、authority lossの`seal→purchase dispose→meeting/relay stop→tombstone→account_invalidated once→release`を検証する。Header・詳細・確認面・同時通訳は同じpresentation selectorだけを参照する |
| V13(v11) | R26 | fresh/legacy/corrupt/futureでOS列1回、V2原子保存、sticky再起動、raw上書き0を検証する。Header/Settingsの2 select、Core-12全IDのself/other実操作、独立reviewed fixtureによるnative endonym/directionの反証、反対field不変、same-languageの議事録説明と翻訳asset確認0、pending二重操作0、rollback、other=nullでStart可、検索/checkbox/matrix/wizard 0、Personal/Commercial DOM/実AX/pixel一致、320/934/1440px・200%の必須操作到達性を検証する。アプリ表示言語のsystem/12言語/対象外英語fallback、全catalogの実文面とplaceholder、Arabic RTL、meeting pair不変、CommercialのAccount sign-in/out、発言ログの2軸・empty/loading/active・keyboard・永続化も実Electronで検証する。runtime切替はrapid/LWW/epoch、same/null↔distinct交差、AudioJournal drop=0、旧epoch PCM 0、newest-first backfillと旧language revisionの表示・保存0を別途検証する |
| V14(v2) | R1/R10/R15 | **開始ボタンの実音声閉ループ**: freshなPersonal appでwizardを経由せずrendererの「● 開始」→「■ 停止」/録音中表示→ScreenCaptureKit system tap→local Whisper final→画面1行→停止→`remote.wav`/`segments.jsonl`→履歴1件を実操作する。UI parity fixtureをruntime証明に流用ず、再生フレーズのme/remote二重表示を0にする(`npm run test:e2e:start-real`) |
| V15 | R10/R26 | **Language Settings V2完了gate**: plan §1.6の`LE2E-01`〜`19`（`07b`含む20行）すべてにcommitとenv dump付き証拠を要求する。実provider指定行のfixtures/mockでのpass、assertion/artifactの欠落、`blocked_external`をcompleteとする報告を機械的に拒否する。TCC拒否/再許可、実cloudのnetwork切断/復帰、preferences raceを含む | `languageV2Phase8Evidence.test.ts` + `languageV2IpcCleanup.test.ts` + `languagePreferencesRace.test.ts` + `npm run test:e2e:language-v2` |

| V17 | R27 | 公開層は`npm run test:corpus:synthetic`でsilent-near-end/double-talkの判定機構と20ms/50ms完全性を検査する。OWNER端末は`npm run gate:local-corpus`で実AEC/Whisper/translation helperを通し、manifest hash、contentless metrics/digest、全scenario `PASS`、process leak 0を必須とする |

- 実行形態: `npm run test:e2e`(ヘッドレス。Electron+実オーディオデバイスを使用)
- 運用規約: **V1〜V5がすべて✅になるまで「修正完了」とユーザーに報告しない**。
  Language Settings V2の完了報告は加えてV15を通す。

## 分業体制

- **Claude = プロジェクトマネージャー**: 本仕様の管理、タスク分解、Codexへの実装指示書の作成、
  コードレビュー、セルフチェック(V)の実行と受け入れ判定、統合、ユーザーへの報告
- **Codex CLI = 実装者**: 指示書単位で `codex exec` により実装。1タスク=1指示書=1レビュー
