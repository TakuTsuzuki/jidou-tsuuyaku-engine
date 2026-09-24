---
id: engine/tasks
type: handover
status: active
updated: 2026-09-24
---

# タスクボード

> **役割**: engineの着手候補と未完事項。仕様はSPECS、検証gateはHANDOVERが所有する。
> **更新条件**: タスクの開始・完了時。T番号はbriefsと本書の双方で一意にする。
> **既知の番号衝突**(改番しない): T143 = 投げ銭とおねだり(S70、2026-09-12に本書で採番)/ 料金モデルの切替(S71、[briefs/T143](briefs/T143-pricing-model-switch.md)、2026-09-14)。

## オープン

以下は残件への入口。旧指示書の仕様値・工程を現在の要件として使わない。

| # | 再開点 | 状態・正本 |
|---|---|---|
| T143(S70) | おねだりの支払い接続・図鑑・言語文言 | [OPEN] 独立onedari移行後の残件。S70と[TIP-NUDGE](TIP-NUDGE.md)、[HANDOVERの9/14履歴](HANDOVER.md)を確認する |
| T149 | 会議の切り忘れを構造で防ぐ(無音判定の確定発話化・相手沈黙時の確認・字幕レール統合。根拠=9/18 runの相手沈黙116分) | ⬜ 指示書済み(2026-09-19)・未着手。指示書=[T149](briefs/T149-meeting-switch-off.md)。指示書中のS60-7 v2・S73-1〜3はSPECS未採番(S73はカレンダーで使用済み)のため、着手時に新IDを採番する |
| T144 | 月次利用計測と上限到達の導線 | [OPEN] 9/14引き継ぎに記載。現行料金正本との照合後に着手。S71 |
| T142 | 翻訳経路のUI残件 | [OPEN] [旧brief](briefs/T142-pair-route-ui.md)の未完範囲をS69と照合する。旧STT経路は再導入しない |
| T141 | 字幕翻訳の品質比較 | [OPEN] [ベンチrunlog](runlogs/RUNLOG-TRANSLATE-BENCH-2026-09-12.md)の未取得条件 |
| T139 | 購入画面の正式checkout配線 | [OPEN] DEC-45後はS38-U2と専用課金の[OpenAPI](../../billing/openapi.json)で確認する。旧価格・旧catalogを仕様根拠にしない |
| T138 / T137 | 実スピーカー同時発話・長時間実会議 | [HANDOVER gate](HANDOVER.md)から再開。旧Whisper縮退は現行指示ではない |
| T21 | 話者分離の実会議評価 | [OPEN] S10に対する複数話者の確認 |
| T58 | FlowMonitorの誤発火 | [OPEN] 実地データで現行S14-2との関係を確認する |

## 過去記録に残る未完事項

T41/T42/T43/T54/T55/T57/T59/T60/T71/T78/T80/T81/T102/T103/T113は、
過去記録に試験待ち・未着手・部分完了が残る。今回の文書整理では実装を再監査していないため、
完了とも現在の着手対象とも断定しない。再開時に現行SPECSと証拠で残件を確定し、上の表へ移す。
T140の旧owner確認待ちは実装後の状態ではない。現在の文字起こし方針はS69-2/R25-2とCORE-1、
未取得の実機・staging条件はHANDOVERを正とする。
T104〜T106の57言語着手計画は撤回済み。履歴の監査GOを現行の実装許可に使わない。

## 履歴

以下は日付当時の記録。旧「オープン」「未着手」「PM待ち」は再開命令ではない。
完了サイクル・判断経緯を保存するために残しており、仕様・料金・検証の正本を上書きしない。
新たな完了詳細はrunlogへ書く。

### 当時の記録: 完了サイクルの要約

- **v1〜v3(T1〜T16)**: 基盤構築→タップ方式への転換(R15)・話者分離V1(R16)・発話集約(R17)。全件完了
- **v4(T17〜T24)**: 言語制約・ライブ言語切替・3階層保存・録音耐クラッシュ・AI音声途切れ対策(マイク停止+Worklet連続再生)・R19ミックス+スライダー。T21以外完了
- **v5(T25〜T33)**: 通訳2方式の作り直し(R7v2 逐次=タップ後送出バッファ/R19v3 同時=liveセッション+トグルスイッチ)・E2E V8・スレッド初期化(R20)・訳バックフィル(S11-2)・音声経路3欠陥修正(尻切れ/スピーカー漏れ/AEC自己相殺)・me言語ゲート(S1-8)・RT出力言語のライブ追従(S11-3)・ヘッダーUI整理。全件受け入れ済み(E2E V1/V2/V5/V8緑+仮想マイク実測)
- **v6(T34〜T40)**: 信頼性4原則(ゲート一元化/フェイルオープン/流量自己監視/使用時参照)・区切り待ち設定+精度ベンチ(既定2.0s)・信頼性ギャップ4件(S8-12/S8-13/S8-6v2/S7-8)・話者分離の実測再校正(閾値0.75→0.55)・SafeSettings化(APIキーをrendererへ出さない)+会議ブリーフUI(S2-9/S2-10)。全件受け入れ済み

### 当時の記録: オープン

| # | タスク | 対象仕様 | 状態 |
|---|---|---|---|
| T148 | **専用カレンダーの作り直しと専用色**(`appCalendarId` の 3 段規則、保存先消失時は現在の書き込み先へ作り直し、`#2AA7A0`)。指示書=[briefs/T148](briefs/T148-app-calendar-recovery-and-color.md) | S74-2 v3 | ✅ 統合済み・配布ビルド実機 B11 OK。パワーアップの内容(議事録スタジオ)を root pricing owner-14(暫定)とシート文言で整合 |
| T147 | **議事録スタジオ P1b: 引き算と是正**(2 系統監査の統合。保存する事実を confirmedAt/linkedEvent の 2 つに、予定は `{eventId,calendarId}` で所有、ノート単位の直列キュー、許可ダイアログは request-access のみ、AP-106 entitlement)。指示書=[briefs/T147](briefs/T147-minutes-studio-p1b-subtraction.md) | S73 v3 / S74 v2-v3 | ✅ 統合済み・配布ビルド(Personal)実機 B1〜B6 OK・Commercial 起動 B7 OK([runlog §3b](runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md))。残 = Commercial 配布パッケージ(owner の authority 入力)、専用色、削除された専用カレンダーの再作成 |
| T146 | **議事録スタジオ P1**(確定シート→暫定予定を確定版へ更新、書き込み先カレンダー選択、`jido://`+loopback deep link、有料境界)。設計=[design/MINUTES-STUDIO](design/MINUTES-STUDIO-2026-09-21.md)、指示書=[briefs/T146](briefs/T146-minutes-studio-p1.md) | S74-0〜5 / S73 v2 / R28 | 🔶 **P1 全 packet 統合済み**(Codex gpt-5.6-sol 並列→PM 統合。unit 緑・build 緑)。**残 = owner 実機受け入れ** A1〜A9 = [runlog](runlogs/RUNLOG-MINUTES-STUDIO-P1-2026-09-21.md) §3 |
| T145 | **会議ノートをカレンダーへ残す(S73/R28)**: EventKit helper `calendar-apple`+アプリ所有「自動通訳くん」カレンダーへの冪等 upsert、既存予定は題名借用のみ、設定既定OFF+許可要求。設計=[design/CALENDAR-SYNC](design/CALENDAR-SYNC-2026-09-21.md) | S73 / R28 | 🔶 実装済み(unit 緑+typecheck。**owner 実機受け入れ待ち**=design §7: 許可ダイアログ・Calendar.app の検索一致・再開更新・削除連動) |
| T143 | **投げ銭とおねだり(S70)**: 料金は端末内無料/Boostチケット/投げ銭(300円から・既定550円)の3枚に簡素化。1か月後・会議外・一段落の瞬間だけ、12言語それぞれ書き下ろし(文化圏の物語・道化・ミーム、偉人名言の投げ銭版)の一言+マスコットでおねだり。×/また今度/300円から応援。払った人には設定にオンオフ。プロトタイプ(記録はlocalStorage、支払い実績はserver未接続)。指示書=[TIP-NUDGE.md](TIP-NUDGE.md) | S70 / CORE-7 | 🔶 プロトタイプ実装・撮影済み / server接続とmain移設が残り | |
| T142 | **どのペアがBoostかを一目で分かるUIで明記**: S69-1(typed route+単一selector)着地、相手言語selectの接尾辞と設定>言語の一文を配線し実画面で確認(Packet 2の主要部)。残り=T141判定のcatalog流し込み(Packet 1)とBoost入場文への一文追加。指示書=[briefs/T142](briefs/T142-pair-route-ui.md) | S69 / CORE-7 CORE-1 | 🔶 型・selector完了 / 配線はT141結果待ち | |
| T141 | **字幕翻訳ベンチ Apple MT vs OpenAI**: `npm run bench:translate`(harness実装済み)。22方向の遅延+blind pairwise判定。Apple側の実測は済(first delta p50 42〜51ms、[RUNLOG](runlogs/RUNLOG-TRANSLATE-BENCH-2026-09-12.md))。品質判定の実行はowner(OPENAI_API_KEY)。判定規則は[briefs/T141](briefs/T141-translate-quality-benchmark.md) | S68 S69 / CORE-5 CORE-8 | ⏸ owner実行待ち | |
| T140 | **R25改訂: BoostのSTTを端末内Apple固定、外部APIは通訳2方式+議事録LLMのみ**(2026-09-12 owner裁定)。仕様先行(R25-2/3、CORE-1表、S39-10/S62、新S69)→relay STT laneの撤去→E2E+実音声gate。着手前にownerへ4つの分岐を確認。指示書=[briefs/T140](briefs/T140-boost-stt-local-fixed.md) | R25 / S61 S62 S39-10 / CORE-1 CORE-2 CORE-8 | ⏸ owner確認待ち(§0) | | 実装済み c4026b2、残=E2E記録・CORE-8・staging確認
| T139 | **柔軟な課金の表現(UI配線wave)**: S68の型・純関数は着地済み。残り=購入画面のcatalog(固定pack+任意額の入力+一回/月額)、0円→無料継続導線、特典(developer_contact等)のentitlement駆動表示、最終確認画面の「利用者が入力した額」と対価表記、N時間設定時の残量表示。owner-9(2026-09-12)で投影v2の3カード、購入composer(チケット枚数・任意額チャージ・応援、S68-7)、特典表示(S68-3)、法定文面(S68-4)、12言語文言まで実装し、Playwright実画面(1440/320、ja/en)で確認。解説動画=`test-results/explainer/2026-09-12/`。残り=正式提供後のcheckout配線(server契約のcustomer_set/feature_entitlements改版待ち)と端末内N時間UI(現状N=なしでUI不要) | S68 / CORE-7 CORE-6 | 🔶 UI完了・live配線は契約待ち | |
| T138 | **Macスピーカー回り込みの再発防止**: 主軸へ未統合だったsystem-tap参照WebRTC AEC3を現行Apple/Whisper共通のListen/me手前へ移植。raw録音維持、capture-owned timeline、200ms exact-once縮退、helper系譜/ライセンス同梱を実装。179.05秒の本人無言replayは誤me窓0、38.35秒replayは本人3窓を保持。Personal実スピーカー306.65秒は6133/6133処理・fallback/invalid 0・remote final 29・durable me 0。package/Keychain非blocking起動も確認し、実同時発話だけを継続gateにする | R17 R21 / S64 S55 | 🔶 実装・replay・package・無発話実地完了 / 同時発話実地待ち | (旧T133。briefs/T133と衝突したため改番)
| T137 | **Kanary型ローカル字幕再設計**: modern SpeechAnalyzer provider、導入済みexact localeの自動優先、Whisper縮退、volatile/final後段分離、話者embedding非待機、配布helper/TCCを実装。日英5 fixtureでfinal exact、final lag中央値960→203ms、30秒入力でframe drop 0を確認。実会議と60分×2 laneはrelease qualificationとして継続。証跡=[RUNLOG](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md) | R25-5v2 / S62 | ✅ 実装・短時間A/B完了 / 長時間実会議は継続gate | (旧T132。briefs/T132と衝突したため改番)
| T21 | **話者分離の実会議チューニング**: `scripts/experiments/diarize-real-check.ts`で実録音の同一話者内類似度を実測(mean 0.469、重心比較実効≈0.68)。合成音声校正の旧閾値0.75は実データでほぼ全窓S?化していたため**0.55/margin 0.1へ再校正**。実2話者会議データでの再検証は録音が溜まり次第 | S10 | ✅ 初回校正済み(2話者実録音での検証は継続) |
| T34 | **同時通訳の区切り待ち設定**: SilenceGate(無音スプライス)実装+⚙スライダー`liveHoldSec`(0〜5s)。translations APIはVAD設定不可(実測)のためクライアント側で翻訳単位を制御 | S8-11 | ✅ 受け入れ済み(170テスト+E2E緑) |
| T35 | **遅れ時間×精度のベンチ**: 実会話42s+合成38sで0.5/1/2/3.5/5sを掃引(scripts/experiments/live-delay-bench.ts)。結果: adequacyはほぼ横ばい(5点、1sのみ3)、fluencyは2sが最良(8)、平均遅れは0.5→2.4sで単調増。**既定値=2.0sに設定**。既知の限界: 固有名詞の誤訳(中国市場→15市場等)はholdでは改善せず=文脈注入(S8-6)側の課題。区切り数メトリクスは未計測(0固定のバグ)。素材を増やした再計測は次サイクル | S8-11 | ✅ 実施済み(既定値反映) |

| T36 | **STTゲート一元化+孤児partial削除**(再発防止): `gateSttEvent`純関数にpartial/final両対応で集約、final破棄時は`TRANSCRIPT_REMOVE`で画面の孤児行を削除 | S1-8v2 | ✅ 受け入れ済み |
| T37 | **SilenceGateフェイルオープン化**(全損バグ対策): 適応閾値(ローリングピーク比+絶対下限)、release 1200ms、8秒無転送で自動バイパス+警告 | S8-11v2 | ✅ 受け入れ済み |
| T38 | **音声流量の自己監視 FlowMonitor**: ホップ別カウンタ(mic→gate→RT→renderer→worklet)+停滞検出ルール(mic停滞/gate堰き止め/再生詰まり)+自動復旧・警告。V8に流量検証を追加 | S14 | ✅ 受け入れ済み(181テスト+E2E V8で流量実測 mic=156/gate=82) |
| T39 | **信頼性ギャップの仕様化と実装**: S8-12(失敗経路の通知と復帰)/S8-13(録音とliveの開始競合ガード)/S8-6v2(live中の文脈15s毎再注入)/S7-8(フェーズ別強制復帰上限+リトライ枯渇通知)を仕様化し、隔離していたテスト11件を正式復帰 | R10 R12 S8-12 S8-13 S7-8 | ✅ 受け入れ済み |
| T40 | **SafeSettings化+会議ブリーフ**(並行セッション実装をPM受け入れ): SETTINGS_GETはAPIキー実値を含まないSafeSettings、SETは差分パッチ+変更キー別の副作用選択。会議ブリーフ(議題・参加者・用語集)を設定UIへ(S2-9/S2-10/S7-9) | S2-9 S2-10 S7-9 | ✅ 受け入れ済み(196テスト+E2E緑) |

| T41 | **フレーズ再プリロール+途切れの機械検知**(実地: Discordマイクテストで途切れ報告): liveのリング残量ゼロ運転(到着≈消費レート)がジッタ即欠落になる構造を特定し、フレーズ間再プリロール(400ms)へ変更。worklet underruns/rebuffersカウンタを流量報告・V8へ配線 | S8-14 | ⬜ 実装済み(E2E実測待ち) |

| T42 | **随伴デバッグアプリ**(ユーザー指示: 商品本体に診断機構を入れず別アプリで同時起動): `npm run debug:companion`が仮想マイク送出信号+実マイクの「発話中の穴」を自動検出し原因ホップ(マイク入力/受信ジッタ/再生経路)を自動診断、userData/debug/へログ保存。実マイク名は本体/stateから自動取得。`npm run dev:debug`で同時起動。本体側はJIDO_DEBUG=1の読み取り専用/stateのみ(既定OFF)。当初本体内蔵で実装→商用方針の指摘を受け随伴アプリへ移設 | S14-4 S9-6 | ✅ 実装済み(実地の再現待ち) |

| T43 | **マイク経路のソフト是正**: ①多重getUserMedia廃止=STTとミックスで単一ストリーム共有(S7-10) ③生声ミックスにboost×3+コンプレッサで正規化(S8-7v4)。②live中VPIO無効の実験は**AGC喪失で書き起こし全滅の退行**を起こし撤回(v2で常時有効へ復帰)。再発防止: S7-11マイク無音警告を製品機能として追加+「レンダラー実マイク経路はE2E対象外」という検証ギャップを次サイクル課題に明記 | S7-10v2 S8-7v4 S7-11 | ✅ 実装済み(実地確認待ち) |

| T44 | **実マイク経路のクローズドループE2E(V9)+過去録音ソーク(V10)**(ユーザー指示: 検証ギャップを次サイクルに残さない): audio-playヘルパーで既知WAVを仮想マイク出力へ再生→ループバック入力をrendererのgetUserMedia(JIDO_E2E_MIC上書き)で実取込→whisper書き起こしの文言一致を自動判定(`test:e2e:mic`)。過去の実会議録音を素材にした反復ソーク(`test:e2e:soak`)。低gainでBTマイク相当レベルを模擬しVPIO/AGC退行を検知。whisper-server多重spawnリーク(15本)も是正(S1-5改) | V9 V10 S1-5 | ✅ 実装済み |
| T45 | **同時通訳ため時間の増量**(ユーザー指示: 0.4秒は短い、1〜2秒ためる): 初回プリロール700→1500ms、フレーズ間400→1200ms(S8-14) | S8-14 | ✅ 実装済み |
| T46 | **パッケージ版マイク全滅の根本修正**(実地: /Applications版でマイク入力が届かず同時通訳も無音): 原因=AudioWorkletの絶対パス`/worklets/…`がfile://読み込みのパッケージ版でFSルート404→addModule例外→catch握りつぶしでキャプチャ/再生が無言で不起動(devのviteサーバでは検出不能)。ページ相対URLへ修正+catchのログ可視化(S7-13)。併せてマイク権限の確認/要求を起動時・Listen/live開始時に実装(S7-12。TCCは今回granted=無関係と実証済み)。V9をパッケージ版バイナリに対して実行可能化し、mic 373f→gate 176→RT 364KB→worklet 19chunk(underrun 0)の全ホップ導通をパッケージ版で実証 | S7-12 S7-13 V9 | ✅ 実装済み |

| T47 | **逐次通訳の無音を根本修正(ユーザー最優先指示)+V3自動検証の新設**: V3(逐次E2E: tap→注入→確定→**仮想マイク実信号RMS**→idle復帰、ja→en/en→ja/zh→ja)を初実装しパッケージ版で再現→原因連鎖を特定: ①instructions付きsession.updateがunknown_parameterで**全体拒否**(言語設定も無効化) ②エラー後の再送更新がin-flight応答を汚し**サーバが合成無音(ゼロPCM)を返す**。S8-6v2: translationsへのinstructions送信を全廃(文脈注入はテキストレーンのみ)。あわせてS7-15(状態push+初期pull)・S7-16(デバイス解決の全再試行: 列挙/キャプチャ/仮想マイクシンク)で「起動→即開始」の無音固着も解消。パッケージ版受け入れ: V3三言語+V9全緑 | S8-6v2 S7-15 S7-16 V3 | ✅ 実装済み |

### 当時の記録: v7: Audio Engine v4

設計の経緯は[archive/DESIGN-AUDIO-ENGINE-V4.md](archive/DESIGN-AUDIO-ENGINE-V4.md)(役割終了)。現行の正は[SPECS.md](SPECS.md)。指示書は`docs/archive/briefs/`。

W1(Listenロスレス化, R21/V11)→ W2(Speak基盤)→ W3(SimulEngine)→ W4(統合)の順。
PM(Claude)が指示書と受け入れテストを発行し、Codexが実装、PMがE2E受け入れ。

| # | タスク | 対象仕様 | 状態 |
|---|---|---|---|
| T48 | **whisper-server ch別プール+推論スケジューラ**: StreamingWhisperSessionへ全面書き換え。final時バッファスワップ(連結バグ根治)+partial末尾10s窓 | S1-9 S1-10 | ✅ 実装済み(streamingSession.test.ts+test:listen) |
| T49 | **適応VAD+プリロール+相手ch無音検知**: ノイズフロアEMA+ヒステリシス(absMax=旧閾値500で退行なし保証)、400msプリロール遡り、相手ch無音15s警告 | S1-11 S7-17 | ✅ 実装済み(vad.test.ts。V9は本番アプリの仮想マイク占有解消後に実施) |
| T50 | **AudioJournal+ChannelIngest+AsyncRecorder+復帰追い付き**: 120sロスレスリング、セッション死亡中の音声を復帰後に追い付き投入、復帰リトライ無期限化、録音の非同期キュー化 | S1-12 S6-10改 S7-8v2 | ✅ 実装済み(audioJournal/listenGate/recorder tests) |
| T51 | **remoteIngestPaused撤廃+TTSエコーガード+per-chマージ分離**: speaking中の相手ch破棄(最長35s)を全廃、意味層の類似ガードへ置換 | S4-2v3 R21 | ✅ 実装済み(echoGuard.test.ts+V11 speaking中✅) |
| T52 | **E2E V11+ch別流量カウンタ**: 同時注入で相手final 4.5s(≤5s)・speaking中の相手ch継続・journalDropped=0・zh組合せ(R23)を機械判定 | V11 S14-5 | ✅ 実装済み(V1/V2/V5/V8/V11全緑 2026-08-07) |
| T53 | **W2: Speak基盤**: AudioRouteManager(レース根治+クラッシュ復帰)/worklet再生位置・アクティビティ/文ハイライト(R22-3)/動的ダッキング(R22-2)/speak.ts 3分割(coordinator 585行+consecutive+live、既存テスト無改修緑)/原声ミックスdesired-state化(S8-7v5) | S6-8v4 S6-11 S15-1/2/3 S8-7v5 | ✅ 実装済み |
| T54 | **W3: SimulEngine+エンジン境界**: LiveInterpreterSession interface、commitPolicy/guardAppend(INV-1/2プロパティテスト100ケース)、IncrementalTranslator(INV-3)、StreamingTtsProvider(openai/cartesia)、fatal片道縮退、エンジン別デバッグAPI。**ベンチ実測(simul-bench.ts): simul≈4.2s vs realtime≈2-4s → 既定auto=キーありrealtime/なしsimul**(従来キー無しではlive不可→ローカルLLMで可能に)。Cartesiaキー投入でsimul≈2.5s見込み | S16-1〜6 | ✅ 実装済み(352テスト。Cartesiaは実キーのスモーク待ち) |
| T55 | **W4: 統合・ドキュメント同期・E2E**: エンジン配線・SPECS S15/S16章・ARCHITECTURE §12b・ベンチ | — | ✅(E2EはV9/V10のみ本番アプリの仮想マイク占有解消待ち) |

| T56 | **BT(HFP)マイク占有時のme全滅を自動フェイルオーバーで根治**(実地 2026-08-07: Shokz通話中に「マイクから音声が届いていません」+me書き起こし0件。ユーザー指摘「自動設定なのにおかしい」): デジタル無音(RMS<5)10秒でデバイス死判定→内蔵マイク等へ自動切替(S7-18)。副産物: 'default'疑似ID除外の日本語ラベルすり抜けバグ(S7-7の穴)をdeviceId判定へ修正。実通話でme final 0→36件の復活を確認 | S7-18 S4-3改 | ✅ 実装済み(ライブ検証済み) |

| T57 | **実地Discordテストのデバッグ環境と系統対処**(ユーザー指示: 全信号収集→私が解析): 4系統記録(マイクWAV/仮想マイク送出WAV/内部状態JSONL/既定入力監視)を構築し3ラウンドの実地テストを解析。確定・修正: ①S6-8v5 既定入力の奪い返し(訳が全く聞こえない根本原因) ②S8-11v3 ゲートのピーク閾値堰き止め ③S7-10v3 VPIOダッキング ④S8-14v2 文間ギャップ増幅 ⑤S8-5v3 長訳の30s切断。評価環境の知見: **Discordマイクテスト+BT(HFP)ループバックは狭帯域で音質崩壊するため音質評価に不適**(実会議の相手はこの経路を通らない)。音質評価はdbg-speak-out WAVの書き起こし or 実会議で行う | S6-8v5 S8-11v3 S7-10v3 S8-14v2 S8-5v3 | 🔶 修正済み・次回実地で①-④の複合検証待ち |
| T58 | FlowMonitor playback-stalled の誤発火調整(live中のabort→リング破棄が途切れを増幅する疑い。P1-P4修正後の実測で発火条件を再評価) | S14-2 | ⬜ 次回実地データで判断 |

| T59 | **v8: 送信側のEpiAgent完全準拠+原声ミックス全廃**(ユーザー指示: 完全に真似る・遺産をラディカルに消去・UI含め整合。branch v8-epiagent-sendside): ①48k取込→整数比変換(24k realtime直送/16k STT)で16k→24kアップサンプル品質劣化を根絶(S7-19) ②SilenceGate全廃→InputGate(ゼロ送出=時間軸維持、既定無効)(S8-16) ③原声ミックス・ブースト・コンプレッサ・ダッキング・ミックス/区切りスライダーを全廃(R19v4/S8-7撤廃) | S7-19 S8-16 R19v4 | 🔶 実装済み(E2E受け入れ中) |

| T60 | **商用コクピットUI v2(P1)**: 3カラム骨格(上下貫通履歴サイドバー/発言ログ+発話ドック/リアルタイム議事録)+リサイズスプリッタ(S26-5)+履歴のアプリ内閲覧(S26-1〜4、md逆パース)+共有セーフモード🛡/⌘⇧H+contentProtection(S22)+設定再構成・デバイス状態表示(S25)+Inkdown連携廃止(S5-1v2)+R19v4文言修正。設計: docs/DESIGN-UI-COCKPIT-V2.md。**P1残**: オフラインバッジ/グレーアウト表示(§8)、スレッド初期化の保存化(Q6要判断)、Listen開始時サイドバー自動折りたたみ(Q7要判断) | S21〜S26 | 🔶 実装済み(415テスト+typecheck+build+起動スモーク緑。実機UI確認待ち) |

| T102 | **会議中チャージによるクラウド復帰**(ユーザー決定 2026-08-20): `quota_exhausted`縮退後もlogical session再作成を遅いバックオフ(30s→120s上限・無期限)で試行し続け、pack購入で残高が復活したら既存のready→復帰経路(S39-4)で**同じ会議内で**クラウドへ戻す。同時通訳は自動再開しない(idle維持)。engine機構は実装済み。契約監査で未購入/全lot失効がserver v0.2では403 terminalになる齟齬を確認したため、root OpenAPI v0.3/server T-68の402統一とT103のready barrierを製品受入gateとする。指示書=[briefs/T102-mid-meeting-topup-recovery.md](briefs/T102-mid-meeting-topup-recovery.md) | S39-6 S39-7 | ⚠️ engine実装済み / 製品受入blocked(T-68 consumer contract + T103 + WS断/402注入E2E + staging実測) |
| T103 | **Personal/Commercial共通の会議中チャージUIと購入attempt回収**: 会議を置換しない右sheet、3導線、共通presentation/純粋reducer、Personalの説明付きunsupported結果、CommercialのETag/If-Match・owned purchase status・再起動回収・credited→single-flight wake・WS ready barrierを実装する。実装指示書=[briefs/T103-shared-account-billing-surface.md](briefs/T103-shared-account-billing-surface.md) | S37-3 S38-3 S38-4 S39-7 | ✅ 実装済み(PM受入待ち: Stripe sandbox cancel/遅延webhook/402注入→WS ready E2E + staging実測 + macOS VoiceOver実機) |
| T104（撤回済み） | **初回起動の言語profile・使用言語候補・安全な会議中切替**: 3 step wizard、自分の基本言語/57言語検索・地域filter/具体的な相手言語、pair graphによるHeader候補、mode/path/status、設定の言語節、migration、hydrate gate、snapshotRevision/activeEpochをPersonal/Commercial共通で実装する。実装指示書=[briefs/T104-first-launch-language-profile.md](briefs/T104-first-launch-language-profile.md) | R26 V13 S1-1 S2-1 S11-4〜S11-9 | ✅ specified・独立仕様監査3/3 GO・実装未着手 |
| T105（撤回済み） | **57言語catalog基盤・品質harness・韓国語追加**: 57 target metadata、BCP 47 catalog、pair/mode/path証跡、`release_available/business_verified`二段階を機械化する。現行ja/en/zh-Hansを再評価し、contract-firstでkoを全laneへ追加する。root指示書=[T105](../../docs/briefs/T105-verified-multilingual-catalog-and-korean.md) | R23(v4) R26-9(v4) V13(v5) S11-9(v4) | ✅ specified・独立仕様監査3/3 GO・実装未着手 |
| T106（撤回済み） | **57言語rollout・重点市場品質評価・品質badge**: 全57をSettings検索へ載せ、hubとの基本提供gate合格pairだけcheck可能にする。Wave 0=日英中韓、Wave 1=西仏越尼印、Wave 2=泰馬比葡伯・アラビア・スワヒリ・独を厳格評価し、pair/mode/path単位の`✓ ビジネス品質確認済み`を表示する。Nigeriaはen-NG accent評価、ha/yo/ig/pcmは57外research。root指示書=[T106](../../docs/briefs/T106-57-language-rollout-and-quality-badges.md) | R23(v4) R26-9(v4) V13(v5) S11-9(v4) | ✅ specified・独立仕様監査3/3 GO・実装/実音声評価未着手 |
| T113 | **SSoT監査wave(2026-08-26全コード監査の高14件+relay境界防御)**: 相互独立な15タスク(T114〜T128)へ分解しCodex CLI並列実装。計画・並列性・受け入れ試験行列・界面原則(決済=kakigori中立語彙/wire→製品変換は単一adapter)=[briefs/T113-ssot-refactor-wave.md](briefs/T113-ssot-refactor-wave.md)。個別指示書はwave文書の表からリンク。**受け入れ実績(2026-08-26)**: 15/15実装(Codex gpt-5.6-sol並列・worktree)→PM統合(競合1件=settings.ts解決)→typecheck緑+vitest新規fail 0+E2E V1/V2/V5/V8/V11(zh含む)全緑+`test:listen`/`test:tap`実機緑。SPECS 12行改訂+S11-14/S39-8/S39-9/S48-1追加、AP-36〜38追加。**PM残作業**: relay/billingのstaging実測、⌘R実UI確認、Phase 2 backlog(wave文書§5) | CORE-0 CORE-3 CORE-5 S6-8(v6) S7-8(v4) S38-4(v2) S39-8 S48-1 ほか | ✅ 統合済み(staging実測とPhase 2は別途) |

### 当時の記録: オープン(ドキュメント再設計 2026-08-11 の残件)

| # | タスク | 対象 | 状態 |
|---|---|---|---|
| T78 | **T76監査(39件)のトリアージ**: 結果は [runlogs/T76-audit-result.md](runlogs/T76-audit-result.md)。**⚠️ A分類の盲点(2026-08-12に露呈)**: 「A=実装が正」は**実装が正しいという仮定**に立っている。S6-1のBlackHole記述をAとして文書側へ寄せたが、**古かったのは実装のほう**だった(ユーザー指示『環境から削除』は開発機の話で、候補リストから消せという意味ではなかった)。**Aへ分類する前に「実装がユーザーの意図と合っているか」を1度疑うこと。** 分担=**A実装が正・文書が古い→PMが文書修正 / B文書が正・実装が違う→Mainが実装 / C要判断→ユーザーへ / D機構の欠落→Mainがテスト**(Mainスレッド提案・合意)。**実施済み**: A=原声ミックス系3行(S8-7(v5)/S8-8/S15-3。実装に`attachMicMix`/`duckGain`の参照ゼロを実測)を[archive/SPECS-retired.md](archive/SPECS-retired.md)へ移設、S30章前文の「追加ダウンロードゼロ」を訂正。B=CORE-5違反(stylePairs)修正済み、D=S30-13/S27-5のテスト追加済み。**T107反映**: A残のうち監査事実と一致した文書・参照は同期済み。**未解決**: ARCHITECTUREの設定構成、READMEのWhisperモデル同梱前提、`test-translate-local.ts`削除は指示書と実態が異なるためPM再裁定待ち。**C代表5件は下記T80** | [CORE-0b](PRINCIPLES.md#core-0b) | 🔶 進行中 |
| T80 | **T76監査のC分類 — ユーザー判断の結果(2026-08-11)**: ①**EC実測=実施する**。手順`scripts/experiments/ec-ab-measure.md`。**スピーカー再生下**で `JIDO_CAPTURE_EC=0` と `=1` の2回、同じ台詞。一次データ(全OFFで最大RMS 6515=フルスケール比19.9%、T43の退行再発の証拠なし)は取得済みだがBT骨伝導1台・1話者の1サンプル限定 ②**R12=ローリング要約を実装する**(決定)。ただし要約レーンが1つ増えるため**着手はT71のレーン設計確定後**。S8-6(v2)の同一ID正反対もこの決定に従って分離する ③**R11=要求の前提が誤りだったため書き換え済み**。「アプリに揃えるのではなくmacOSの既定入出力に揃える」(ユーザー訂正)。旧R11-1/R11-3(アプリ検知・アプリ設定の自動切替)を撤回し、実装調査でも該当コードは存在しなかった=**実装が正・要求文書だけが方針と食い違っていた** ④**R24=②とセット**。②の蒸留枠が入ってから ⑤**Cartesia=音質比較の実測待ち**(Main実測可) | R11 R12 R24 S7-6 S16-6 | 🔶 ②③決定済み・①⑤実測待ち | **2026-09-05注記**: ①EC実測A/BはS64(WebRTC AEC3、`audio/acousticEcho.ts`)で構造的に解消し、待ち状態を閉じた。⑤Cartesiaは`CARTESIA_API_KEY`設定時だけのsimul任意経路で、既定経路ではないため実キースモークをgateにしない。
| T81 | **R11-2の実装を新文言へ合わせる**(T80③の派生): 現行 `armVirtualMicHealthCheck()` は**通訳区間の開始1.5秒後に1回だけ**(`speak.ts:696`。逐次=`consecutive.ts:109,151` / 同時=`speak.ts:416`)。①**同時通訳(live)は区間が長いので区間中も継続検証**する(逐次は開始時の1回で足りる) ②通知は**状態が変わったときだけ**出す(重複抑制)。**現状は通訳開始のたびに評価するため、設定が直っていなければ毎回鳴る**=麻痺の原因になりうる。①だけ入れて②を入れないと悪化する ③実デバイス開閉のE2E(V6)はT71後 —— 仮想マイクの開閉主体がrenderer/mainのどちらになるかで試験の書き方が変わるため | R11-2 V6 | ✅ ①②完了(S6-14。③実デバイスE2EはT71後) |
| T79 | **テスト列の意味を機械で守る**: T112で現行`SPECS.md`を再分類(244行=具体テスト201/E2E 16/弱い27)。`specsTestColumn.test.ts`が①弱い行と理由付き許可リストの完全一致(余剰もfail) ②describeの仕様基底ID実在 ③テスト列の参照ファイル実在をCIで強制する。T79当時の37行は鵜呑みにせず、退役済みS8-7、解消済みS2-2/S11-1/S30-11、既存テストの明示等を現況化した。弱い27行はすべて依存先と単体化しない理由を`tests/fixtures/specsWeakTestColumn.json`へ記録し、未処遇0を機械保証する。**検査②③では『ファイルはあるが対象仕様を検証していない』型は捕まらない**ため、AP-05の変異確認と人のレビュー観点は残す | [CORE-0b](PRINCIPLES.md#core-0b) [AP-05](ANTIPATTERNS.md#ap-05) | ✅ 完了(T112) |
| T71 | **ヘルパープロセス生成を lane 必須の単一マネージャへ集約**: `spawn()` が8ファイルに散在(`appleFm`/`appleMt`/`appleTts`/`appleSpeech`/`serverPool`/`systemTap`/`embedClient`/`voiceAgent`)。S30-15 で FM だけに入れた「lane必須+登録簿+アイドル停止」を全ヘルパーの既定の作法にする。[AP-16](ANTIPATTERNS.md#ap-16) の(1)相乗り と (2)常駐の増殖 を同時に構造化できる | [CORE-1](PRINCIPLES.md#core-1) [AP-16](ANTIPATTERNS.md#ap-16) | ⬜ 未着手 |
| T72 | **`AppleTranslator` / `AppleTts` にアイドル停止を追加**: FM(S30-15)は90秒で畳むが、この2つは `dispose()` のみでアイドル停止が無く常駐し続ける。S30-15 の作法をクラス全体へ広げる([CORE-0](PRINCIPLES.md#core-0)の適用) | [CORE-0](PRINCIPLES.md#core-0) [AP-16](ANTIPATTERNS.md#ap-16) | ✅ S30-17で完了(アイドル停止をAppleTranslator/AppleTtsへ適用) |
| T73 | **`AppleTranslator` の lane をテストで固定**: `tests/appleMt.test.ts` に lane の検証が無い。`appleFm.test.ts` の「S30-15 レーン別クライアント」と同型のテストを追加し、CORE-1 の機構的裏づけを translate 側にも持たせる | [CORE-1](PRINCIPLES.md#core-1) | ✅ S30-17で完了(appleMt.test.tsにlane検証を追加) |
| T74 | **whisperモデル同梱の旧決定(2026-08-11)**: 後発のowner裁定[OD-4](../../docs/product/LANGUAGE-SETTINGS-V2.md)で上書き済み。現行の正はowner文書を参照し、本行を実装根拠にしない | [AP-06](ANTIPATTERNS.md#ap-06) | ↩️ OD-4で上書き |
| T75 | **配布物の棚卸し(S30撤廃の適用漏れ)**: [AP-17](ANTIPATTERNS.md#ap-17) で検出した3件。①`extraResources`の`vendor/llama.cpp/build/bin`は**実体が無く**ビルドを壊しうる→削除 ②`scripts/download-models.sh`のKokoro取得5行と、存在しない`config.localAssets`を参照する冒頭コメント→削除 ③`extraResources`が`scripts`を丸ごと同梱しており`scripts/e2e`の**343MB**が配布物に入る→実行時に要るのは`scripts/*.swift`だけなので絞る。**T74の同梱作業より先に実施する** | [CORE-0](PRINCIPLES.md#core-0) [AP-17](ANTIPATTERNS.md#ap-17) | ✅ S30-16で完了+S30-16改でAP-18を修正 |

### 当時の記録: 次サイクル候補

- me書き起こしの確定レイテンシ改善(whisper縮退時に限る。Apple経路はfinal lag中央値203ms=S62): 単発注入でfinalまで約15秒(コールドmy-ch whisperの初回推論+ウォームアップ)。listen開始時のダミー推論ウォームアップ等を検討

- 話者分離: 実2話者会議の録音でS1/S2分離とS?率を再検証(T21続き。閾値0.55の実地妥当性)
- 同時通訳ベンチの再計測: 実会議素材が溜まったら区切り待ち既定値(2.0s)を見直し(T35続き)
- 用語集の効果検証: ブリーフ用語集がRealtime文脈で固有名詞誤訳(中国市場→15市場)を直すか実測

### 当時の記録: 実地検証待ち

- 2026-08-07時点の項目(ダッキング等)は撤廃・解消済みのため削除した。現役の実機gateは[HANDOVER §1](HANDOVER.md)が正(S64同時発話、S62実会議corpus/60分soak、Track Aの会議アプリ2種)。