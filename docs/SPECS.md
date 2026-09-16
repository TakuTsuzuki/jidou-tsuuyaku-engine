# SPECS — 現行仕様とテスト対応表

> **役割**: いま実装されている振る舞いの唯一のオーナー。仕様IDはテスト(`tests/*.test.ts`)と
> コードから参照される。
> **更新条件**: 挙動を変えるとき(**実装より先に**更新する)。原則に触れるなら
> [PRINCIPLES.md](PRINCIPLES.md) も。事故を直したなら [ANTIPATTERNS.md](ANTIPATTERNS.md) に1件足す。
> **読み方**: 章はレーン別。**該当する章だけ読む**。全部読む必要はない。

## 規約

- **仕様IDは永久に変えない。** コード・テストの多数のファイルから参照される(機械照合=`specsTestColumn.test.ts`)
- 章の並びはレーン別。**IDの番号順とは一致しない**(IDは歴史的な採番)
- 廃止した仕様は本書から削除し、[archive/SPECS-retired.md](archive/SPECS-retired.md) へ
  IDと理由だけ残す。全文は git 履歴にある
- 番号の再利用は禁止(過去にID衝突による改番が2回発生している)
- **「改」と retired の使い分け**(2026-08-12 に S30-14 で判断が必要になったので明文化):
  - **主題が生きていて答えだけ変わった → 同じIDで「改」**。旧版が**撤回された決定**なら、
    そう読めるように1行残す(単なる改良と誤読されると、撤回の理由ごと失われる)
  - **主題そのものが無くなった → [archive/SPECS-retired.md](archive/SPECS-retired.md) へ移す**
  - 判定: *その仕様IDが答えている問いは、まだ問いとして生きているか。*
    例) S30-14 の問い「仮想マイク候補をどう解決するか」は生きている(答えが
    「1つに絞る」→「順序を固定する」へ変わった)ので **S30-14改**。retired ではない
- **既知のID衝突**(同一IDが別の仕様に使われている。参照箇所が多く改番できないため併存):
  `S8-6(v2)`(instructions禁止 / 圧縮文脈の再生成)、`S9-6`(読み取り専用デバッグ / 6点観測)

## 章の索引

- **A. 聞く(STT・話者分離・言語)** — S1 / S34 / S27 / S10 / S11
- **B. 翻訳・字幕** — S2 / S3 / S36
- **C. 通訳(逐次・同時)** — S4 / S7 / S8 / S15 / S16 / S17
- **D. 議事録・スレッド** — S5 / S35 / S12 / S13 / S31-4
- **E. 音声経路・デバイス** — S6 / S14 / S33
- **F. UI** — S18 / S19 / S21〜S26 / S31
- **G. 処理モード・エンジン選択** — S20 / S28 / S30 / S32 / S61 / S66
- **H. 検証・E2E** — S9

---

## A. 聞く(STT・話者分離・言語)

### S1. 認識(STT)
| ID | 仕様 | 検証 |
|---|---|---|
| S1-1(v4) | 相手STTはV2の具体的`otherLanguage`がある場合だけその値へ固定し、`null`なら相手chは`auto` hintで文字起こしだけ継続する。初回の`selfLanguage`はmacOS優先言語列から1回だけ決め、`otherLanguage`は最初の異なる選択可能言語または`null`とする。旧`meetingLang=auto`はV2 migrationで`otherLanguage=null`へ写し、wizardや英語fallbackを挟まない。汎用Listenのme STTは保存済み`selfLanguage`をexact hintとし、初回・ライブ切替・provider切替・障害復帰の全経路を同じ`ListenOptions.myLang`から生成する | `languagePreferencesV2.test.ts`+`startWithoutTranslation.test.ts`+`listenThread.test.ts`+S1-4 |
| S1-2 | 無音・Whisper定型ノイズ("[BLANK_AUDIO]"等)はセグメントとして出力しない | `noise.test.ts` |
| S1-3 | Whisper縮退のpartialは音声フレーム到着で判定し、初回は最小有声長(既定400ms)到達時に即投入、同発話の後続は受信音声時計で既定800ms間隔を空ける。結果は推論完了ごとに表示する。無音700msまたはflushでfinal確定し、全発話音声を保留partialより優先して処理する。S1-6/S1-7の明示的な言語・ノイズゲート以外ではfinalを落とさない。Appleの速報/確定はS62 | `streamingSession.test.ts`(音声時計・初回速報・final優先)+`npm run test:listen`(結合) |
| S1-4(v2) | whisper-serverのlanguage応答(コード/英語名)を言語コードへ正規化する。未知言語はundefined。**v2(T119)**: 受け入れ言語集合は生成カタログのwire集合(`PRODUCT_TO_WIRE_V1`)から導出し、手書き列挙を持たない。正規化はprovider境界(whisper/OpenAIのevent mapper)で1回だけ適用し、`SttEvent.lang`は「正規化済みまたはundefined」を契約とする。逐次通訳ゲート(`acceptInterpreterUtterance`)も正規化済み比較 | `langs.test.ts`+`sttLanguageNormalization.test.ts` |
| S1-5 | whisper-serverの死活を監視し、落ちていたら自動再起動する。推論のfetch失敗は再起動後に1回リトライし、セッションを止めない。各推論の初回/再試行HTTP multipartへ`temperature=0`と`temperature_inc=0.2`を明示し、失敗・低信頼時にdecoderが別候補を探索する標準の再認識を保持する。一律無効化は実録音で数字の大量反復を生じたため撤回した。同梱serverが実行設定へ反映しない`--no-fallback`起動flagへ依存しない。`verbose_json`は認識結果の`language`を受け取るために維持し、未使用の応答用言語確率を再encodeで計算しないよう`no_language_probabilities=true`を初回/retryとも明示する。**spawn前にポート死活を確認し、非所有サーバが応答するなら再利用せず乗っ取る(SIGTERM→SIGKILLでkillし自前spawn。改2)**。旧「応答すれば再利用」は異常終了で孤児化した過去起動サーバ(古いビルド・モデル設定の可能性)への黙った相乗りを起こした(実地2026-08-10: 3日前の旧パス起動サーバがポート占拠)。乗っ取り方式は孤児を次回起動時に自己修復し、盲目spawnのbind不能リーク(実地15本)も防ぐ。自プロセス所有サーバは従来どおり再利用。同一ポートの準備予約と子processを同じownerが保持し、並行probeは1起動へ合流する。全停止は子終了より先に予約を失効し、遅着probe・port takeoverから再起動しない | `whisperClient.test.ts`(実送信multipart)+`serverPool.test.ts`+`providerLifetimeAudit.test.ts`(乗っ取り・所有再利用・並行起動・停止中probe)+結合(`test:listen`)+実機 |
| S1-6(v3) | **旧profile/内部互換の相手`auto`に限り**、STTが判定した言語がrelease manifestの現meeting有効集合外なら、そのfinalをUI・翻訳・議事録へ出さず破棄する。Language Settings V2の新規会議は具体的相手言語または`other=null`で、この分岐を通らない。言語判定値自体がないfinalは保持する | `langs.test.ts`+`languageProfile.test.ts`(V2 auto不可/candidate拒否)+結合 |
| S1-7 | remote/meを問わず、final全体が`*...*`/`[...]`/`(...)`/`【...】`の効果音表記またはWhisper定型ノイズなら破棄する。LocalWhisperは有声区間が`minUtteranceSec`(既定0.4秒)未満ならfinal推論前に破棄する | `noise.test.ts`+結合 |
| S1-8(v3) | **STTイベントのゲートは単一の純関数に集約し、partial・finalの両方に適用する**(v1はfinal限定でpartialが素通り→破棄されたfinalに置き換えられない孤児行が画面に残る再発バグ)。判定: (a)finalのノイズテキスト破棄(S1-7) (b)旧profile/内部互換のremote×auto時だけサポート外言語破棄(S1-6) (c)me: 検出言語がサポート外は破棄、新profileでは{自分,具体的相手}以外も破棄。言語判定値なしは保持。**finalを破棄したとき、同一発話のpartialを表示済みならrendererへ削除通知(`TRANSCRIPT_REMOVE`)を送り孤児行を残さない** | `langs.test.ts`(ゲート純関数)+`languageProfile.test.ts`+結合 |
| S1-9 | (R21/D1)**whisper-serverはチャンネル別プロセスプール**: 相手ch専用(`ports.remote`=8178)と自分ch/Speak共用(`ports.my`=8179)を分離し、相手chの推論が他レーンの`/inference`mutexにブロックされない。セッションは`SttSessionOptions.channel`でプロセスを選択(省略時remote)。S1-5の死活監視・ポート再利用は各プロセスに適用 | `serverPool`実機(`test:listen`)+V11 |
| S1-10 | (R21/D4)**セッション内推論はInferenceSchedulerで直列化**: finalはFIFOで絶対に破棄せず、各ジョブが自分のPCMスナップショット・startMs/endMs・utteranceIdを保持する(推論ビジー中の発話連結・startMs上書き破壊の根治)。入力受付中は各frameの所有と参照snapshotだけを保持してschedulerへ投入し、大PCMの連結やWAV/リクエスト準備を同期実行しない。finalは所有済みframe列を移譲し、partialは参照列だけを複製して後続入力から隔離する。連結は実行されるjobの初回PCM読取時だけ行い、置換・取消された未実行partialは連結しない。未実行のdispatchは1件だけ予約してイベントループへ譲り、同じ入力batch内で到着したfinalもpartialより優先する。partialの保留は最新1件へ畳み込み(過負荷時は自然間引き)。drainはdispatch前の受理済みジョブも待ち、closeは未開始dispatchを取り消す。final推論失敗はonErrorへ通知し後続ジョブを止めない | `inferenceScheduler.test.ts`+`streamingSession.test.ts`(入力受付・同batch final優先・PCM全量保持・drain/close) |
| S1-11 | (R21/D3)**VADは適応閾値+プリロール**: ノイズフロアEMA(非発話フレームのみ更新)×enter/exit比のヒステリシス(enter閾値は絶対下限/上限クランプ付き、exit閾値はフロア直結=S34-1)で、固定閾値500を廃止。発話開始時はプリロールリング(既定400ms)を遡って発話バッファへ含める(語頭欠け防止)。partial推論の入力は末尾窓(既定10s)に限定する。partial用の周期タイマーは置かず、新規音声到着時だけS1-3の音声時刻間隔を判定する。入力途絶中の推論は0で、VAD/強制/ソフト分割後の新発話は初回の待ち時間を引き継がない。finalは同フレームのpartialより先に判定し、末尾窓に切り詰めず発話全量を処理する。長発話は無音の谷でソフト分割finalとし、採択後は各原文IDを保持する。パラメータは`config.localWhisper`とその`vad` | `vad.test.ts`(純関数)+`streamingSession.test.ts`(音声時計・入力途絶・再開・窓上限・強制分割・final保持)+V9 |
| S1-12(v5) | (R21/D5)**キャプチャ〜STT間ロスレス**: タップ/マイクフレームはChannelIngest経由でAudioJournal(ch別リング、既定120s、seq採番)へ無条件記録。STTセッションはjournalのconsumerで、セッション死亡・再起動時は消費位置から追い付く。初回STT開始とモデルready/言語変更による再開始が重なる場合も、成功/失敗はその開始generationが現在の間だけ反映し、古い失敗でready・session参照・retry予約を変更しない。remote STTの自動復帰は1s/2s/4s/8s/16sの**連続5回**(セッション確立成功で連続失敗数を0へ戻す。v3の会議累計消費は長時間会議の断続障害6回で恒久停止する監査所見J-1)、5連続失敗後も60秒cadenceで無期限に自己回復を試み、停止区間をjournal metaにgap記録する。これはSTT失敗で録音Startを失敗させないための有界復帰であり、journal溢れは別途欠落秒数を明示通知する。この区間にフェーズ・状態を理由とした破棄コードを置かない。AudioJournal保存先の空き容量が500MiB未満なら警告表示するが、計測失敗・容量不足をStart gateにはしない | `audioJournal.test.ts`+`audioJournalDiskSpace.test.ts`+`startWithoutTranslation.test.ts`+V11 |
| S1-13 | **セッション一意IDと時系列照合**: rendererへ出すIDは`track + session generation + provider utterance id`の複合キーとし、providerが再接続後に`u0`等を再利用しても既存行を上書きしない。relayは機械契約の`session_generation`をSTT/translationの両DTOへ保持する。rendererはIPC到着順でappendせず`startMs`で安定整列し、同じ複合IDだけをupsertする。確定行へ遅延partialを適用しない。受理後に別IDのfinalを連結せず、同一ID訂正は旧訳を失効させて置換し、撤回は全投影から削除する。同一内容の再送はstateと描画を変更せず、時刻不変の更新で全履歴を再sortしない。速報の購読は字幕surfaceが所有し、確定済み行と議事録surfaceを速報ごとに再計算しない | `listenThread.test.ts`+`transcriptTimeline.test.ts`+`relay.test.ts` |
| S1-14 | **クラウド発話安定化**: OpenAI直結remote/meの`completed`は短い安定化窓(`quietMs=1.8s`, `maxWaitMs=4s`)へ保持する。窓内を`startMs`順へ戻し、同話者・同言語・2秒以内を1 draftへ再構成してから確定する。翻訳・ContextStore・議事録・永続化へ渡すのは確定後だけ。Commercial relayはserver側の正規化STT↔push翻訳ID対応を正としclientで再結合しない。local Whisperは既存VAD/soft split経路を維持する | `transcriptAssembler.test.ts`+`transcriptTimeline.test.ts` |

### S34. VAD inSpeechロック解消(AP-21 前提(a))

> 採番注: 実装時は S33-1 だったが、S33 は同日に T71境界宣言(E章)が先に採番していたため
> マージ時に S34 へ改番した(git履歴・ブランチのコミットメッセージは旧番のまま)。

| ID | 仕様 | テスト |
|---|---|---|
| S34-1 | **VADのフロア凍結を二段で解消**(AP-21: 起動直後の床ノイズでinSpeechに入るとフロアが二度と適応せず25s強制分割のみ→幻覚final+R17でmeセグメント無限成長)。①**exit閾値はフロア直結**: `clamp(noiseFloor×exitFloorRatio, enterTh×exit/enter比, enterTh)`。旧来の「enterTh×比」導出は`absMaxRms`クランプを継承しexit閾値が250で頭打ち=フロアが上がっても脱出不能だった。下限=従来値(フロアが低い間の挙動は不変)、上限=enterTh(ヒステリシスの向きを保ち、入れた発話を即座に無音扱いしない)。②**inSpeech滞留が`floorHoldMaxMs`(既定8s)を超えたら滞留中の最小有声RMSでフロア再推定**。最小値を使うのは、定常床ノイズ(min≒現RMS)だけがexit閾値の上抜けで切れ、実発話(RMSの谷でmin≪発話RMS)は切れないようにするため。「有声フレームでも遅いEMA」案は実発話でフロアが汚染されるため不採用。前提(CORE-0b): `floorHoldMaxMs` < `maxUtteranceSec`(強制分割前に効かせgap=0結合連鎖を作らせない)。両レーン(remote/me)共通の純関数`shared/vad.ts`での修正=クラス解消(CORE-0) | `vad.test.ts`(S34-1: ロック解消・実発話は切らない・exit上限・フロア直結)+E2E両プロファイル |

### S27. Apple純正ヘルパー(翻訳・TTS)+STT後段防御
競合Kanary.appのバンドル解析で判明したOS純正(オンデバイス・費用ゼロ)構成のうち、
**翻訳=Translation.framework / TTS=AVSpeech はローカルレーンの正として存続**する。
旧STT実装はS32-3で撤去したが、S62は偽無音注入を廃したmodern SpeechAnalyzer経路として
新たに実装した。旧S27-1〜S27-6の仕様は復活させず、
[archive/SPECS-retired.md](archive/SPECS-retired.md) を参照(エンジン選択とフェイルオープンの
問いは S32-1/S62 が引き継いだ)。

| ID | 仕様 | テスト |
|---|---|---|
| S27-12 | **同語反復の幻覚フィルタ(エンジン非依存の後段防御)**: 無音・低品質入力ではSTTエンジンを問わず同語反復の幻覚が出る(実測: 相手ch/Apple(撤去前) `I, I, I, I, I stand this schedule`、自分ch/whisper `Oh, oh, oh, oh, oh.`)。`isNoiseText`(@shared/segmentMerge)に`hasRunawayRepetition`を追加し、**短いトークン(4文字以下)が4回以上連続**したfinalを落とす。`gateSttEvent`(CORE-2の単一チョークポイント)が全finalを通るため追加の配線は不要——**S32-1のクラウドSTT finalも同じ関門を通る**(この行がエンジン非依存の防御として残る理由)。閾値は上限・下限とも**実ログの実物**で固定する(合成データで決めない=AP-15/AP-20)。正常な反復(「はいはい」「そうそう」/`Yes, yes, I agree`/`really really really really important`)は落とさない。**限界**: 反復を伴わない幻覚(`続き市議会の議事内容を…`)は捕まえられない | `segmentMerge.test.ts`(実ログ入力+下限+境界3/4連続) |
| S27-7 | **translate-appleヘルパー**(`scripts/translate-apple.swift`→`vendor/bin/translate-apple`): `probe <src:dst...>`=ペア状況(installed/supported/unsupported)。`serve`=NDJSON要求`{id,source,target,text[,candidates,languageContext]}`→成功`{id,text}`/失敗`{id,error:{code,phase,resolvedSource?,target?}}`の常駐プロセス。`source="auto"`はNLLanguageRecognizer(オンデバイス)でcandidates(サポート言語)制約の言語検出を行い、検出言語=targetなら原文をそのまま返す(S30-3)。セッションは(source,target)ごとにキャッシュし、既存資産だけを使う。Settingsの明示操作による`prepare <source> <target>`だけが、可視のSwiftUI `translationTask`から受け取ったsessionで`prepareTranslation`を呼びOSの許可・ダウンロード画面を表示する。閉じる・親終了・SIGTERMでsessionをcancelして終了する。`prepare-check`は同じUI sessionの能力照会だけを行い、翻訳・ダウンロードしない。9/11 OWNERの全体軽量化指示に基づき、macOS 26.4以上はprobe/準備UI/serveの全入口で`lowLatency`を明示し、26.0〜26.3は従来initializerを使う。準備用照会と実翻訳が同じ言語資産を使い、資産不足時に高負荷の方式へ独自fallbackしない。**serve/probeはmainキューを塞がずdispatchMain、準備UIはNSApplicationのイベントループで回す** | `appleMt.test.ts`(NDJSON/probe/timeout/エラー伝播、`JIDO_NATIVE_TRANSLATION_CHECK=1`で実SwiftUI能力・資産状態不変)+[実機準備検証](runlogs/RUNLOG-SETTINGS-LANGUAGE-TRANSCRIPT-INTEGRATION-2026-09-04.md#apple翻訳の言語データ準備経路2026-09-10) |
| S27-9 | **tts-appleヘルパー**(`scripts/tts-apple.swift`→`vendor/bin/tts-apple`): `probe <bcp47...>`=ロケール別の導入済み最高品質声(premium>enhanced>default)。`serve`=NDJSON要求`{id,voice,text[,rate]}`→応答`{id,path}`(24kHz PCM16 mono WAV一時ファイル。呼び出し側が読後削除)。`{id,cancel:true}`で`stopSpeaking`。mainキュー配送のためdispatchMain必須。stdin EOFは処理中ジョブをドレインしてから終了 | 実機スモーク+`tts-bench-apple.ts` |

### S10. 話者分離 V1(R16)
| ID | 仕様 | 検証 |
|---|---|---|
| S10-1 | 相手音声のfinalは、同一Listenセッション内で最大2個の匿名クラスタへオンライン分類し、確信できる場合は安定した`S1`/`S2`、低信頼時は内部値`S?`を付ける。利用者向けUI/コピーでは`S?`を「相手」、確定値を「相手 1」/「相手 2」と表示し、内部センチネルを漏らさない。`me`セッションは話者分離を通さない | `diarize.test.ts`(クラスタ純ロジック)+`speakerLabel.test.ts`+PM実機E2E(R16) |
| S10-2 | partialは話者埋め込みを待たず、未確定の`S?`(表示は「相手」)で即時通過させる。確定前に`S1`を仮装しない。finalは埋め込み処理時間によらず入力順を維持し、helperのtimeout/crash時も落とさず`S?`でSTT・翻訳を継続する。モデル不在・機能無効でwrapperを適用しない場合は既存`S1`互換とする | `diarizingStt.test.ts`+wrapper結合+PM実機E2E(R16) |
| S10-3 | 音声時刻は投入済みPCM16/16kHz monoのサンプル数で管理し、finalの時刻窓を固定長リングバッファから切り出す。短い・小音量・clipping過多の窓はcentroidを更新せず、クラスタ状態はListenのstart/stopごとに破棄する | `diarize.test.ts`(ring境界・EMA更新有無) |
| S10-4 | R17の確定後処理順は `確定前のprovider単位調整 → STT final → speaker確定 → 原文IDを保持して翻訳/ContextStore/議事録` とし、`S?`を既知話者へ推測結合しない | `segmentMerge.test.ts`+PM実機E2E(R16/R17) |

### S59. speaker embedding helperの親子lifecycle

| ID | 仕様 | 検証 |
|---|---|---|
| S59-1 | **sherpa speaker embeddingの同期native推論はhelperの親I/O threadで実行しない**。推論はworker threadへ隔離し、親helperはstdin EOF / SIGTERMを推論中でも受理して直ちに全processを終了する。Electron main側はrequest timeout・startup retry・Listen closeのどの停止でも対象childを追跡から外す前に強制終了し、旧childが生存中に次世代を起動しない。親main/test hostの終了後に`speaker-embed-helper`をPPID 1・CPU稼働で残さない。話者埋め込み失敗は従来どおり当該Listenを`S?`へ縮退し、STT/翻訳を止めない | `speakerEmbedLifecycle.test.ts`(推論worker busy中のstdin EOF、SIGTERM無視fixtureのtimeout/retry後child 0、restored正常応答) + `speakerEmbedResolution.test.ts` |

### S60. session非依存surfaceと字幕レール(2026-09-03、ユーザー決定)

前提(CORE-0b): 会議中の主価値は相手の直近発話を理解・保持することであり、履歴・議事録・設定を
常時前面に置くことではない。一方、音声sessionはwindowより長命で、rendererの有無に依存させない。

| ID | 仕様 | 検証 |
|---|---|---|
| S60-1 | **session状態とsurface状態を直交させる**。明示起動/Dock activationはmainを表示する。macOSで最後のwindowを閉じてもappとactive Listenは終了せず、`Command+Q`だけが既存cleanupを通す。main/captionの生成・close・renderer crashはcapture/STT/meeting/billing sessionを開始・複製・停止しない。main不在でもmain processはstatus/transcriptを所有する | `windowSurfaceState.test.ts` + Electron surface E2E |
| S60-2 | **字幕レールは相手発話に集中した単一の補助window**。420×520既定、320×180最小、resizable、floating always-on-top、all Spaces/fullscreen visible、`showInactive`で会議appのfocusを奪わない。保存boundsはworkAreaへclampし、content protectionはmainと同じ設定に従う。caption closeはsessionを止めず、本体を開く操作は既存mainを復元する | `windowSurfaceState.test.ts` + Electron surface E2E |
| S60-3 | **字幕表示は訳を主、原文を従とし、相手レーンだけを最大100件保持する**。既定高さでは直近約3件、resizeで過去を増やす。manual scroll中は位置を維持して新着件数を表示し、`最新へ`でのみfollowを再開する。partialは原文を主位置に一時表示し、訳到着で同じcardを更新する。same-language/zh等の非既定pairも同じ純関数を通す | `captionProjection.test.ts` + `captionRail.test.tsx` + screenshot E2E |
| S60-4 | **字幕ショートカットは表示だけを切り替える**。S60-8の共通設定から割り当てる。未開始でも字幕の表示はListenを開始せず、会議記録は独立した明示操作で開始する。旧クイック字幕の暗黙開始は2026-09-10 OWNER承認で撤去 | `shortcutController.test.ts` + Electron surface E2E |
| S60-6 | **会議中のインジケーター**。Listenの`listening`と永続設定`showMeetingIndicator`（既定ON）を正として、会議中だけ画面右下のworkArea内に36×36の回転リングを表示する。各端16pxを空け、負座標・Dock・小画面でもnative hit areaをworkArea内に収める。無音・音声保存OFF・main/caption非表示でも表示を継続し、会議停止または設定OFFで隠す。設定は一般ペインで切替・自動保存し、取得状態を変えない。表示でfocusを奪わず、全Spaces/fullscreen、本体と同じ共有保護を適用する。**全overlay(字幕・インジケーター・発話補助)の`setVisibleOnAllWorkspaces`は`skipTransformProcessType: true`で呼び、processをUIElement化しない**(会議開始でDock/Cmd+Tab/本体windowが消えた、AP-88)。クリック/keyboardで本体を復元し、停止は本体の既存操作を使う。常時文字は置かず、全Core 12のアクセシブル名とtooltipで状態と操作を示す。Reduce Motionではリングを静止する。折りたたみ状態・波形・表示専用音量meter・周期的なactivity IPCを撤去し、mainが既存Listen状態からnative windowの可視性だけを投影する。無音時の終了予告はS60-7に従い、表示設定OFFでも予告を表示する | `meetingActivity.test.ts` + `meetingActivityBar.test.tsx` + `settingsStore.test.ts` + `settingsMeetingIndicator.test.tsx` + `captionSurfaceIntegration.test.ts`(AP-88) + `meetingActivity.e2e.ts` |
| S60-7 | **無音による終了予告**。相手・自分・同時通訳の入力音声が既存無音閾値未満のまま5分続くと、右下に「今すぐ終了」「続ける」と残時間を表示する。デスクトップ上で単独表示されるため、予告/終了中/終了失敗のいずれも既存アプリアイコンと「自動通訳くん」を表示し、何の入力を停止するのかを識別できるようにする。mainが予告を発行してから3分の応答猶予を確保し、無応答なら既存の会議停止ownerを通して入力・通訳・クラウド処理を終了する。発話再開または「続ける」で予告を取り消し、5分を数え直す。逐次通訳の録音/翻訳/再生中は作業継続と扱うが、liveがONだけでは猶予を延ばさない。無音PCM・認識遅延・表示設定・main窓の開閉は期限を左右しない。監視と期限はmainの単調時計が所有し、古い警告への応答/停止結果は次の会議を変更できない。終了失敗は成功表示へ変換せず再試行を提供し、保存結果の未完了と入力停止を区別する。既存PCMを観測するだけで追加録音・外部送信を行わず、音楽等の継続音がある場合には自動終了しない。sleep復帰時は猶予をリセットする | `meetingIdle.test.ts` + `meetingIdleController.test.ts` + `voiceAgent.test.ts` + `meetingIdleWarning.test.tsx` + `meetingIdle.e2e.ts` |
| S60-8 | **カスタムショートカット**。設定の専用節で会議記録の開始/終了、発話アシスト、発話取消、字幕表示に1件ずつ任意の組み合わせキーまたはFn/右修飾キーを登録できる。キーは実入力で記録し、文字単独・既知予約キー・アプリ内重複を拒否する。F1〜F20単独は許可する。修飾単独は1回/2回/長押しを選択、長押しは発話のみ。同じ修飾キーの複数gesture割り当てを拒否する。通常comboはCarbonの押下/解放でrepeatを除去し、修飾単独は入力監視の実準備状態を使う。候補をOS登録→最新設定へ保存→旧登録解除の順に直列実行し、失敗時は旧キーと保存値を維持する。登録中は全ショートカットの実行を抑止し、キー解放とcapture token所有者を確認して通常操作へ戻す。旧イベント/旧capture終了/破棄済みrenderer/連打で新操作を誤発火させない。他アプリの設定を自動変更しない。OS登録成功を全アプリとの競合なしとは表示しない。旧pttKeyは移行し、明示解除を再起動で復活させない。任意のログイン時起動はバックグラウンド待機だけを行い、音声取得やクラウド利用を開始しない | `shortcuts.test.ts` + `shortcutController.test.ts` + `shortcutService.test.ts` + `nativeShortcutService.test.ts` + renderer/Electron境界検証 |
| S60-9 | **発話アシスト小窓**。独立した小窓を設定から開け、発話キーでも表示する。アプリ名/既存アイコン、自分と相手の言語、収録/翻訳/送話/失敗/取消を示す。main所有のSpeakを共有し、窓の追加・再読込・closeで二重収録や二重課金を作らない。位置/大きさを保存しworkAreaへ収め、共有保護・Core 12・RTL・200%・keyboardを他surfaceと揃える。Listen未開始でも発話だけ使え、不要な相手音声/クラウド/議事録を開始せず、直前会議の履歴へ単独発話を混ぜない。単独発話は独立journalに原文・訳・失敗・再試行を保持し(S72-7: 開いているノートがあればそのノートへ追記する)、会議開始/Resetでは権限待ちも含め新規発話を閉じて取消とjournal終了を待つ。終了失敗のownerは成功まで保持して再試行する。取消・失敗・終了で既存マイク復元と原文保持を通す。自由ドッキング型のコクピット編集は今回の範囲に含めない | `speakRecovery.test.ts` + `speakAdmission.test.ts` + `standaloneSpeechIndependentReview.test.ts` + `translationRetryPipeline.test.ts` + `speakingAssist.test.tsx` + `shortcuts.e2e.ts` + `standaloneSpeech.e2e.ts` |

| S60-5 | **旧キー割り当ての復元互換**。新規登録と起動時の自動claimはS60-8へ置換。既存write-ahead backupとnative restoreを保持し、以前このアプリが変更した割り当てだけを明示操作で戻せる。現在値の後続編集・起動中アプリを保護し、失敗を成功扱いにしない。復元は新しいカスタムキー設定を停止しない。旧accepted/declined/restoredは移行情報としてだけ扱い、新しい同意要求・他アプリの自動書換えへ流用しない | `hotkeyClaim.test.ts` + `shortcutSettings.test.tsx` |

| S60-5 | **視覚themeはsystem light/darkへ追従するsemantic tokenだけで構成する**。graphite/warm-neutralのcanvas、単一blue accent、3段surface、hairline、限定shadowを用い、装飾gradient/glow/過剰pillを置かない。主actionはviewごとに1つ。Reduce Motion/Increase Contrast/keyboard focusを保ち、320px〜1440pxで横overflowを出さない | `premiumTheme.test.ts` + light/dark/compact screenshot E2E |

### S61. 端末内標準・会議ブースト・Settings再設計(2026-09-03、owner裁定)

前提(CORE-0b): 端末内処理だけで日常会議の文字起こし・逐次翻訳・議事録が実用になり、クラウドは
重要な会議で利用枠と外部送信を意図的に選ぶ商品へ変わった。旧S32の「cloud=正式・local=beta」の前提は失効した。

| ID | 仕様 | 検証 |
|---|---|---|
| S61-1(v2) | **fresh installとlegacy設定の既定はlocal**。API keyの登録やCommercial認証は接続準備であり、高性能処理を永続的に開始しない。旧バージョンが保存した`processingMode=cloud`は読込互換のため残すが、会議overrideなしのeffective modeはlocalとする | `settingsStore.test.ts` + `cloudCredentialTransition.test.ts` + `meetingProcessingMode.test.ts` |
| S61-2(v8) | [処理モード状態モデル](../../docs/product/PROCESSING-MODE-STATE-MODEL.md)の`MeetingProcessingState`と単一`processingPresentation`を共有境界とする。HeaderのBoostはswitchではなく入場要求buttonであり、signed-out、needs-funding、unknownもdisabledにせず、それぞれAuthEntrySheet、追加時間/プラン面、有界再確認へ分岐する。fresh proofまで選択・実効ともLocalを保ちeffect 0とする。入場後はactive=青/cloud、degraded=橙/選択維持+実効Localとし、再押下は必ずLocalの停止barrierへ進む。表示上のselectedはeffect権限に使わず、ownerがmeeting generation・intent・relay epoch・account epochを束ねたcapabilityを発行し、各awaitの前後で再検証する。会議開始はidle proofを流用せずfresh再確認する。復旧時のBoost本体は同一generationで自動再開できるが、同時通訳は必ず明示ONを要する。logout/stale-token/refresh失敗は単一account lifecycle ownerを通り、signed-outは後始末完了後にだけ公開する | `processingState.test.ts` + `processingStateOwner.test.ts` + `commercial.test.ts` + `meetingProcessingMode.test.ts` + `headerPerformanceMode.test.tsx` + `authEntrySheet.test.tsx` + `commercialHeaderUx.e2e.ts` |
| S61-3(v2) | Settingsは6カテゴリのmaster-detailに分離する。「一般」はmode選択を持たず、端末内が通常、cloudは会議ごとの高性能ブーストであることと、利用枠消費・外部送信を説明する。通常項目は自動保存、credentialは明示保存。未確認の最新patchと実行中1件だけを保存ownerが保持し、成功した値だけを除去する。失敗した旧patchで後続編集を巻き戻さず、変更のない失敗は明示再試行を待つ。保存失敗時は閉じず、初期focus/Tab trap/Escape/focus returnを備える | `settingsCloudTransition.test.tsx` + `settingsSaveOwnershipAudit.test.tsx` + `visualTokens.test.ts` + `billingSurface.test.tsx` |

### S62. macOS端末内live STTのSpeechAnalyzer化(2026-09-04、owner指示)

前提(CORE-0b): Kanary型の体感差はElectronの有無より、真のstreaming ASR、volatile/finalの
責務分離、不安定なpartialを後段処理へ増幅しないことに支配される。比較証跡は
[RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04](runlogs/RUNLOG-KANARY-LIVE-STT-GAP-2026-09-04.md)が所有する。

| ID | 仕様 | 検証 |
|---|---|---|
| S62-1 | **Apple SpeechAnalyzer限定（2026-09-14 OWNER裁定）**: 現行は英・日・簡体中・韓・西・仏・独・ブラジル葡の8言語。Listen remote/my・端末内逐次・SimulEngineの文字起こしは共通factoryから保存言語を引数にAppleのみを使用する。Apple未導入・非対応・probe/起動失敗・旧環境overrideでもWhisperへ切り替えない。SpeechAnalyzerにSFSpeechRecognizer認可は要求しない。起動時/言語変更時に選択言語を直列準備し、使用中と新選択のlocaleを保護して不要な自アプリ予約だけを解放する。準備完了時は稼働中の未ready STTを再試行する。相手未選択時の文字起こしは自分言語を使い、通訳は選択まで開始しない。設定の端末内準備・readinessは翻訳とSpeech両方を含む。Whisperは将来対応。  現行buildは`experimental/`の推移的importを拒否し、組立済みResourcesのWhisper実行物・ggmlモデル混入を拒否する。将来用実装と設定は`experimental/whisper/`に分離しPersonal source配布から除外する。`setup:models`は話者埋め込みモデルだけを取得する。旧Whisperコーパスは研究専用で、現行owner releaseはAppleコーパス品質証拠が揃うまでREDとする。 | `appleOnlyPolicy.test.ts` + `sttFailOpen.test.ts` + `prepareSpeechLanguages.test.ts` + `languagePreferencesRace.test.ts`  + `currentSpeechBoundary.test.ts` |
| S62-2 | **native streaming protocol v5**: `stt-apple.swift`はPCM16LE/16kHz/monoを50msごとに一度だけ形式変換し、独立した2つのSpeechAnalyzerへ同じbufferを渡す。速報用は`volatileResults + fastResults`、精度優先用はreportingOptionsなしのfinalのみ。NDJSONは`stream=fast/accurate`、本文と音声range、両stream全結果の`finalizedThroughMs`（Apple `resultsFinalizationTime`、空本文でも進捗のみ通知）、fast finalのtoken時刻、accurate finalの`contentEndMs`を返し、両結果stream完了後に`complete`を返す。偽無音やPCM再投入をしない。source/behavior marker `streaming-v5`が一致するhelperとadapterを同時配布する | `appleSpeech.test.ts` + `appleSpeechStreaming.test.ts` + `appleSpeechProjection.test.ts` + `packagedSwiftHelpers.test.ts` |
| S62-3 | **速報と確定の投影**: fastの未確定中の1結果は最新結果で置換し、開始時刻が確定時に縮んでも旧partialを残さない。確定済chunkは保持し、partial/finalは同一未確定IDへ即時表示し、同文再送では通知しない。accurate finalだけが保存・翻訳・ContextStore・議事録を駆動する。fastの確定watermark（同文の明示final再通知は要求しない）がaccurate本文末尾を覆うまで速報を継続し、確定時は同IDを置換する。残るfast tokenは音声時刻で次IDへ引き継ぐ。確定range末尾の無音差は`min(accurate.end,fast.finalizedThrough)`で字幕を切り、accurate再送判定は独立した公開済endで行う。粗いvolatileを時刻から文字分割しない。tokenがない暗黙確定chunkをaccurateの区切りが横切るときは、そのchunk全体を覆う後続accurateまでをまとめて公開する。両streamの確定watermarkが粗い末尾を覆い、その間に既知の後続accurate発話がない場合は、末尾だけを無音差として除き直ちに公開する。新しいvolatileまでwatermark一杯に切らず、正式accurate rangeも変えない。accurate側の進捗が不足する間は後続本文との区別がつかないため速報を保持し、覆う確定結果または終了時のdrainを待つ。正常終了・error・exitでは両出力を読み終えるcomplete/stdio close（上限3秒）まで受理し、既知の保留accurateを公開してからエラーを通知し、不確かなfastをfinalへ昇格しない。350ms安定による強制確定は廃止し、明示flush/EOFだけ両解析器へfinalizeを要求する。accurate finalは話者embedding最大800msを待たず`S?`で出し、remote/myは別helper sessionとする | `appleSpeech.test.ts` + `appleSpeechStreaming.test.ts` + `appleSpeechProjection.test.ts` + `appleSpeechDrain.test.ts` + `translationStateResend.test.ts` + `diarizingStt.test.ts` |
| S62-4 | **配布と実測gate**: appと`stt-apple`のInfo.plistに`NSSpeechRecognitionUsageDescription`を持たせ、helperは単一required setの11番目としてsource SHA・behavior marker・Mach-O minosを検査する。言語ごとのexact final、first partial、end-to-final、frame整合、RSSをWhisperと同一PCMで記録し、未評価localeや長時間実会議へ結果を外挿しない | `packaging.test.ts` + `packagedSwiftHelpers.test.ts` + `helperProcesses.test.ts` |

### S64. スピーカー利用時のマイク音響エコー抑制(2026-09-05、実地再発)

| ID | 仕様 | テスト |
|---|---|---|
| S64-1 | **通常Listen/meは、productのsystem tap PCMをfar-end、STT用gain前の実マイクPCMをnear-endとしてWebRTC AEC3へ渡す**。各capture ownerがpipe callback到着壁時計ではなくsample cadence由来の単調audio time・世代・連番を50ms frameごとに付け、far-endはnear-endへ1対1で一度だけ消費する。render参照はmic時刻より50ms先を目標に最大100ms待ち、未来の参照を供給してからcaptureを処理する（後戻り禁止）。参照未着は期限後zero-fill、capture helper再起動はdiscontinuityとしてAEC状態をresetする。pipe配送の遅延・分割readから音声欠落を推定せず、同一captureの連続PCMはsample cadenceを維持する（片laneだけの恒久的な時刻ずれを防ぐ）。STT用6倍gainはAEC出力へ一度だけ掛け、Apple Speech/Whisperの違いに依存させない。remote STT、Speak/live入力は変更せず、raw診断録音はAEC/gain上流を保存する | `frameTimeline.test.ts` + `systemTap.test.ts` + `micFeed.test.ts` + `acousticEcho.test.ts` + `listenMicSignal.test.ts` + local実音声replay |
| S64-2(v2) | raw mic 1 frameにつきprocessedまたはraw fallbackを必ずexact 1回返す。入力から200msの返却期限、helper起動から1000msのready期限、実送信から200msの応答期限を分離する。返却期限ではrawを通す。未送信frameは回収して後のreadyで再送せず、送信済みframeは応答期限まで保持して遅着した正常応答を再配送せず回収する。入力が続いても起動期限は延長しない。応答期限超過・起動無応答・helper crash・不正magic/世代/連番はcaptureを止めず、必要なrawだけを通しhelperをTERM→KILL→再起動する。停止は実マイクcaptureを先に止め、既取込のAEC pendingを一度返し終えてからListenの入力受付を閉じる。その後にproviderのflush/closeを行い、終端finalを採用できる世代を早期失効させない。受付閉鎖後のPCMは会議へ入れない。Stopは既存の完了promiseをhook呼出し前に所有し、hookからの再入Stopも同じ終端を待ち、即時Startは拒否する。停止は残る要求と全期限を回収し、旧ready/応答/timeoutは再起動も再配送もしない。回復/縮退は本文なしの状態通知にする | `acousticEcho.test.ts` + `listenThread.test.ts`(末尾PCM保持・再入Stop・即時Start拒否) |
| S64-3 | raw録音と音響証拠はAEC/gain上流、Listen/meのVAD/Journal/STTはAEC→6倍gain下流に置く。**raw録音の同意判定はcapture callback内でAECへ渡す前に同期確定し、最大200ms遅れるprocessed/fallback callbackは録音を書かない**。AEC callbackはprocessedまたはfallbackの出力だけを一度渡し、未使用のraw複製を渡さない。48k→raw16kは全frameで維持し、Speak用gain済み16kとRealtime用raw24kは各consumerが必要なときだけ同frameから一度生成する。Speakはrecording確認後に形式を要求し、idle/liveでは両変換0、端末内逐次通訳では24k変換0とする。状態の別キャッシュやタイマーを挟まず、recording開始直後の先頭frameから配送する。同意前にcaptureしたframeを、その後の録音ONで遡及採用しない。frame cadence / audio timeline / Journal投入を削らない。AEC residual向けVAD下限はmeだけ500、remoteとSpeakは変更しない。後段cross-lane相関は補助防壁であってAECの代替にしない | `acousticEcho.test.ts` + `listenMicSignal.test.ts` + `recordingOptIn.test.ts` + `speakSession.test.ts`/`speakRecovery.test.ts`(consumer別変換・開始先頭frame保持) + local実音声replay |
| S64-4 | helperはBSD-3の`webrtc-audio-processing=2.1.0`を固定source/lock/license/Abseil source+patch/prebuilt SHAへ束縛し、通常buildはnetwork/Mesonに依存しない。release prebuilt再生成はclean Cargo target・offline・arm64固定で行い、source SHAをMach-Oへ埋め、Meson/Ninja/Rust/Cargo/SDK/Clangと全入力・出力をbuild receiptへ固定する。署名前checkerがraw Mach-O SHA・埋込source SHA・receipt・全入力を検査し、artifact factoryが全Mach-Oを署名する | `packaging.test.ts` + `rebuild-native-audio-aec.mjs` + `check-required-native-helpers.mjs` |

### S11. 言語のライブ切替
| ID | 仕様 | 検証 |
|---|---|---|
| S11-1(v5) | Listen中も相手/自分の言語セレクタを操作できる。変更はmain所有controllerの**last-write-winsなactiveEpoch付き直列状態遷移**とし、同期記録→旧callback/readyをepochで無効化→S11-7の発話/phrase境界→旧session close→最新epochだけstartの順を保証する。CASはV2 preferences revision、epochはmain内部採番とし、save failure/same pair/feature idleはruntime epochを作らない。切替中の音声はS1-12 AudioJournalへ保持し、rapid変更で中間sessionを復活させない。cloud失敗はローカルListenを止めずretryable/terminalを真実表示する。字幕・通訳targetはS11-7境界以後へ反映し、進行中発話を途中で別言語へ書き換えない | `languageRuntimePairTransition.test.ts`+`languageController.test.ts`+`listenThread.test.ts`+`audioJournal.test.ts`+実機 |
| S11-3(v3) | (実地バグ: live中に相手言語を変えても音声翻訳が旧言語のまま)言語変更は**稼働中のRealtime通訳セッション(live/逐次recording)にもS11-7の安全な境界で必ず追従**する。旧`session.update`即時再送で1発話を混在させず、逐次は現在発話完走後、liveは現在の確定phrase完走+未送出旧target cancel後に新activeEpoch sessionを作る。言語を開始時に固定してよいのはセッション再生成で追従する箇所のみ | `realtimeSpeech.test.ts`+`speakLanguageSwitch.test.ts`+実機 |
| S11-2 | (実地バグ 2026-08-06)言語変更時、**既存の確定セグメントへ新ターゲットの訳をバックフィル**する: 現在の言語設定で必要なターゲット(S2-1)のうち未生成のものだけを直近100セグメントへ追加生成する。既生成の訳は再翻訳せず、保存時も既存訳へマージする(`translations`を丸ごと置換して既存訳を消さない)。同一IDの原文訂正(S2-8)による再翻訳は従来どおり全ターゲットを引き直す | `langs.test.ts`+実機 |
| S11-4(v5) | **static core-12 preferences**: `CORE_LANGUAGE_IDS`はexact 12、`SELECTABLE_LANGUAGE_IDS`はrelease内で固定し、renderer/main/Personal/Commercialが単一の配列とlabel/endonymを共有する。`LanguagePreferencesV2`はself/otherだけをmain所有storeへ原子保存し、OS優先言語は初回のみ、以後は完全sticky。dynamic catalog、57言語検索、enabled集合、wizard/mode/matrix UIをruntime正本にしない。**v6(T126)**: legacyの`myLang`/`meetingLang`はUserSettings・SafeSettings・settings.jsonから撤去し、旧値は初回移行入力としてのみ読み捨てる。rollback-era V1更新検出は専用`language-settings.json`だけを対象とし(settings.jsonのmtimeを見ない)、自動タイトルの言語はV2の`selfLanguage`(未hydrate時は既存fallbackと同じen)を使う | `coreLanguages.test.ts`+`languagePreferencesV2.test.ts`+`languageSettingsV2.test.tsx`+`languagePreferencesAutoTitle.test.ts` |
| S11-5(v6) | **legacy profile hydrationはStart非依存**: `loading / needs_setup / ready / error`の旧profile状態は互換UIとして読み続けるが、cockpit DOMを置換・非表示にせず、renderer/mainとも`LISTEN_START`のgateに使わない。V2 preferencesがloading/corruptでもStartはephemeral `ListenOptions{myLang=en, meetingLang=auto}`で権限→AudioJournal実書込→STT非同期起動→system tap readyへ進む。録音開始入力に別の`sttHint`を持たず、me STT言語は必ず`ListenOptions.myLang`から決める。profile/catalog/capability/quota/NinjaMic/API keyは翻訳・通訳機能だけをguardし、録音・STTを止めない | `startWithoutTranslation.test.ts`+`listenThread.test.ts`+production-like Start E2E |
| S11-6(v4) | **desired profileとruntime selectionを分離**: 設定は次回用profile、headerだけがruntime pair/modeのlive変更入口。mainが`desiredProfile / preferredPair / preferredMode / committed / pending / localApplied / cloudAttempt / cloudApplied / snapshotRevision / epochCounter / phase`を所有する。runtime値は`EpochPair={catalog:{catalogRevision,catalogManifestSha256},pair,mode,displayPath,applications:{local,cloud},activeEpoch}`として不可分で、application factも同じcatalog identityとdirectional capability IDsを保持する。session/T102のcatalog identityはcurrent profile/catalogから再合成せず`cloudAttempt.catalog`だけから生成する。OpenAPI v0.3ではHTTP `catalog_revision`送信0、T105-B2/OpenAPI v0.4がactive後だけattempt由来revisionを送る。profileはany practical pathで検証し、実行時だけexact capabilityを検証する。profile保存はsnapshotRevisionだけ更新し、meeting開始/Headerのpairまたはmode変更だけ未再利用epochを採番する。renderer先行確定・分割fire-and-forget・古い応答巻戻しを禁止する | `languageController.test.ts`(CAS/catalog identity/epoch tuple/application IDs/LWW/pin/save failure/cloud-only/disjoint mode)+`languageSetup.test.tsx` |
| S11-7(v2) | **切替境界とactiveEpoch付き音声**: header command受理/UI pendingは即時だが、音声・訳・TTSのeffective targetは本行の境界でだけ変える。capture/AudioJournal/議事録/meeting IDは継続。逐次の進行中発話は旧selectionで完走、liveは確定済みphraseを旧selectionでdrainする。localRequired時はnew local ready/publish後だけnew cloudを開始し、local not_requiredのcloud-only selectionはphrase/capture境界後にcloudを開始する。required application joinでstable commitし、cloud-only停止時は録音/議事録継続・翻訳/通訳idleを真実表示する。旧activeEpoch PCMを新sessionへ送らない | `languageController.test.ts`+`relay.test.ts`(join/cloud-only/disjoint mode/rapid/PCM epoch/quota)+`speakLanguageSwitch.test.ts`+V13 |
| S11-8(v3) | **capability選択履歴**: `meeting.json`の開始pairは旧reader互換で保持し、meeting publishと同じdurable writeへ`initialCapabilitySelectionV2={eventVersion:2,initialSelection:EpochPair(e1)}`を保存する。EpochPairはcatalog revision+manifest SHA-256もpinする。成功/初回cloud POSTより前のbarrierで、切替前crash・Settings変更後crashも初区間selectionを再構成せず復元し次epoch=2とする。baseline field欠落だけをlegacy implicit e1とする。fieldが存在する場合はversion=2・完全selection・epoch=1・同一immutable current/accepted predecessor artifactでのapplication ID整合を必須とし、partial/不整合/hash改変はraw保持+corrupt、future versionはraw保持+unsupported、unknown catalogはupdate required、current policy denyはblockedとしてsettings fallback/meeting resume/sessionを0にする。切替はappend-only `kind=meta`へv2 `language_pair_changed{eventVersion:2,activeEpoch,stage,from,to,fromSelection,toSelection,cloudPath,reason?}`を記録する。event名/from/toは旧reader互換、fold/exportの正はcatalog identity/pair/mode/displayPath/local・cloud capability IDsを含むselectionである。mode-onlyもnew epoch eventを必ず記録する。eventの`eventVersion`欠落はv1 pair-only、2はselection両field必須（欠損はcorruptとしてselection適用0）、未知versionはraw保持+unsupportedでselection適用0とする。時刻はevent本体のmeeting-relative monotonic `at`を正とし、requestedはepochCounterを予約するがapplied tupleを進めない。同一meeting再開時はbaselineと全stage最大epoch+1を次に割り当て、旧logにないmodeを捏造しない | `sessionLog.test.ts`+`historyV2.test.ts`(baseline/no-switch crash/preferred変更/next=2/baseline partial・future・wrong epoch・ID不整合/current・accepted・retired・unknown・hash改変/v2出力/mode-only/全stage/v1/partial/future/export) |
| S11-9(v5) | **12言語のqualification gate**: 各言語は実音声corpusでSTT WER/CER、翻訳数値/否定、音声明瞭度、latency、60分安定性を合格した場合だけ次engine releaseの`SELECTABLE_LANGUAGE_IDS`へ入れる。未達言語は選択肢から外し、日常のHeader/Settingsに品質matrix・badge・公開予定を表示しない | `languageQualification.test.ts`(pairごとの実音声E2Eは未整備。root互換性表の言語capability行を参照) |
| S11-10(v3) | **V2 preferences→runtime境界(LF-16)**: pairはLF-09のCAS保存成功後だけmain内部からruntimeへ渡す。CASはpreferences revision、epochはcontroller内部採番でrendererへ出さない。distinct pairのactive翻訳だけsafe boundaryとnew epochを使い、same-language/`other=null`はphrase boundaryでPersonal/local/relayの通訳を物理停止してListenにexact pairを適用する。この停止は最後のauthorized mode/path/application basisを会議終了までcontroller内だけに保持し、後続のdistinct pairはその根拠からnew epochを再構築する。翻訳epochを作らないrevisionも、受理時に単調generationを進めて先行中のasync cleanup/boundaryを無効化する。切替待ちがある間の旧committedペアへの戻しと、初回feature準備中のpair変更も、新しいselection/epochの通常経路へ通す。same-pairのno-opはpendingがない場合だけとする。save failureはruntimeを変えない。catalog identityとdirectional capability IDsはauthorized static capability snapshot由来で、preferencesから合成しない | `languageRuntimePairTransition.test.ts`+`languageReturnOwnershipAudit.test.ts`+`speakLanguageSwitch.test.ts`+`languagePreferencesRace.test.ts` |
| S11-11 | **Apple local pair readiness**: main所有serviceが`installed/supported/unsupported/unknown`をpair別cacheするが、Settings表示時と逐次通訳開始直前は必ずforce probeする。probeは有限timeoutで失敗をunknownへ閉じるが、既知supportedは一時失敗で降格させない。supportedは明示的な言語データ準備操作後だけinstalledへ進む。installed以外はlocal逐次通訳だけを拒否し、Start/capture/STT/journalを変えない。localモードの製品composition rootはSpeakへguardを必ず注入し、端末状態で`SELECTABLE_LANGUAGE_IDS`を変えない | `appleMt.test.ts`+`localTranslationReadiness.test.ts`+`languageSettingsV2.test.tsx`+`speakRecovery.test.ts` |
| S11-12 | **翻訳feature開始guard（LF-15/LF-16）**: 同時/逐次のfeature action直前に、現在のV2 pairとbundled static capabilityからselectionを作り、selectionの`displayPath`を実行pathの正としてcredential・Apple readiness/model・NinjaMic・quotaをclosed判定する。拒否は当該featureだけを止め、Start/capture/STT/AudioJournal/議事録を止めない。初回成功featureは既存`LanguageRuntimeCoordinator`からe1を認可し、relay初回は`startMeeting`、以降は`setCloudAttempt`へ渡す | `translationFeatureStartComposition.test.ts`+`translationFeatureAvailability.test.ts`+`startWithoutTranslation.test.ts` |
| S11-13(v2) | **Commercial quota（LF-18）**: Personal BYOKはserver quotaを呼ばず`available`、Commercialはcurrent feature laneのquota snapshotを1回だけ解決し、failure/invalid=`unknown`、blocked/unentitled/seconds<=0=`exhausted`、positive+warn=`warning`、positive=`available`とする。同じsnapshotから`AllowancePresentation(remainingSeconds, computedAt)`を作り、判定と残量表示が別queryで割れないようにする。購入復旧single-flight中は開始から15秒以内（境界を含む）だけ`recovery_pending{deadlineAt}`、超過は`unknown`へ閉じる。`grace`はserver billing v1では型予約のみで返さない | `commercialQuotaState.test.ts`+`translationFeatureAvailability.test.ts`+`commercialHeaderUx.e2e.ts` |
| S11-14(v3) | **(T125)Listen専用セッションへの言語即時反映**: preferencesの言語ペア保存成功後、distinct pairの通訳committed中は既存のactiveEpoch遷移で反映し、**Listen専用またはsame-language/`other=null`は翻訳epochを作らず`setLangsLive`へexact pairを反映**する。Listen停止中は次回開始時の最新snapshotを使用する。same/nullのcleanup→distinct、distinct boundary→same/nullの両交差でも後着revisionだけが勝ち、旧callbackがListen pairを巻き戻さない。distinct→same/null→distinctの連続では、通訳停止とListen継続を確認した後、最後のdistinct pairを新epochとして直前mode/pathへ再構築する | `languageRuntimePairTransition.test.ts`+`speakLanguageSwitch.test.ts` |

## B. 翻訳・字幕

### S2. 翻訳レーン
| ID | 仕様 | 検証 |
|---|---|---|
| S2-1(v6) | V2の具体的な{自分の言語, 相手の言語}と実行pair capabilityから、原文言語を除いた訳だけを生成する。`other=null`は翻訳0、旧`meetingLang=auto`をme発話の英語targetへ倒す経路は廃止済み。provider言語メタデータが無いme STTの補完はstatic catalogのscript detectorで保守的に行い、同一言語の言い換えを訳として生成しない。曖昧なら原文を保持し、Englishや近い言語を捏造しない | `langs.test.ts`(ja/en/zh-Hans/ko)+`listenThread.test.ts`+`languageProfile.test.ts` |
| S2-2(v2) | 訳は `translations[lang]` に言語別格納し、ストリーミングで逐次更新する。表示状態はターゲット別`queued/running/done/failed`を実ジョブから更新し、要求されていない言語を「生成中」と表示しない | `transcriptTimeline.test.ts`+`transcriptView.test.ts`+`llmTranslator.test.ts`(実アダプタのCore 12要求・stream・取消・例外)+`translationRetryPipeline.test.ts`(実アダプタ→再試行→画面状態) |
| S2-3(v2) | LLMは **検証済みOpenAIキー > Apple Foundation Models > 無効** の優先で自動選択(S30-1。旧Ollama/llama.cppレーンは2026-08-11削除)。無効時はUIに明示する | `localStack.test.ts`(選択マトリクス)+目視 |
| S2-4(v2) | `<think>`除去はJSON抽出(`parseJsonLoose`)の保険としてのみ残す(thinkingモデル=Ollama時代の遺物。ストリーミング版`stripThinkStream`と`/no_think`注入はS30-1で削除) | `llm.test.ts` |
| S2-5 | LLM応答のJSONは前後のノイズがあっても頑健にパースする | `llm.test.ts` |
| S2-6 | OpenAIキーは**小さな実呼び出し**(`max_completion_tokens=32` / 8秒timeout)で検証し、無効キー(401)・クレジット切れならApple Foundation Modelsへ自動フォールバックし、理由をUIへ表示する(「OpenAIが利用できないためApple Intelligenceで続行中: <理由>」)。出力上限系のエラーは認証・課金が通っている証拠としてOpenAIを継続する。通訳のリアルタイムレーンも検証済みOpenAIのみで有効(旧Ollamaフォールバックは2026-08-11に削除済み=S2-3(v2)) | 実機(Zoom実地で発覚) |
| S2-7 | 音声デバイス名の判定はS6-1の仮想マイク候補を共用する。テストモード時代に保存された実マイクのラベルは仮想マイク導入後は無視する | `micResolve.test.ts` |
| S2-8 | 同一IDの原文が訂正されたら現在の全文を再翻訳し、同一IDの訳を差し替える。実行中の再翻訳は重ねず最新テキストを1回だけ後続実行する。subtitle出力は指定言語の訳文1つのみとする | `segmentMerge.test.ts`(R17)+結合 |
| S2-9 | (不変条件)設定IPC: `SETTINGS_GET`は**APIキー実値を含まないSafeSettings**(設定済みフラグのみ)を返し、`SETTINGS_SET`は**差分パッチ**を受けてmainがマージする(キー平文のrenderer往復と連打レースの廃止)。副作用は変更キーに応じて選択: キー変更時のみLLM再検出、pttKey変更時のみfn-listener再起動(言語変更のたびのkill→respawn=PTT瞬断を防ぐ) | `settingsView.test.ts`+typecheck |
| S2-11 | (実地2026-08-08)蒸留プロファイルの用語集は言語メタデータを持たないため、注入時に**ターゲット言語と文字体系が両立する訳語だけに絞る**(R23): en=かな/漢字を含む訳語を除外、zh=かなを含む訳語を除外、ja=「かな無し+簡体字専用字あり」の明確なzh訳語のみ除外(保守的判定)。言語切替テストでzh訳語に汚染された用語集が「必ず用語集の訳語を使う」指示と結合し、会話冒頭(文脈空)のja訳が中国語で出力された事故の根治。Listen翻訳はターゲット別に注入、Speak通訳もtargetLangで絞る | `profile.test.ts` |
| S2-12 | (R13/R14)`capProfile`の削減順は**古い文脈から**: topics(末尾=最古)→stylePairs(末尾=最古)→glossary(**先頭**=最古。`distill.ts`は用語集だけ末尾へ追記するため)。term重複は後勝ちで最新の訳語を残す。上限超過時も今回の会議で抽出した用語は生き残る(AP-89)。schemaは不変で言語ペア別キーは持たない(注入時の言語絞りはS2-11) | `profile.test.ts` |
| S2-10 | (R12)会議ブリーフ(議題・参加者・用語集)は`UserSettings.meetingBrief`へ永続化し、設定UIで編集する(旧`BRIEF_UPDATE`チャンネルは廃止)。用語集は「原語 = 訳語」の行形式で入力し、翻訳プロンプト(S2)とRealtime文脈(S8-6)へ反映、議題は議事録タイトルに使う。スレッド初期化(S13-1)ではブリーフを保持する | `brief.test.ts` |

### S3. 発言ログ表示（表示形式×発話者の2軸）
表示形式は **訳＋原文 / 原文**、発話者は **両方 / 相手のみ / 自分のみ** とし、
独立に組み合わせる。filterは表示だけへ適用し、両レーンの字幕・議事録データは保持する。
「相手の言語」はprofileで確認済みの具体値に固定する。旧autoはmigration入力に限り、
me発話をenへ倒す旧fallbackはLanguage Settings V2で廃止済み。

| ID | 仕様 | 検証 |
|---|---|---|
| S3-1(v2) | 訳＋原文（既定）: **訳行→原文行**の順。訳は {自分の言語, 相手の言語} のうち原文と異なるものだけ。同一言語pairは原文1行だけ | `transcriptView.test.ts` |
| S3-2(v2) | **同一テキストを同一セグメント内で二重表示しない**。プレースホルダ(text: null)は対応する翻訳ジョブが`queued/running`のときだけ表示する。`not-requested`相当(状態なし)・`failed`では生成中表示を出さない | `transcriptView.test.ts` |
| S3-3(v2) | 原文: 検出言語の原文1行だけを表示する | `transcriptView.test.ts` |
| S3-4(v2) | 発話者filter: `両方 / 相手のみ / 自分のみ`を表示形式と独立に適用する。入力segmentsを変更・削除しない | `transcriptView.test.ts`+`transcriptPaneListening.test.tsx` |
| S3-5(v2) | 2軸の選択は`UserSettings.transcriptDisplay`へ差分保存し、再起動後に復元する。不正な旧値は軸ごとに既定値へ戻す | `settingsStore.test.ts`+`transcriptDisplay.e2e.ts` |
| S3-6 v2 | partial(未確定)は原文+**到着済みの暫定訳**(S44-1、暫定スタイル)だけを出す。未着スロットのプレースホルダはpartialでは出さない(雑音防止=v1の意図を維持)。確定後は通常の訳行 | `transcriptView.test.ts` |
| S3-7 | 自分のAI発話(me)は「母語原文+実際に発話した訳」を通常セグメントと同じ規則で表示 | `transcriptView.test.ts` |
| S3-8(v3) | 原文partialは受信時に暫定行へ即時表示する。Appleはnative endpoint、WhisperはVADを確定単位とし、採択したfinalを別IDの後続発話へ結合しない。OpenAI直結remote/meのみS1-14の確定前窓で候補をまとめ、そのdraftへ置換したraw partial IDは明示削除する。meの相手音声混入はS19/S58で判定する。公開中draft IDはmainの共通送信口で管理し、採択済みIDへ戻るpartialを無視する。Stopはprovider/assemblerを排出してから残るdraftだけを撤回し、確定原文・訳文を保持する | `transcriptAssembler.test.ts`+`listenThread.test.ts`+`translationStateResend.test.ts` |
| S3-9 | 会議中の表示先言語変更は確定字幕をnewest-firstで再翻訳し、新着live発話を未処理backfillより優先する。全表示・保存effectをmeeting generationとlanguage revisionで囲い、連続変更後の旧結果を表示・永続化しない | `translationWorkQueue.test.ts`+`listenThread.test.ts` |

### S36. 文脈圧縮(コンテキストコンパクション)
発話ごとに会議ログを生のままプロンプトへ積むと、1リクエストの入力トークンが会議長に比例して
伸びる(発話数 × 1発話あたり文脈量)。**文脈は品質に必要なので捨てず、上限付きダイジェストへ畳む**。
これは原価対策であると同時に品質・レイテンシの工夫であり、明示的な設計要素として持つ
(ユーザー決定 2026-08-18)。決済側のD53は**分岐B**(秒basis維持+hold追補)で確定したため、
トークンを減らすこと自体が原価制御の主軸になる。
> 前提(CORE-0b): 圧縮は**LLMを呼ばない同期純関数**で行う。要約のためにレイテンシや
> 追加API原価を払うなら本末転倒になる(CORE-1/CORE-6)。抽象要約へ進化させる場合は
> この前提を再検討する(T81)。

| ID | 仕様 | テスト |
|---|---|---|
| S36-1 | **リアルタイム翻訳レーンへ注入する会議文脈は推定トークン上限を持つ**。`ContextStore.promptContext(maxTokens=config.context.promptMaxTokens)`は「ブリーフ→用語集→ここまでの要約→直近の確定発言」の優先順で組み立て、全体が上限へ収まることを`estimateTokens`で保証する。`verbatimRecentSegments`(既定12)より古い確定発言は**破棄せず**`buildContextDigest`(`src/shared/contextDigest.ts`: 書記素クラスタ単位の切り詰め・文境界優先・連続重複の畳み込み・言語非依存=CORE-5)で`# ここまでの要約`へ畳む。旧実装は上限なしで直近30セグメントを生のまま積み、`rollingSummary`の生成実装が存在しなかった(`TODO(M3)`)。**CORE-2**: `segments`配列からセグメントは削除しない(`finalSegments()`は履歴・エクスポート・debugServerの正で全件返す)。圧縮は「プロンプトへ何を入れるか」だけの話。議事録はS49の根拠付き抽出を使い、翻訳用文脈を共有しない。**AP-23**: 翻訳文脈の入口は`listen.ts`(字幕翻訳)・`consecutive.ts`(逐次通訳)の2箇所で、いずれも上限付きAPIを通る | `contextDigest.test.ts`(純ロジック9件)+`contextStore.test.ts`(上限・単調増加しないこと・要約への畳み込み・S13-1初期化・finalSegments全件) |
| S36-2 | **会議状態の構造化推定**: 文字起こしレーンが、会議の**分野・登場人物(名前/所属/役割)・重要用語・ここまでの流れ**を`MeetingState`として推定し、`ContextStore.setMeetingState`経由で`# 会議の状態`セクション(上限`config.context.stateMaxTokens`)として全レーンの文脈注入へ反映する(ユーザー決定 2026-08-18: 会議品質の担保に重要なものは構造化して持たせる)。抽出は`MeetingStateExtractor`が**LiveMinutesと同じtick・同じLLMインスタンス**(=文字起こしパートの背景レーン)で実行し、previous_state方式で更新する。**翻訳・通訳レーンは抽出を一切待たない**(CORE-1: 翻訳側は同期で現在値を読むだけ)。LLM出力はスキーマを守らない前提で`normalizeMeetingState`が正規化し(S30-12)、失敗・不正JSONは既存状態を維持するフェイルオープン。同一原文入力は重複生成せず実行中要求を共有する。会議・provider切替、原文訂正・撤回後の旧結果はpreviousと共有状態への書込み直前に拒否する。新規appendで有効な既存根拠の結果は捨てない。表示粒度・翻訳状態の変化は抽出を起動しない。スレッド初期化(S13-1)で状態も破棄。デバッグAPI`GET /context`(S9系・JIDO_E2E限定)で注入文脈の実物とトークン数を観測できる。全体上限1200は不変(定数で後日調整) | `meetingState.test.ts`(正規化・レンダリング上限・注入・フェイルオープン)+`debugServer.test.ts` |

## C. 通訳(逐次・同時)

### S4. Speak(通訳状態機械)
| ID | 仕様 | 検証 |
|---|---|---|
| S4-1 | S60-8で登録した発話アシスト操作で開始・確定する。1回押し/2回押しは登録したgestureごとに判定し、長押しは押下中収録・離すと確定する。準備中の長押し解除は取り消し、確定受理後は追加PCMを同じ発話へ入れない。翻訳中/発話中の再操作は取り消し、失敗時は原文を自動送話しない | `speakMachine.test.ts` + `speakRecovery.test.ts` + `shortcutController.test.ts` |
| S4-2(v3) | (R21)**相手チャンネルの取込は一切停止しない**(v2の「TTS発話中のみ停止」を撤廃)。自TTS/AI訳の回り込みはS19 LogArbiterがAI送出時間窓+n-gram containmentで破棄し、表示済みpartialは`TRANSCRIPT_REMOVE`(S1-8)で消す。`remoteIngestPaused`と関連の強制復帰機構は削除済み | `logArbiter.test.ts`+`listenGate.test.ts`+V11 |
| S4-4 | 通訳モード録音中もシステムスピーカーはミュートしない(相手の声は常に自分の耳に届く) | 実機 |
| S4-5 | **通訳モードは自分の発話だけを拾う**。STTは言語自動判定とし、自分の言語以外と判定された区切りは破棄する。通常Listen/meの音響エコー対策はS64、旧VPIO診断はS7-6(改)を参照する | `micRouting.test.ts`+`acousticEcho.test.ts`+実機 |
| S4-3 | PTTマイクの解決: 明示選択はそのまま。「システム既定」選択時、会議ルーティング中(既定入力=仮想マイク)は実マイク(ルーティング前の既定入力)へ解決する。見つからなければ非仮想の先頭 | `micResolve.test.ts` |
| S4-6 | **送達確認(2026-08-16 ユーザー要求)**: 発言ログ・議事録のme行は「再生キューへ入れた全文」ではなく**実際に相手へ流れた内容**を最終記録とする。記録(ライティング)と発話(再生)は並行で同期しないため、再生の決着を待って非同期に補正する(数秒〜十数秒遅れてよい)。①発話IDはSpeak側が採番し、補正は`addSpeakTranscript`の**同一ID上書き経路**(S17-9/S19-4と同じ)で行う ②決着は3種: 排水完了=全文一致で補正なし / barge-in中断=S15-2文マーカー(`endByteOffset`≤実排水バイト)で実送出分へ切り詰め+`(送出中断)`注記(マーカーが無いローカルTTSは切り詰めを**捏造せず**全文+注記) / 停滞=1バイトも再生されていなければ`(⚠未送出)`注記(AP-19類の事故が**ログ自体に**残る) ③barge-inでfinishRealtime未到達のまま破棄される発話も、音声投入済みなら破棄前に記録する(旧実装は記録ゼロ) ④決着は発話1件につき一度だけ・再生位置は単調最大(世代交代の0リセットで後退しない)・追跡外イベントに反応しない(`DeliveryTracker`の不変条件) | `speakDelivery.test.ts`(14件。CORE-5: zh訳文の切り詰め含む)+配線はV3実機(E2Eは他セッションのサーバ占有中につき未実施→実施後にここを更新) |

### S7. 自分の声(常時ロギング)
v3: 通常時の生声は**会議アプリが実マイクを直接使う**(アプリを経由しない)。
アプリは同じ実マイクを並行キャプチャしてme書き起こしに使う。

| ID | 仕様 | 検証 |
|---|---|---|
| S7-1(v2) | Listen中のidleでは自分の実マイクをキャプチャし、話者「me」として保存済み`selfLanguage`のexact hint(S1-1 v4 / AP-60。`auto`ではない)で書き起こし・翻訳・議事録に含める | `micRouting.test.ts`+結合 |
| S7-4改4 | マイクフレームはrecording→Speak(逐次通訳)のみ、idleかつListen中→me STTのみ、`live`→どこへも流さない(`routeMicFrame('live')`→toSpeak=false/toMe=false)。liveは音声入力=S17のnative VoiceAgent、me書き言葉=S17-5のS-Tを唯一の情報源とし、二重書き起こしを禁止する。**改4(S33-4a/S64)**: 取込はmain所有のネイティブセッション(`MicSessionController`)になり、translating/speaking中はダッキング、live中は専用VoiceAgentとの二重captureを避けて通常MicSession自体を停止する。旧「rendererキャプチャ」への言及は撤去済み | `micRouting.test.ts`+`micSession.test.ts`(S7-4ダッキング/二重capture禁止)+`transcriptAgent.test.ts`+実機 |
| S7-5 | 通訳モードで話した内容は「me: 原文+実際に発話した訳」としてログ・議事録に記録する(S3-7) | `transcriptView.test.ts` |
| S7-6(改) | `JIDO_CAPTURE_EC=1`のApple VoiceProcessingIOは旧診断用opt-inに限定する。入力専用VPIOは別アプリのsystem audioをfar-end参照にできず、実地で無音初期化または回り込み残存となったため、通常Listen/meの既定対策には使わない。既定の音響抑制はS64のsystem tap参照WebRTC AEC3が所有する | `micSession.test.ts`+S64実機/replay |
| S7-7(v4) | マイク解決は常に**具体的な実マイク名**へ固定する('default'追従禁止。通訳モード区間の既定入力切替で仮想マイクを拾わないため)。**v3(S33-4a)**: 解決はmainの純関数`resolveCaptureDeviceName`(CoreAudioデバイス一覧。優先=E2E上書き>通訳区間のrealMicLabel>既定入力>実マイク先頭)で行い、既定入力の変更・デバイス構成変化は`MicSessionController`のデバイス監視(`config.micCapture.deviceWatchMs`=2秒周期)が検知して取込を張り替える。v2のrenderer再調停(devicechange+ブートレース対策)はrenderer取込ごと撤去し、監視周期のポーリングが後継。'default'疑似IDの穴はCoreAudio一覧に疑似デバイスが無いためクラスごと消滅。**v4(T115)**: live開始(S8-10)の取込元解決と復元フォールバック(S7-14)も`resolveCaptureDeviceName`とその物理候補述語を共有し、仮想マイク・非物理入力(Teams Audio等)・deadNamesの除外規則を3経路で一致させる | `micResolve.test.ts`+`micResolveLive.test.ts`+`micSession.test.ts`(S7-7追従)+V9 |
| S7-10(v5) | 通常マイク取込セッションは常に1本だけ(v4「多重getUserMedia禁止」のネイティブ版=S33-4a)。mainの`micFeed:mic`が単一の取込を所有し、張り替えは必ず旧プロセスを畳んでから行う。live中は本セッションを停止し、VoiceAgent(S17)だけが実マイクを所有する。旧v3の「liveミックスとMediaStream共有」は原声ミックス撤廃(S8-7/R19v4)と3エージェント分離(S17)により廃止 | `micRouting.test.ts`+`micSession.test.ts`+`micFeed.test.ts`(再start時の旧プロセス破棄)+実機 |
| S7-11(v2) | (製品機能・退行の即時可視化)Listen中、meチャンネルへ届くマイクフレームが実質無音(int16 RMS<120)のまま15秒続いたら「マイクから音声が届いていません」を通知する(マイクミュート・入力設定ミス・経路退行の検知。Listen開始でリセット)。**v2(S40-1)**: 検知は**無音窓ごとに再評価**し、音が戻ったら「✓ マイク音声が回復しました」で打ち消す。旧v1の「一度だけ発火」は、警告が実態から遅れて画面に残り続け、復帰も分からなかった | `micRouting.test.ts` |
| S7-12 | (パッケージ版の実地: マイク取込が全無音)macOSのマイク権限(TCC)を起動時・Listen開始時・同時通訳開始時に確認する: 未決定なら`askForMediaAccess`でOSプロンプトを表示、拒否済みならシステム設定の手順を通知する。開発時はdev用Electronの既得権限で動くため欠落が露見しない。S33-4a後: 取込はネイティブヘルパー(audio-feed。親アプリのTCC権限で動く=VoiceAgentと同様)になり、旧「Chromiumが権限なしで無音フレームを返す」穴は取込からは消滅(権限確認・プロンプトは維持) | 実機(パッケージ版E2E) |
| S6-9改2 | (S57-1で改訂)システム出力tap aggregateは物理既定出力へ固定しないため、既定出力listener/exit 3追従を持たない。helperの不意の死は親が1秒後に自動再起動する。暴走ループ(6回/分超)は**打ち切らず30秒cadenceの低頻度再起動へ移行**し、各launchの最初のPCM後60秒の安定稼働で通常cadenceへ復帰・通知は状態遷移時のみ | `systemTapResilience.test.ts`+S57-1実機 |
| S7-16(改) | (V9/V3パッケージ検証で発見: 起動→即開始でマイク取込とBH16送出がセッション中ずっと無音固着)音声デバイス解決は**すべて再試行つき**にする。**改(S33-4a)**: 取込側(旧a=列挙probe再試行 / 旧b=startCapture再試行)は`MicSessionController`へ移設——未解決・取得失敗は監視周期(2秒)で自動再試行(通知は一度だけ)、ヘルパー異常終了は1秒後に再解決つき再起動(上限6回/分)。(c)**改2(S33-4b)**: 再生のsink(仮想マイク)未解決はmainの`SpeakPlayback`がストリーム区間存命中1秒間隔で再解決を試み、成功時に途中から経路を確立する(chunkは保留→確立時にflush。旧rendererのミュート+retrySinkを置換)。プレイヤー異常終了も再解決つきで張り替える。E2E(V9/V3)は意図的に起動直後へlisten-start/tapを打ち、この自己回復を回帰検証する | `micSession.test.ts`(S7-16再試行・再起動上限)+`speakPlayback.test.ts`(sink再解決・異常終了の張り替え)+V9/V3(パッケージ版) |
| S7-19(v4) | 逐次・Listen(me)のマイク取込は**main所有のaudio-feed(AUHAL raw素通し)48kHz/50msフレーム**とし、main入口の`downsample48to24`/`downsample48to16`+STT_LANE_GAINを使う(v3のrenderer AudioContext取込をS33-4aでネイティブへ移設。**形式・分配・ゲインは不変**でChromium/IPCを通らなくなっただけ)。**live音声通訳は例外**で、S17のVoiceAgent(24kHz/480サンプル)。**EC既定はraw**(CORE-0b: 旧rendererの既定=EC/NS/AGC全falseを実装から特定して踏襲。前提コメントは`config.micCapture`)。`JIDO_CAPTURE_EC=1`はVPIO(S28-1と同じ音響AEC。AGCはヘルパー側OFF)へマップし、T80①のA/Bはraw vs VPIOの比較になる。`OpenAI-Safety-Identifier: jido-tsuyaku-local`はRealtime WSで維持する | `sendside.test.ts`+`realtimeSpeech.test.ts`+`voiceAgent.test.ts`+`micFeed.test.ts`(48k/2400引数・VPIOフラグ)+V3/V9 |
| S8-16(v9) | **InputGate(EpiAgent方式)**: live realtimeのゲートはS17-1の`audio-feed`内で、RMS≥閾値 or peak≥閾値×4なら700ms開放し、閉時も同尺ゼロを送って時間軸を維持する。既定threshold=0(無効)。`shared/inputGate.ts`と`config.speak.live.inputGate`は参照元として残すが、mainのliveレーンには配線しない | `sendside.test.ts`+S17-1実機 |
| S7-15(v2) | (V9パッケージ検証で発見)AppStatusのrenderer同期は**push購読+初期pull**の二段構え: M2R.STATUSのpushだけでは、renderer購読確立前にmainがannounceした状態(例: 先行するlisten-start)を永久に取り逃がす。rendererは購読確立直後に`STATUS_GET`(R2M)で現在状態をpullする。did-finish-load→announce()は継続(通常経路の即時性)。S33-4a後: マイク取込はrenderer状態に依存しなくなったが、表示状態(listening・デバイス表示等)の取り逃がし防止として本仕様は残る。**v2(T124)**: 同じ二段構えをSPEAK_STATE/LIVE_MINUTESにも適用(`SPEAK_STATE_GET`/`LIVE_MINUTES_GET`)。push/pullは同一受信処理を通し(listening遷移判定=S43-5を含む)、通常pushを先に受けた後の遅いpullは破棄する(再読込直後の字幕全消去・SpeakBar巻き戻りの根治) | V9(パッケージ版)+実機+`rendererResync.test.tsx`+`rendererResyncIpc.test.ts` |
| S7-15a | 本体と字幕ウィンドウの発言復元は共通の`connectTranscript`と`TranscriptState`を通す。イベント購読後に現在の発言をpullし、読込中の訂正・削除・翻訳を再適用する。reset済み・破棄済みの読込は反映しない。読込中の変更は1,024件まで保持し、無効化時の再読込は1回まで。読込失敗は診断warnへ出し、ライブ購読を継続する。ウィンドウの復元・破棄はキャプチャを開始・停止しない | `experienceHydration.test.ts`・`experienceConnection.test.ts`・`experienceApp.test.tsx`・`experienceCaption.test.tsx` |
| S7-14(改) | (実地: Shokz電源OFF後に内蔵マイクへ移らずミックス/STTが無音固着)マイクデバイス消失への自動追従: (a)**改(S33-4a)**: 旧rendererの`ended`トラック検査の後継は、`MicSessionController`のデバイス監視(解決先が変われば張り替え。消失デバイスは一覧から消え解決が実在マイクへ倒れる)+S7-18の無音検知+ヘルパー異常終了時の再解決つき再起動 (b)mainの通訳モード復元(`planInterpreterOff`)は、復元先デバイスが消えていて既定入力がBH16のままの場合、実在する実マイクへフォールバックする(ユーザーが手動変更済みなら触らない)。無音の仮想マイクに固着する経路を残さない | `audioPlan.test.ts`+`micSession.test.ts`(監視追従・異常終了再起動)+実機 |
| S7-13(retired) | (旧: rendererのAudioWorklet読み込みは絶対パス禁止=パッケージ版file://で404→再生が無言で始まらない)**S33-4bでrendererのAudioWorkletが全廃**(取込=4a、再生=4b)され、対象が消滅したためretire。教訓の一般形「パッケージ固有バグはdev起動のE2Eでは検出不能」は生きており、V9はパッケージ版バイナリに対しても実行できる(`test:e2e:mic -- <gain> /Applications/自動通訳くん.app`) | V9(パッケージ版)+V3(パッケージ版=ネイティブ再生の実音声閉ループ) |
| S7-8(v4) | (R10)自分ch(マイク)取込停止の強制復帰上限はフェーズ別(`forceResumeLimitMs`): recordingは正当な長時間録音を誤復帰させない長め、translating/speakingは30s。強制復帰後も新しいフェーズ遷移でゲートは再度働き、Listenのstart/stopで前セッションの停止タイムスタンプを引きずらない。相手chはS4-2 v3で停止自体が存在しない。remote STT自動復帰はS1-12(v4)の連続5回+60秒cadence、自分chのhealth recoveryは1s→30s上限の継続復帰とし、所有者を混ぜない。**v4(T120)**: 停止クロックはフェーズ遷移ごとに遷移時刻へ再計測し、**現在フェーズの滞在時間だけ**で上限を判定する(v3は録音開始からの累計を現在フェーズの30s上限に当てて通常運転で誤発火)。強制復帰はListenミラーの独断復旧にせず、`onForceResume`経由でSpeakControllerのcancelを要求し、状態機械・マイク経路・既定入力復元をidle遷移へ同期する | `listenGate.test.ts`+`startWithoutTranslation.test.ts`+`micRouting.test.ts` |
| S7-17(v2) | (R21)相手ch(タップ)にも無音検知を配線する: Listen中、タップフレームが実質無音(int16 RMS<120)のまま**60秒**(`config.captureHealth.remoteSilentWindowMs`)続いたら「会議音声が届いていません(タップ経路を確認)」を通知し、音が戻ったら「✓ 会議音声が回復しました」で打ち消す。**v2(S40-1)**: 窓を15秒から60秒へ延ばした理由(CORE-0b)=**会議の自然な沈黙は相手chの正当なデジタル無音**であり、15秒では誰も話していないだけで誤警告が出て、一度発火すると会議終了まで画面に残った(実地2026-08-20)。警告は無音区間につき1回で、回復後の再発は改めて出す | `micRouting.test.ts`+`captureHealth.test.ts` |
| S7-18(v2) | (実地 2026-08-07: BT(HFP)マイクを会議アプリが占有中、当アプリの並行キャプチャがデジタル無音になりme書き起こし全滅+S7-11警告)**死んだマイクの自動フェイルオーバー**。**v2(S33-4a)**: mainの取込セッションが受信フレームのRMSを監視し、**デジタル無音(RMS<5)が10秒**続いたデバイスを「死んでいる」と判定して除外リストへ入れ、次の実マイク(内蔵等)へ自動で再解決・再キャプチャする。閾値はS7-11の警告(120)より大幅に厳しく、「ユーザーが黙っているだけ」(VPIO下でも床ノイズは残る)での誤切替を防ぐ。全候補が死んだら除外を無視して既定解決に留まる(ループ禁止)。除外はデバイス構成変化(旧devicechange相当=監視周期で検知)・Listen停止でリセット。E2E上書き(V9ループバック=再生前の無音が正当)には適用しない。**v3(S40-1)**: 無音窓が来る限り**必ず張り替えを試み続ける**。旧v2は「まだ死亡登録していないデバイスのときだけ切替」だったため、全候補が死亡登録された後(=除外を無視して既定へ戻った状態)は判定が偽になり、**無音のまま通知も再試行もしない固着**になった(実地2026-08-20: 15分間ゼロサンプル・切替なし・警告なし)。2窓目以降=デバイス切替でも直らない=アプリ側(権限・音声機構)の疑いとして、OSのマイク許可状態を添えた案内を60秒間隔で出し、マイク設定画面への導線を1起動1回開く。音が戻れば死亡登録を解いて回復を通知する(許可後にアプリ再起動を要らなくする)。旧v1の「'default'疑似IDのdeviceId判定」はCoreAudio一覧に疑似デバイスが無いため問いごと消滅(v1の実バグ記録はgit履歴) | `micResolve.test.ts`(S7-18)+`micSession.test.ts`(無音10秒で切替・有声混在で不切替・E2E不適用)+実機(実通話でfinal 0→36件の復活を確認) |

### S8. リアルタイム通訳レーン(gpt-realtime-translate)
参考実装: 先行MVP(実マイク→Realtime Translation→仮想マイクの実証)。
通訳モードの多段パイプライン(whisper→LLM→TTS)を、キーがある場合は音声→音声の単一ストリームに置換する。

| ID | 仕様 | 検証 |
|---|---|---|
| S8-1 | OpenAIキー設定時、通訳モードは `gpt-realtime-translate`(WS `/v1/realtime/translations`)の音声→音声ストリーミングで動く。入力言語は自動判定、出力言語は会議言語。フレーズごとに順次AI音声が相手へ届く。キー未設定時は従来のローカル段階パイプラインへフォールバック | `realtimeSpeech.test.ts`(レーン選択) |
| S8-2(v2) | マイクは**48kHz取込**(`audio-feed` 48k/50ms=S7-19)を**main入口で整数比ダウンサンプル**し、24k(`downsample48to24`)をそのままRealtimeへ直送する(20ms=480サンプル単位に再チャンク。gain補償は16k STTレーンのみ=`STT_LANE_GAIN`)。旧v1の「16kHz取込→24kHzへ線形補間アップサンプル」は帯域8kHz+補間歪みを翻訳モデルへ食わせる品質劣化源のため全廃した(S7-19)。`resample16to24`はE2E注入(16k固定資産)とクラウドSTT(S32-1)の互換経路としてのみ残る。受信音声は24kHz PCM16 | `realtimeSpeech.test.ts`+`micFeed.test.ts`(48k/2400引数) |
| S8-3 | サーバイベント(output_audio.delta / input_transcript.delta / output_transcript.delta / error)を頑健にパースする(未知タイプ・壊れたJSONはnull) | `realtimeSpeech.test.ts` |
| S8-17(改) | **再生リングのギャップ境界デクリック**(NinjaMicスレッドの実地イシュー「AI音声がたまに劣化」対策): フレーズ途中のギャップは境界を3msフェード(枯渇開始=末尾ランプダウン、復帰・rebuffer明け=先頭ランプアップ)で受け、S8-14 v4の「途切れは短く頻繁に」方針を**遅延を増やさず**可聴上無害化する。underruns/rebuffers計数・プリロール値は不変。**改(S33-4b)**: 実装はネイティブ再生ヘルパー`audio-play --stream`(Swift)のリングへ移植。旧(1)の「チャンク境界の連続位相リサンプル」は、リサンプル自体がAVAudioEngineのコンバータ(ステートフル)へ移ったため問いごと消滅(旧TSミラーテスト`speakStreamRing.test.ts`はリング実装ごとretire。残る性質=実音声の無劣化はV3の実信号RMSとV8のunderrun計数が守る) | V3(実音声RMS)+V8(underrun/rebuffer計数)+実機 |
| S8-4改3 | **(S33-4b)受信音声(24kHz PCM16)はmain所有のネイティブ再生**`SpeakPlayback`(`speak/playback.ts`)→`audio-play --stream`(S6-1で解決した仮想マイクへ出力デバイス束縛、AVAudioEngineがデバイスレートへ変換)で再生する。リング容量とプリロール(現行値はS8-14)はヘルパー内(入力レート基準)。開始後のアンダーランは無音で埋め、graceful end(stdin EOF)はプリロール未満でも残量をドレイン、abort(SIGTERM)は即停止する。セッションclose後の遅延イベントとend直後500msの遅延チャンクは破棄し(`shouldAcceptSpeakChunk`)、孤児プレイヤーを作らない。**通訳音声の出力先は仮想マイクのみ**: 不在/解決失敗時はプレイヤーを一切起動しない=既定出力(スピーカー)へのフォールバック経路が構造的に存在せず(AP-05のクラス根絶)、`routed=false`の再生位置イベントで⚠表示。sink解決中・背圧中に受付済みのchunkは保留し、graceful endは全保留chunkを順にflushしてからEOFにする。drain待ち中は500msを超えても遅着chunkを拒否し、abort/異常終了の旧通知を次世代へ持ち込まない。チャンク投入の結果は`{accepted, routedToMeeting}`に分離し、**破棄チャンク(end直後の遅延到着)を経路NG扱いしない**(「⚠︎相手に未送出」誤警告の対策)。旧rendererの「ミュートworkletで消費」「getUserMediaラベル解放」はrenderer再生の撤去で問いごと消滅 | `speakPlayback.test.ts`+`pcmPlayer.test.ts`+V3/V8+実機 |
| S8-14(v4改) | 再生リングのプリロールは**EpiAgent準拠の固定300ms**(初回・フレーズ間とも。適応拡大なし)。v3の適応再プリロール(400→1600ms)は枯渇のたびに待ちを増幅し、simulのTTS片ギャップ(実測300〜700ms×18/38s)を体感2秒級に悪化させた。「途切れは短く頻繁に」へ倒す(EpiAgentの実績値)。underruns/rebuffersカウンタと流量報告(S14)は維持。**改(S33-4b)**: 実装は`audio-play --stream`へ移植(値は`micRouting.ts`の定数を引数で渡す)。v4でmax==baseに固定され数学的に不活性だったescalate残骸(REPREROLL_MAX/ESCALATE_WINDOW定数とworkletの倍化ロジック)は撤去。適応拡大を再導入する場合はaudio-play側へescalate窓ごと移植すること(CORE-0b) | `pcmPlayer.test.ts`(引数)+V8(underrun計数)+実地 |
| S8-5(v4) | 終了タップで入力送信を停止し、残出力のドレイン(イベント途絶800ms、最大5s)後もidleへは戻らず、**ネイティブ再生の排水完了(audio-playのdrained通知)をmainが直接検知してからidle復帰**する(v3の「rendererの再生完了通知待ち」をS33-4bで置換。意味論は同一)。音声チャンクを1つも送っていない場合とabort/cancel時は即idle。ドレイン待ち中のヘルパー異常終了でも完了を届けspeakingに固着させない(R10)。**speakingウォッチドッグは「受信済み音声の実尺+余裕」で張り直す**(phaseTimeoutMs v2: capなし)。旧30s固定capは30秒超の訳を再生途中で切断した(実地 2026-08-07: 70秒録音→30.4秒の訳が30秒で切断+タイムアウト誤報)。入力/出力transcriptは「me: 原文+訳」としてログ・議事録に記録(S3-7/S7-5) | `speakMachine.test.ts`+`watchdog.test.ts`+`speakSession.test.ts`(排水→idle)+`speakPlayback.test.ts`(異常終了時の完了)+実機 |
| S8-6(v2) | **translationsエンドポイントへinstructionsを送ることは禁止**。実測(2026-08): unknown_parameterで拒否され**session.update全体(言語設定含む)が無効化**される上、音声送信後の更新再送がin-flight応答を汚し、以後の出力音声が合成無音(ゼロPCM)になる=逐次通訳が毎回無音になった根本原因(V3で機械検証)。文脈注入(会議ブリーフ・要約・直近発言の600トークン圧縮=buildContext)は**テキスト翻訳レーン(LLM)のみ**で使う。v1の「拒否時デグレード再送」設計は撤廃 | `contextInjection.test.ts`+V3 |
| S8-12 | (R10)Speakの失敗経路は握りつぶさない: 録音開始の失敗(whisper-server不在等)・録音中のSTTエラーは通知してidleへ復帰し既定入力を復元する。TTS結果が空WAVの場合もspeakingに固着せず即idleへ戻る | `speakRecovery.test.ts` |
| S8-13 | (R10)startRecordingの非同期開始待ち中にliveが確定した場合、録音レーンはliveセッションを上書きしない。controllerが最初のawait前に開始要求を受理し、準備中の取消・後続開始は同じsignalを失効させる。古いready・route・STT closeの完了が次の開始や入力を変更しない。直接発話も同じ準備経路を通る。逆方向はS8-10 v3のbarge-in | `speakRecovery.test.ts` |
| S8-6(v2) | live中は会話の進行に応じて圧縮文脈を`contextRefreshMs`(既定15s)ごとに再生成し、内容が変化した場合のみ`session.update`で再注入する(R12/R14。開始時1回だけの注入では長い会議で文脈が陳腐化する) | `speakRecovery.test.ts` |
| S8-15改 | **通訳AI音声の声設定は廃止**(2026-08-09 ユーザー判断の設定画面整理)。translationsエンドポイントはvoice指定を一切受け付けない(2026-08-08 実APIプローブ: 3形状すべてunknown_parameterで拒否=「update全体無効化」を誘発するため、realtimeレーンには絶対に送らない)。simulエンジンのTTS話者は`config.speak.simul.tts.voice`固定。同時に`ttsProvider`設定も廃止し、TTSはOpenAIキー有無で自動選択(逐次通訳のローカル縮退用) | 実APIプローブ+V3回帰 |
| S8-9 | (R7 v2)逐次通訳のRealtimeレーンは、`recording`中に受信した翻訳音声チャンクを**mainでバッファし送出しない**。確定タップで`speaking`へ遷移した後にバッファを順次送出し、以後の受信分は即時送出する。cancel・barge-in・ウォッチドッグ復帰ではバッファを破棄する。ローカルレーンは従来どおり(確定後に翻訳→TTS) | `micRouting.test.ts`(純ロジック)+実機 |
| S8-10(v4) | (R19 v4)**ライブ通訳セッション**: ヘッダーの「同時通訳」トグル(Listen中のみ有効・IPC `SPEAK_LIVE`)で会話中の任意タイミングに切り替える。逐次実行中のONはbarge-in中断し、ON中は`live`(LISTEN_STOP・quit・トグルOFFで終了)。既定入力→BH16切替前に実マイク名を解決し、S17のVoiceAgentがそのデバイスを直接取込してRealtime/simulへ送る。rendererフレームはlive音声通訳で消費しない。受信翻訳音声は即時再生、`live`にフェーズタイムアウトなし。Realtime WSは2秒間隔再接続・3連続失敗でidle復帰、S11-3言語切替とsimul分岐を維持。live中のPTT操作は無視する。開始準備と明示OFFもcontrollerの取消signalに束縛し、旧OFFの録音writer closeが遅着しても次の録音をidleへ戻さない | `micRouting.test.ts`+`watchdog.test.ts`+`voiceAgent.test.ts`+V12(W4) |

### S15. 再生位置・ハイライト
| ID | 仕様 | 検証 |
|---|---|---|
| S15-1(改) | **再生位置トラッキング(S33-4b)**: ネイティブ再生ヘルパー(`audio-play --stream`)が実際に出力した非パディングフレーム累計(入力レート基準)を250ms周期でstderrへ`position`報告し、mainの`SpeakPlayback`が`SPEAK_PLAYBACK_POSITION`(playedBytes=frames*2 / playing / routed / generation)として**表示イベント**をrendererへ送る。位置はプレイヤー世代相対(新プレイヤーでリセット。rendererはgeneration変化で整合)。旧worklet position報告+`getWorkletAudioStats`ポーリング+レート換算(`playedInputBytes`)は撤去(ヘルパーが入力レートで直接数えるため換算が不要) | `pcmPlayer.test.ts`(position配線)+`speakPlayback.test.ts`(playedBytes換算)+実機 |
| S15-2(改) | (R22-3)**文/フレーズ単位の再生位置ハイライト**: mainは逐次通訳の出力transcriptを`takeCompleteSentences`(CJK句点は即区切り・ラテンピリオドは直後空白のみ=R23言語非依存)で文に切り、文末時点の受信音声バイト数(**ストリーム相対**)をマーカー(`SPEAK_AUDIO_MARKER`)として送る。rendererは`SPEAK_PLAYBACK_POSITION`のplayedBytesと各マーカーの`endByteOffset`の比較で「いま再生中の文」を解決し(改: S33-4bで旧workletポーリングを再生位置イベント受信へ置換)、SpeakBarで済(淡)/再生中(強調)/未再生を色分けする。精度±1秒程度(transcriptと音声のdeltaは厳密同期ではない)。マーカーはidle/recordingへの遷移で破棄 | `playbackPosition.test.ts`+実機 |

### S16. liveエンジン境界とSimulEngine
liveの通訳エンジンは2系: **realtime**=`RealtimeTranslateSession`をspeak/live.tsが直接生成
(rtスロット共有+24kHz直送)/ **simul**=`LiveInterpreterSession` interface(pipeline/simul/types.ts)
越しのSimulSession(入口=`createSimulInterpreter`。realtime側を境界へ包む旧RealtimeLaneAdapterは
未配線のまま死蔵だったため2026-08-18撤去=[AP-24](ANTIPATTERNS.md#ap-24))。
既定は `config.speak.liveEngine='auto'`。**Boost(cloud活性)ではrealtime、端末内では同時通訳を提供しない**(S20-4/S30-6)。simulはlocalMode時の`JIDO_LIVE_ENGINE`逃がし弁として残る(履歴: 2026-08-07時点は「キー無しならsimul」)
(ベンチ実測 2026-08-07: simul合計≈4.2s(whisper 351ms+LLM first token 1.4s+OpenAI TTS TTFA 1.9s)
vs realtime≈2-4s。CARTESIA_API_KEY設定時はsimulのTTS段が~0.2sになり競合する)。

| ID | 仕様 | 検証 |
|---|---|---|
| S16-1 | (INV-1)**commitPolicy**: whisper partial列からlocal agreement-N+末尾ガード+`Intl.Segmenter`語境界スナップ(R23: locale非固定)で単調なコミット済みソースを作る。committedは絶対に縮まず、finalとの乖離はreconcileAppend(committed絶対視+増分append)。maxHoldMs滞留で境界まで強制コミット | `simulCommit.test.ts`(プロパティ100ケース: 単調伸長+Δ連結=committed) |
| S16-2 | (INV-2)**guardAppend**: LLM出力のecho除去(dst末尾との最長重複trim)+確定訳の書き換え検出でflightをabort。コミット済み訳はプロンプト頼みでなく機械的に不変 | `appendOnly.test.ts`(プロパティ: dstのprefix単調性) |
| S16-3(v2) | **chunkForTts**: 文末即emit/句読点はminChars以上/maxWaitMs強制emit。保存則(emit+rest連結=入力)。**v2(T117)**: 文末記号の正は`shared/sentenceEnd.ts`の単一定義(`。．.!?！？`)で、IncrementalTranslatorのdst昇格・contextDigestと共有する(旧実装はsimul系2箇所で全角！？が欠落し、全角終端の訳が次の句点まで昇格遅延) | `sentenceChunk.test.ts`+`sentenceEnd.test.ts` |
| S16-4 | **エンジン選択と縮退**: `resolveLiveEngine`(auto=キー有無で解決)、`startLive(engineOverride?)`とデバッグAPI `POST /speak/live {on, engine?}`・`GET /state.liveEngine` でエンジン別実行可。simulのfatal(LLM/TTS/STT連続3失敗)は**片道でrealtimeへ縮退**(キー無しは通常の連続失敗→idle)。simulはSilenceGate不要(素通し。区切りはcommitPolicy+whisper VAD)、文脈updateContextは次リクエストへ実際に反映(realtimeはS8-6v2でno-op) | `debugServer.test.ts`+実装(speak/live.ts) |
| S16-5(v3) | (INV-3)**IncrementalTranslator**: flight直列化・実行中の新コミットはdirtyで完了後1回だけ追走・finalize時は末尾まで完走・abort後の再開。**systemは固定規則のみ(完全静的=prompt caching最大化)、可変のcontextはuser側`<context>`ブロック**(v3 2026-08-11: Apple FMがinstructions内の日英混在用語集で`unsupportedLanguageOrLocale`を返しlocal liveが全滅する実測への対処。E2E offlineで決定的再現→解消を確認)。小型FMのタグ漏れ対策に出力へ`stripTagJunk`(タグ形のみ除去、不等号は保持)を通してから昇格判定する | `incrementalTranslator.test.ts` |
| S16-6 | **StreamingTtsProvider**: 文単位continuation合成のinterface。`openaiStream`(直列キュー+WAVパース+24kHzリサンプル)と`cartesia`(Sonic WS contexts。best-effort実装、失敗はonError→上位縮退。`CARTESIA_API_KEY`設定時だけsimul経路で選択される任意経路。UI/設定からは撤去済み、実キーでの検証は未実施)。flushは入力確定であり完了ではない。schedulerはonDoneまで同じstreamを保持して発話順に進み、cancelで合成中・待機中をともに失効する。transport切断やprotocol errorも終端通知を完結させ、次発話を待たせ続けない。SDK型はファイル内に閉じる (2026-08-08改: Cartesiaキーの設定UI/保存/環境変数マッピングは削除=ユーザー判断でOpenAI一本化。simulのTTSはOpenAI gpt-4o-mini-ttsで動作。CartesiaStreamTts実装はコードとして残置し、手動env CARTESIA_API_TOKEN...ではなく再配線が必要)| `providerLifetimeAudit.test.ts`+`cartesiaErrorOwnershipReview.test.ts`。`openaiStream`はベンチ実測/`cartesia`は実キーでのスモーク待ち |
| S16-7 | (実地2026-08-11で発見)**非fatalエラーでliveセッションを破棄しない**: simulレーンの単発失敗(guardAppend abort・LLM/TTS/STTの一時エラー)はSimulSession配下が自己回復する(S16-5のdirty追走・InferenceSchedulerの継続)ため、live.tsは**fatal(連続3失敗)のときだけ**破棄・縮退する。旧実装は非fatalでもセッション+VoiceAgent(=マイク供給)を破棄→2秒reconnectし、その間の発話が全損してS-Tのsourceコミットが数秒分まるごと欠落した(オフライン再現: `tsx scripts/simul-replay.ts <dbg-mic wav> [--teardown-at s --gap s]`=同一音声でテキスト層は無欠落、teardown模擬でのみ実測と同型の欠落)。あわせてfatal破棄・realtime再接続の**セッション境界では`transcriptAgent.flush()`(force)がペアリング状態(recentFinal/lastFinal)も畳む**: 残すと次セッション最初のspoken(別発話の訳)が3秒投機ペアリング(S17-5)・訳出バックログ(S17-9)経由で旧セグメントへ追記され「訳が1つずれる」誤対応になる。例外: **STT起動失敗はterminal**(セッションが二度と確立しない)としてSourceTrackerがqueueを畳み、SimulSessionが1回目から即fatalを上げる(非fatal継続だとliveが「無音の生存」で固まるため) | `liveSimulRecovery.test.ts`+`simulSessionErrors.test.ts` |

### S17. 3エージェント分離
設計の経緯は[archive/DESIGN-THREE-AGENTS-V9.md](archive/DESIGN-THREE-AGENTS-V9.md)(役割終了)。現行の正は本書とし、
EpiAgent `TranslationRouter` / `StreamingResampler` の音声送信経路を忠実に移植する。

| ID | 仕様 | 検証 |
|---|---|---|
| S17-7 | (V11で発見)live中はme取込停止で音声クロックが凍結するため、live離脱後の最初のme確定が直前発話と「2秒以内」に見えてR17結合され、live跨ぎで発話が誤結合する。live→他フェーズ遷移でmeトラックの結合連続性(lastFinal)を切る | `test:e2e` V11 |
| S17-8 | (実地2026-08-08で発見)live中のme取込停止は設計上の常態(me記録=S-Tのtranscript購読、S7-4改3)なので、R10の取込停止強制復帰(30s)の対象外とする(`forceResumeLimitMs('live')`=∞)。強制復帰させるとlisten内部フェーズがidleへ戻り、既定入力=BH16のミックス(AI訳含む)をme-whisperが書き起こしてログを汚染する。liveの生存監視はspeak側(3連続失敗idle・VoiceAgent再起動)が担う | `watchdog.test.ts` |
| S17-9 | (実地2026-08-08で発見)長時間の連続発話では訳出が遅延蓄積し、発話終了後もspokenデルタだけが数分間流れ続ける(実測: source停止後+160秒)。source無しのactiveがflushされると旧実装はspokenをsourceへ昇格し「meが相手言語で話した」扱いのセグメントを量産した。対策: spoken-onlyのfinalはセッション最後のfinal(`lastFinal`、時間窓なし)へ同一IDで「訳の続き」としてマージし、昇格は先行finalが皆無の場合のみ許す。あわせてS-T由来meセグメントの表示時刻を「前セグメント連鎖(全行00:00化)」からListen開始基準の経過実時間へ変更。**v2(実地2026-08-10)**: 直前final訳の焼き直しバックログ(n-gram containment ≥ `config.speak.spokenBacklogDupThreshold`)は「訳の続き」ではないため追記せず破棄する(エコー由来の再訳が同一finalの訳へ約7回連結増殖した実地対策) | `transcriptAgent.test.ts` |
| S17-1 | **`audio-feed`ネイティブ取込**: `scripts/audio-feed.swift`は名前の部分一致で指定した入力デバイスをCoreAudio HALからfloat32 monoで直接取り込み、既定入力・既定出力を変更しない。デバイスのネイティブレートを入力レートとして、`inputGain`適用後にEpiAgentと同じ`sourcePosition`+`carry`保持の線形`StreamingResampler`で24kHzへ変換する。任意の`inputGate`はRMSが閾値以上またはpeakが閾値×4以上なら700ms開放し、閉時も同尺のゼロを出して時間軸を維持する。PCM16 little-endianへ変換し、480サンプル単位で蓄積分を即時stdoutへ送る。起動結果はstderrへ1行JSONで通知し、SIGTERMまたはstdin EOFで即終了する | `swiftc -O scripts/audio-feed.swift -o vendor/bin/audio-feed`+`vendor/bin/audio-feed "$JIDO_VIRTUAL_MIC" \| head -c 9600 \| `scripts/experiments/gate-timeaxis-smoke.ts`(**CORE-2の時間軸維持**: ゲート閉でも同尺のゼロが出続けること。変異注入=閉時にフレームを捨てる実装で0バイトになり失敗することを確認済み)+実機スモーク(`audio-feed \| head -c 9600 \| wc -c`=導通。9600B=480サンプル×10チャンク)+`streamingResampler.test.ts`(**carry保持**: 本番クラスを`audio-feed.swift`から抽出してswiftcで組み、48k/44.1k/96k→24k・44.1k→48kの440Hz純音を不規則チャンク`[480,333,1024,7,2000]`と`[1,2,3,5,480]`で流し、single-shotとsample一致(maxAbsDiff=0または1ulp=5.96e-8)・境界stepが入力傾き以下・出力長±1を検証。変異注入=carry破棄で8/8失敗、sourcePositionリセットで長さ24〜321サンプルずれ失敗を確認済み。swiftc不在はskip) |
| S17-2 | **`VoiceAgent`**: live開始時に切替前に解決した実マイク名を指定して`audio-feed`をspawnし、stdoutの断片をBuffer結合して必ず480サンプル(960 byte)境界へ再構成してからRealtimeセッションの`sendAudio24`へ素通しする。停止はhelperへのSIGTERMとセッションcloseを行い、二重stopを安全なno-opとする。helperの異常終了(exit≠0)は`onError`へ通知し、1秒後に自動再起動する(最大6回/分)。既存の受信音声→renderer再生、3連続失敗時idle、S11-3言語切替、simulエンジン分岐は維持する。`micFramesIn`/`gateFramesOut`はVoiceAgentが送った480サンプルチャンク数を計上する | `voiceAgent.test.ts`(stdout断片化・480境界再結合)+typecheck+V3 |
| S17-3 | **旧live送信機構の撤廃**: S8-17(起動時`preLiveBuf`/`liveStarting`/追い付き投入)を廃止し、live送信のフェーズ開閉をなくす。renderer→mainのマイクフレームはlive音声エージェントでは消費せず、`speak.pushAudio`のlive分岐とlive側`sendFrame`を削除する(recordingの逐次STT/Realtime分岐は維持)。main側InputGateは設定・純関数を参照実装として残すがliveレーンから外す。FlowMonitorのlive送信側`mic-stalled`/`gate-blocked`判定は無効化し、受信・再生側`playback-stalled`と流量カウンタ表示は維持する | unit+typecheck+V3。V8はW1/W2では期待失敗、W4でネイティブ経路のV12へ移行 |
| S17-4 | **session transcriptの保証**: translationsセッション更新で`audio.input.transcription={model:gpt-realtime-whisper}`を明示し、S-Tの生命線であるinput/output transcript deltaを常に配信させる。出力言語以外のセッション設定はS-Vの検証済み経路を変えない | `realtimeSpeech.test.ts`+実APIプローブ |
| S17-5 | **S-T(TranscriptAgent)**: LiveInterpreterのinput/output transcript deltaを購読し、到着ごとに同一IDのme partial segmentを`TRANSCRIPT`で即時更新する。source文末(`。`・`.`・`?`・`!`、全角感嘆符/疑問符も含む)または3秒のデルタ途絶でfinal化し、時間近接のspokenを実際の送出訳として同一セグメントへペアリング、ContextStore/議事録へ記録する。表示にデバウンスは入れない。逐次通訳の確定正規化も同じ純関数を使う | `transcriptAgent.test.ts`+`speakRecovery.test.ts`+`listenThread.test.ts` |
| S17-6 | **V12ネイティブE2E**: `JIDO_E2E=1`の場合だけ`JIDO_E2E_FEED_DEVICE`でVoiceAgent入力名を上書きできる。V8は`JIDO_VIRTUAL_MIC`または実機のS6-1候補順で仮想マイクを解決し、`audio-play`でフィクスチャWAVを同デバイスへ再生してS-V取込流量・翻訳音声バイト・S-T由来me final・idle復帰を判定する。通常製品起動ではこの環境変数を無視する | `speakRecovery.test.ts`+`npx tsx scripts/e2e/run.ts`(V8/V12) |

## D. 議事録・スレッド

### S5. 議事録
- S5-1(v2) 登録フォルダへ保存(初回選択→記憶)のみ。Inkdown連携は商用UI刷新(2026-08-10)で
  廃止(DESIGN-UI-COCKPIT-V2 §9.4)。ノート書き出しは`src/main/minutesFile.ts`(`minutesFile.test.ts`)

### S35. 会議データ永続化 v2(会議フォルダ+追記専用イベントログ)

> **設計確定 2026-08-16**(ユーザー承認方針+DBレビュースレッド合議。相談記録はセッション
> 「データベース設計のレビュー」)。旧形式(S12: md描画のみ保存+S26-3逆パース)は
> **言語・id・endMs・秒未満精度を保存時に失う**ため置き換える。旧mdは読み取り専用の
> 過去資産として残し、S26-3パーサはその閲覧専用に格下げする。

| ID | 仕様 | 検証 |
|---|---|---|
| S35-1 | **会議ごとに1フォルダ** `userData/sessions/<stamp>/`。中身: `meeting.json`(formatVersion / **meetingId=UUID**(将来の同期キー。stamp=IDの弱点解消)/ stamp / t0WallMs / myLang / meetingLang)+ `segments.jsonl` + `audio.jsonl` + `audio/*.wav` + 派生描画(`transcript.md`・`minutes.md`)。新規会議はフォルダを排他的に確保し、同じ秒・時計後退でも既存会議や旧形式成果物を上書きしない。衝突時は既存stamp書式で次の空き値を採番し、全成果物が確保済みstampを共有する。実開始時刻t0WallMsは保持する。**削除=フォルダ削除**(物理削除。SQLite単一dbのfree page残留問題を構造的に回避) | `sessionLog.test.ts` + E2E V3実機(3言語fold往復) |
| S35-2 | **segments.jsonl=追記専用イベントログが唯一の真実**。1行= `{v, seq, at, kind, segment?}`。kind=`upsert`/`remove`/`meta`(将来枠)。**seqは会議内で明示的に単調増加**(行順に頼らない。truncate検知用)。同一segment idの修正(S1-13原文訂正/S19調停/S4-6送達補正)も**追記**し、読み込みは「同一idは最後が勝つ」で畳む=メモリ上のid上書きセマンティクスと1対1。S4-6の「流そうとした全文→実際に流れた内容」が履歴として監査可能になる。並行purgeでも末尾commit直前の最新audio.jsonlからseqと未purged pathを導出し、同期区間で一度だけ追記する | `meetingLog.test.ts` / `sessionLog.test.ts` |
| S35-3 | **時刻系の1本化**: セグメント・音声チャンクとも**会議相対ms(単調クロック由来)**で持ち、壁時計は`meeting.json`の`t0WallMs`だけに閉じる(NTPジャンプで音声オフセット参照がズレる事故の排除)。**me行(Speak発話)のstartMs/endMsは実尺**: 逐次発話は録音区間`[開始タップ, 確定タップ]`で確定・凍結(S4-6送達補正で伸びない)、live S-Tは実時間どおり | `sessionLog.test.ts` / `speakTiming.test.ts` |
| S35-4 | **audio.jsonl=音声チャンクのメタイベント**: `chunk-open`(path相対/channel=`remote`\|`mic`\|`ai`/startMs/sampleRate)→`chunk-close`(durationMs)。open行のみ=クラッシュ中断が検知可能(既存WAVヘッダpatch機構と整合)。**音声実体だけ削除して文字を残す**操作は`purged`イベント追記で表現(スキーマ変更なし)。発言→音声の参照は会議相対msからチャンクへのオフセット計算。**チャンク内は連続音声が前提**: チャンク内の**正方向累積ドリフト**(壁時計経過−書き込み済み音声尺)が`maxDriftMs`(config、既定500ms)を超えたら新チャンクへ切りstartMsを実時刻へ再アンカーする(WAVは受領フレームを詰めて書くため。単発の長い途絶に加え、**閾値未満の途絶の累積**=live AI音声の文間ポーズも同じクラス=DBレビュー指摘で片側累積判定へ。逆方向=liveバーストの先行供給は再生が連続排水する限り写像が正しいので切らない) | `audioLog.test.ts` / `sessionLog.test.ts` / `aiAudio.test.ts` / `recorder.test.ts` |
| S35-5 | **書き込みは非同期直列キュー**(会議ごと1本、`fs.appendFile`、群flush約1秒)。ホットパス(キャプチャ〜STT投入)からはキュー投入のみ(R21/D6。録音器v4と同じ作法)。電源断で失うのは最終約1秒のイベントのみで、途中行truncateは読み込み時に廃棄(旧writeFileSync全書き換えの全損クラスを構造的に持たない) | `sessionLog.test.ts` / `meetingLog.test.ts` |
| S35-6 | **前方互換の読み**: 未知フィールドは無視、未知kindはスキップ。`meeting.json`のformatVersionはフォルダ形式、各行の`v`はイベント形式のバージョン。「古いvを読める」のみ維持(新しいvを古いアプリで読めることは保証しない) | `meetingLog.test.ts` / `audioLog.test.ts` |
| S35-7 | **SQLiteは導入するなら派生インデックスのみ**(横断検索FTS5の実装時。`node:sqlite`=Electron 41同梱Node 24で追加依存ゼロを実測確認済み)。**真実として読まない・JSONLから全再構築可能・ホットパスに置かない**(更新は会議終了時orアイドル、WAL+会議終了時checkpoint)。user_version不一致=drop&rebuild(マイグレーション資産を持たない)。会議削除は「フォルダ削除+インデックス行削除、定期VACUUMまたは再構築」をセットで | 実装時に追加 |
| S35-8 | **(v2: S47で既定オフ化)** 録音する場合の構成は**3ch**(ユーザー決定 2026-08-16。常時録音は2026-08-24のS47で明示オプトインへ上書き): `remote`(相手=タップ)/`mic`(自分の生声)/`ai`(送出AI音声)。約6MB/分。誤訳検証(言ったこと⇔流れた音声の突き合わせ)まで音声で完結させる。**remote/micはListenが録音器を所有**(会議フォルダと同寿命=resetThreadで一緒に張り替わる。micはルーティングゲートの前=通訳モード中の生声も録る。掃除なし`maxTotalBytes=Infinity`で他chを消さない)。**aiはSpeakの送出2関数のミラー**(=S4-6の実送出内容と同基準): 逐次=**発話1件=1ファイル**`ai-<me-uNN>.wav`(id確定=beginDeliveryで一括書き出し。発話中クラッシュはその発話のai音声のみ失う意図した簡略化)、live=`ai-liveNN.wav`へ逐次書き(発話対応は会議相対msの重なり) | `recorder.test.ts` / `aiAudio.test.ts` + E2E V3実機 |
| S35-9 | **保持ポリシー**(ユーザー決定 2026-08-16): ①履歴一覧に会議ごとの音声サイズ表示(`HistoryEntry.audioBytes`+`formatAudioBytes`。🔒=保護印) ②「録音を削除(文字と議事録は残す)」=コンテキストメニュー。WAV実体を消しS35-4の`purged`を追記(手動=trashItemで可逆/再purgeは冪等) ③音声合計が上限(`AUDIO_RETENTION_MAX_TOTAL_BYTES`=8GB、config/UI共有)超過で**古い未保護の会議音声だけ**順に自動削除(会議停止後の非同期実行+ユーザー通知。unlink=不可逆)。対象は`purgeMeetingAudio`の実結果で成功/失敗を集約し、**WAV残存0の会議だけ**を削除成功件数として通知する。unlink失敗でWAVが残った会議は`purged`扱いにせず、履歴から再試行できることを通知する。文字起こし・翻訳・議事録はユーザーが会議を削除するまで保持する。**保護アノテーション付きの会議は絶対に選ばない**(保護だけで上限超過でも対象外。メニューの「自動削除から保護」=S35-2のmetaイベント`{audioProtected:true}`を会議終了後にseq継続で追記)。選定は純関数`selectAudioPrunableMeetings`(古い順・保護スキップ)。自動保持の候補snapshotを削除権限にせず、保護書込と各WAV削除を会議単位で直列化する。保護成功は発行済み削除の完了後に確定し、後続の自動削除は最新保護を確認する。明示的な手動削除は従来どおり保護に優先する | `retention.test.ts`+`retentionDisclosure.test.tsx`(純関数+実fs+設定/UI同一値、unlink部分失敗→残存→再試行、変異注入=保護スキップ殺し/文字削除/8GB driftの検出確認) |

> **補足**: 永続化するsegmentイベントは**確定(isFinal)のみ**(partialの逐次差し替えまで書くとログが10倍単位で膨れる。partialはクラッシュ時に失われてよい表示専用状態)。settings.json/history-meta.json/profile.jsonの非アトミック書き(同型クラス、DBレビュー指摘)は本体実装の中で共通アトミック書きユーティリティとして対処する。

**S35-8b 録音part identity**: 同一meetingのOFF→ONごとにmeeting所有のconsent epochを単調増加する。remote/mic/aiのWAV名はepochを含み(`remote-consentNN` / `mic-consentNN` / `ai-consentNN-*`)、再ONで旧WAVをtruncateしない。epochは`recording_enabled.consentEpoch`と実体名で照合可能。検証=`recordingOptIn.test.ts`。

### S12. 議事録の3階層保存
| ID | 仕様 | 検証 |
|---|---|---|
| S12-1 | Listen開始時に一度だけ生成した`meeting-YYYYMMDD-HHmmss`を共用し、停止時に`recordings/<stamp>.wav`(長時間時はpart分割)、確定発言があれば`transcripts/<stamp>.md`と`minutes/<stamp>.md`をuserDataへ自動保存する | `transcriptMarkdown.test.ts`+実機 |
| S12-2(v2) | transcriptは確定発言の時刻・話者・原文・翻訳を純関数でMarkdown化する。MinutesGeneratorによる議事録生成は停止をブロックしない非同期処理とし、詳細版は全生成項目に内部evidence IDを保持する。LLM未設定/生成失敗時も`生成失敗`注記のmdを保存する。自動命名・議事録生成結果は開始時の原本実体に属し、削除・同じpathでの置換後は保存しない。履歴削除は原本から先に削除し、非同期削除中に完了した派生物も各保存先の実行時確認で削除する | `transcriptMarkdown.test.ts`+`detailedMinutesGenerator.test.ts`+`historyArtifactOwnership.test.ts`+実機 |
| S12-4 | (実地2026-08-08の調査で発見)Listen中にアプリを終了(⌘Q/will-quit)しても、`listen.stop()`を終了シーケンスに含めて発言ログ・議事録を保存する(音声ルート復元より先)。従来は停止ボタンを押さず終了すると会議記録が丸ごと失われた(録音wavのみ連続書き込みで残存) | typecheck+実機 |
| S12-3(v2) | 手動の「詳細議事録」は常にS49-3の詳細パイプラインを使い、冒頭の「議事録」とその下の「文字起こし全文」の二部構成Markdownにまとめて登録フォルダへ保存し、保存完了後にFinderで対象ファイルを表示する。Inkdown連携は行わない | `transcriptMarkdown.test.ts`+`detailedMinutesGenerator.test.ts`+実機 |

### S13. スレッド初期化(R20)
| ID | 仕様 | 検証 |
|---|---|---|
| S13-1 | サイドバー左上の「新しい会議」ボタン(SVG=`ComposeIcon`)、またはヘッダー「…」メニューの「スレッド更新」で現在のスレッドを初期化する: rendererの発言ログ・LiveMinutesを空にし、mainの確定セグメント・ContextStore(ローリング文脈)・議事録バッファを破棄する。Listen中でも操作可能で、セッションstampを新規採番し、以後の自動保存(S12)・文脈注入(S8-6)は初期化後の内容だけを使う。誤操作防止に確認ダイアログを挟む | `listenThread.test.ts`+`contextStore.test.ts`+`meetingState.test.ts`+実機 |

### S31. コクピットUXの再設計(2026-08-11 ユーザーレビュー)

会議タイトルの自動命名(UI面はF章のS31を参照)。

| ID | 仕様 | テスト |
|---|---|---|
| S31-4 | **会議タイトルの自動命名**: 日時だけのタイトル(S26-1)は一覧で見分けがつかないため、停止後は全文議事録より先に内容から短い件名を作り`history-meta.json`へ保存する(`TitleGenerator`)。**表示名が既にあれば書かない**の一本の規則で手動リネームを守る。LLM出力は`normalizeMeetingTitle`で必ず正規化し(見出し記号・引用符・前置き・複数行を剥がす)、使えなければnull→日時タイトルのまま(命名の失敗で一覧を壊さない)。R23: 出力言語は**ユーザーの言語**(会議言語に引っ張られると一覧が言語混在になる)、長さは文字数でなく**表示幅**(CJK=2/ラテン=1、上限40)で切る。ブリーフに議題があればLLMを呼ばずそれを使う。既存の未命名会議へは**起動5秒後に一度きりの移行処理**(`migrateMeetingTitles`。完了印`HistoryMeta.autoTitledAt`で再走させない=恒常バッチにしない)。ローカル命名入力は会議全体から最大10発言を均等抽出し合計1,800文字以内に制限する(長い1発言でも入力上限を超えない)。命名保存直後に`HISTORY_CHANGED`でrendererへpushし、全文議事録の完了を待たせない。生成完了は`HISTORY_CHANGED`でrendererへpushする(旧実装の「停止5秒後に再取得」では遅延保存を取りこぼす)。サイドバー行は**タイトル(主)+日時(グレー・`historyTimeLabel`)**の並びで、ホバー時は「…」に場所を譲る。**実地(2026-08-11 初回移行の実測)で判明した堅牢化**: (a) 小型モデルは`**「件名」**`のようにMarkdown強調と引用符を入れ子で返し、1周の剥がしでは`*`が残る→強調・引用符の剥がしを2周する (b)「会議記録:」等のラベル前置きと話者プレフィクス(`me:` / `S?:` / `S1:`)を落とす(小型モデルは件名を作らず文字起こしの1行を写すことがある) (c) Apple FMは会議の日英混在文字起こしで`unsupportedLanguageOrLocale`・ガードレール拒否を返す(S30-1既知挙動)→**3回まで再試行**し、それでも駄目なら日時タイトルのまま (d) 表示名に`autoTitle`フラグを持たせ手動リネームと区別する(手動リネーム時はフラグを外す)。命名ロジックを直したときに自動命名分だけ作り直せる (e) 一括移行が**全件失敗したら完了印を付けない**(実装・設定の異常で一度きりの機会を潰さないため) | `meetingTitle.test.ts`+`history.test.ts`(S31-4)+実機(49件中47件命名を確認) |

## E. 音声経路・デバイス

### S6. 音声セットアップ(タップ方式・既定デバイス無変更)
| ID | 仕様 | 検証 |
|---|---|---|
| S6-1 | 仮想マイク(AI音声注入口)は`src/shared/virtualMic.ts`の候補名リストで解決し、**`NinjaMic 16ch` を先頭、`BlackHole 16ch` を非常口**として候補にする(S30-14改。BlackHoleは**同梱しない**=GPL-3.0のため頒布しない。ユーザーが自分で入れた端末でのみ解決対象になる。両方入っていても順序で必ずNinjaMicへ解決するのでAP-13は再発しない。大文字小文字無視・**部分一致**。Chromiumのラベルは"Default - <名前>"等CoreAudio名と完全一致しないため。完全一致は同一候補内で部分一致より優先し、集約デバイスが実デバイスに勝たない)。mainは`config.virtualMic.candidates`だけを参照し、`JIDO_VIRTUAL_MIC`があればE2E/実験用の最優先候補として先頭へ挿入する。**S33-4b: sink解決の消費者はmainのみ**(再生=`SpeakPlayback.resolveSink` / 取込除外=`micResolve` / 自己診断=`audioSelfTest`。旧`AppStatus.virtualMicCandidates`によるrenderer伝搬とrenderer側sink解決は撤去——「main/rendererの解決が割れてTTSが別デバイスへ出る」リスクは解決点が1つになりクラスごと消滅)。自動インストーラは `vendor/drivers/NinjaMic.pkg` を使う(同梱はこれ1つ)。**NinjaMicの新規bundle/package永久IDは`com.takutsuzuki.ninjamic`のみ**。`jp.ninja.ninjamic`は旧導入のcleanup aliasとしてのみ認識し、旧bundleが列挙済みでも移行セットアップをスキップしない。導入判定はbundle IDだけでなくbuild/versionの組で行う。リリース値の正本はdriver skeletonのInfo.plist、engineのgenerated JSONは同期検査付きの投影とする。既知の旧版1/0.1.0は利用者への更新確認後だけ更新する。同じ版とデバイスがあれば再導入せず、同じ版でデバイス不在なら修復対象とする。確認後に導入状態を再読込し、未知・将来版・不正な型・間接パスは上書きしない。installerにも同じ境界を置く。終了コード0だけを成功とせず、期待版・実デバイス・writer診断を確認する。配布時はpkg内の版とpayloadを検査し、古いpkgは正しいhashを持っていても拒否する | `virtualMic.test.ts`+`speakPlayback.test.ts`(sink解決・フェイルクローズ)+`audioPlan.test.ts`+`ninjaMicIdentity.test.ts`+`ninjaMicUpdate.test.ts`+`ninjaMicRelease.test.ts`+実機upgrade |
| S6-5 | 復元時、保存していたデバイスが存在しない場合はスキップする(抜かれたヘッドセット等) | `audioPlan.test.ts` |
| S6-7(改) | AI音声経路の自己診断: テストトーンを候補順で解決した同一仮想マイクの出力へ再生し、入力側で受信検証する。OKなのに届かない場合は会議アプリのマイク固定が原因と案内(推奨設定は「システムと同一」)。**改(S33-4b)**: 実施経路をmainへ移設(`audioSelfTest.ts`: 送信=`audio-play --stream`のトーン再生 / 受信=`audio-feed`の同一デバイス入力。renderer旧`diagnostics.ts`のAudioContext+getUserMediaは撤去、UIは`SETUP_DIAG` invokeで結果だけ受け取る)。**受信helperの実PCMと再生helperの実起動成功を待ってから送信**し、その後に既存観測窓を開始する。各準備待ちのtimeoutはunavailableとし、helper起動不能は経路故障と断定しない。送信前に届いた音は判定へ使わず、受信・再生が途中で失敗した場合も`unavailable`とし、既に測定したpeakを成功へ流用しない。NinjaMic 16chの合格閾値はS9-7の実測減衰を含む閉ループで固定する。compositionは`audio/diagnostics.ts`のみが所有し、IPCや課金からhelperを再組立てしない | `audioSelfTest.test.ts`+`tests/e2e/virtualMic.e2e.ts`+`npm run test:e2e:audio-self-test` |
| S6-8(v6) | **通訳モード区間のみ**既定入力→S6-1で解決した仮想マイクへ一時切替(会議アプリへは無音、AI音声のみ届く)。idle復帰・barge-in・ウォッチドッグ・アプリ終了のいずれでも必ず実マイクへ復元。既定出力・音量には一切触れない。**v4: 切替/復元はAudioRouteManagerのdesired-state直列キュー経由**: 連続するexit→enterは適用時に合流しデバイス操作0回(fire-and-forget exitとenterの並走でaudio-state.jsonが消え仮想マイクへ固着する実地レースの根治)。1トランザクション5sタイムアウト(ヘルパーのハングでキューが死なない=R10)。**v5: 切替の成否はキャッシュでなく実デバイスで照合(verify)し、失敗時は1回再適用**。通訳区間中は2秒ごとの**ドリフト監視**で、BTヘッドセット(HFP)や他アプリ(Discordマイクテスト等)による既定入力の奪い返しを検知して再適用する(上限5回、超過で原因を明示して警告)。内部キー/型の`bh16`は仮想マイクを表す歴史的名称として互換維持する。**v6(T114)**: on/offの失敗・タイムアウト後はルート状態を`unknown`とし、次回適用時に実デバイス観測から再同期する(観測不能時は合流せず希望操作を実行=fail-safe)。`releaseAll`はキャッシュ状態によらず必ず復元を発行する。正常系のデバイス操作回数は増やさない | `audioRoute.test.ts`+`audioPlan.test.ts`+実機 |
| S6-12 | **二重起動の禁止**: `app.requestSingleInstanceLock()`で2つ目のインスタンスは即終了する(既存ウィンドウを前面化)。2インスタンスが並走すると既定入力の適用を奪い合いCoreAudioが `AudioUnitRender -10863` を返して**マイクが無音**になり、デバッグAPIも8299 EADDRINUSEで死ぬ(実機で発生) | 実機+`scripts/dev-clean.sh` |
| S6-13 | **rendererへのIPC送信は破棄済みウィンドウを弾く**(`src/main/ipcSend.ts`の`sendToWindow`)。`win()`はnullでなく破棄済みオブジェクトを返すため`?.`では守れず、終了時 stopLive→flush→addSpeakTranscript が "Object has been destroyed" でmain未捕捉例外→アプリ強制終了になった。破棄が明示された時だけ送信を止め、送信中の破棄レースも握り潰す | `ipcSend.test.ts` |
| S6-11(v2) | **起動時クラッシュ復帰**: 前回異常終了でaudio-state.jsonが残っていたら、起動時(`recoverAudioRouteAtStartup`)に既定入力を記録済み実マイクへ復元する(ファイル無しはno-op。記録無しで任意マイクを選ばない)。`set-default-input`失敗、復元後のUID照合失敗、復元可能な実マイク不在ではjournalを保持して次回起動で再試行し、実デバイスの復元を確認した後だけ削除する。will-quitはルートマネージャの`releaseAll`経由で必ず復元 | `audioSetupRecovery.test.ts`+`audioRoute.test.ts`+実機 |
| S6-14 | **経路ヘルス(R11-2/R11-3)**: 通訳区間の開始1.5秒後に`isVirtualMicInUse()`で「仮想マイクを**誰か**が読んでいるか」をCoreAudioへ問い、読まれていなければ「システムと同一」への変更を案内する。**会議アプリを一切覗かない**(UIDの使用状況だけを見るのでMeet/Zoom/Teamsのどれでも同じ機構で成立する=R11-1)。**逐次は開始時の1回**(区間が数秒〜数十秒で状況が変わらない)、**liveは区間中も30秒ごとに継続**(区間が1時間規模で「通訳開始後に会議へ参加する」が現実に起きる)。検証が例外で落ちてもlive区間の監視は次周期で再開する。**通知は状態が変わったときだけ**(`applyRouteHealth`。到達不能が続く間は黙り、復旧後にまた落ちたら再通知する)。抑制はidleを跨いで保持する——通訳区間ごとに評価するため、区間ごとに状態を捨てると設定を直すまで毎回鳴り、警告が読まれなくなる | `routeHealth.test.ts`+`watchdog.test.ts`(条件反転・①除去・②除去の3変異で検出を確認済み) |
| S6-9 | 会議音声は**システム出力タップ**(Core Audioプロセスタップ, 自プロセス除外)で取得する。聞こえ方・音量操作はアプリなし時と完全同一(R15)。旧方式(BlackHole 2ch/リレー/複数出力装置)は全廃、旧装置は起動時に自動掃除。**変換レートはタップの申告値ではなく集約デバイスの実効レート(NominalSampleRate)を使う**(申告48k/実効16kの乖離で音声が3倍速に潰れwhisperが幻覚する実地バグ)。**開始IPCは`audio-tap`の`ok:true`を待ってから成功を返す**。準備失敗/タイムアウトはListenを停止し、「停止ボタンだがまだ取り込めない」状態を作らない | `systemTap.test.ts`+`npm run test:tap`+実機 |
| S6-10(v2) | **会議音声の録音保存(R18→S35-8へ移管)**: 録音先は会議フォルダ`sessions/<stamp>/audio/`(旧userData/recordings+1GBローリングは廃止。保持はS35-9の保持ポリシーが持つ)。10分単位ローテーション・5秒ごとのRIFF/dataヘッダ更新(プロセス強制終了後も有効なWAV)・**書き込みは非同期キュー**(R21/D6)は維持。所有はindex.tsのタップコールバックからListenへ移動(E2Eの直接注入経路でも録音され、resetThreadで会議フォルダと一緒に張り替わる) | `recorder.test.ts` |

### S14. 音声流量の自己監視
| ID | 仕様 | 検証 |
|---|---|---|
| S14-1(v3) | mainは通訳経路のホップ別カウンタを保持する: recordingは`pushAudio`、liveはVoiceAgentの480サンプル送出ごとに`micFramesIn`/`gateFramesOut`を同数加算する。`rtAudioBytesIn`(翻訳音声受信)は従来どおり。**v3(S33-4b)**: 再生側は旧`rendererChunksOut`+renderer報告`workletPushed`(2ホップ)を`playerChunksOut`(ネイティブ再生への受領。経路未確立でも数える=旧ミュートworkletの消費と同じ意味論)へ畳み、排水`playedFrames`/underrun/rebuffer/pushPeak/routedは`SpeakPlayback.counters()`が保持する(rendererの定期報告IPCは撤去) | `flowMonitor.test.ts`+`voiceAgent.test.ts`+`speakPlayback.test.ts`(カウンタ集計) |
| S14-2(v4) | recordingは従来の送信側`mic-stalled`/`gate-blocked`監視を維持する。liveは送信をnative VoiceAgentへ分離したためこの2ルールを無効化し、受信音声は増えるがネイティブ再生の受領(`playerChunksOut`)が5秒停滞する`playback-stalled`だけを維持する(v4=S33-4bで観測点を旧worklet投入から付け替え。検知の性質は同じ)。発火時はプレイヤーを即時停止し次chunkで再確立(世代交代)。警告は同一要因につき1セッション1回 | `flowMonitor.test.ts`+実装 |
| S14-4 | (商用方針: 診断機構を製品本体へ入れない)信号レベルの途切れ診断は**随伴デバッグアプリ**(`npm run debug:companion`、別プロセス)が担う: BH16入力と実マイクをaudio-monitorヘルパーで監視し、発話中の120ms〜2sの穴を`GapDetector`(純ロジック、src/shared/signalGapはこのツール専用ライブラリ)で検出、`diagnoseOutputGap`(マイク側にも穴→mic-input / アンダーラン増→network-jitter / その他→renderer-path)で原因ホップを自動診断し、userData/debug/へセッションログを保存。本体側はS9-6の読み取り専用/state(JIDO_DEBUG=1、既定OFF)だけを提供する。`npm run dev:debug`で本体+随伴アプリを同時起動。audio-monitorはCoreAudioの設定・起動・render・終了失敗を構造化errorと非0終了で返す。PCM未観測は`nan`とcallback/frames観測状態を出し、実際の無音だけをRMS=0とする。SIGTERM/SIGINTは獲得済み資源を順に解放する | `audioMonitor.test.ts`+`signalGap.test.ts`+実機 |
| S14-3(改) | E2E V8(V12方式)はカウンタの流量(VoiceAgent 480チャンク→rt→ネイティブ再生受領`playerChunksOut`)がすべて>0であることも検証する(改=S33-4bで最終ホップを付け替え。「全ホップ>0」の性質は不変。`playedFrames`は表示のみ=旧workletPushed相当) | V8/V12 |
| S14-5 | (R21)Listen経路にもch別流量カウンタを持つ: `ingestFrames`(ChannelIngest受領)/`journalDropped`(リング溢れ破棄。正常時は常に0)/`sttConsumed`(STTセッション消費)/`finalsEmitted`(final発火)をremote/me別に保持し、`GET /state`(S9-5/S9-6)で返す。V11はこれで「journalDropped=0かつ両ch finalsEmitted>0」を機械判定する | `debugServer.test.ts`+V11 |

### S33. フロント/バック境界(T71)

> **目標: main = プロセスとデバイスの単一所有者、renderer = 表示と入力だけ。**
> 根拠は実地事故3件(S31-5: UIクラッシュでTTS購読が消滅しmainは送信成功のまま /
> CSPの`media-src`1行で全モード無音 / 仮想マイク解決規則のmain-renderer不一致)——
> いずれも「音声経路の一部をUI層が所有していた」ことが根。
> 到達基準は「**音声PCMと音声デバイス操作がIPC境界を渡らない**」。
> 段取りは4段階: ①本節=境界宣言(コード変更なし) ②プロセス生成の一元化(S33-2)
> ③デバイス操作の一元化(S33-3) ④renderer音声資産の移設(S33-4。
> **4a=マイク取込のネイティブ化は完了 2026-08-15**、**4b=再生とsink選択のネイティブ化も
> 完了 2026-08-15**=rendererの音声資産はゼロ。4c=残渣掃除・CSP `blob:`撤去も同日完了=T71完了)。
> renderer音声資産の実測(878行+App.tsxのマイク開閉制御。4a時点の史料)は
> [HANDOVER §1.2](HANDOVER.md) を参照。

#### プロセス所有権の分類(2026-09-05実測、S55 v2更新。数え方: `node:child_process` のimport元18ファイル)

| 所有権 | 対象 | 備考 |
|---|---|---|
| レーン登録簿(lane別に1つ) | `appleFm`(S30-15済)/ `appleMt` / `appleTts` / `serverPool`(ch別whisper=チャンネル登録簿) | ②=S33-2で単一マネージャへ集約済み(取得は`getFmLane`/`getMtLane`/`getTtsLane`/`ensureWhisperServer`。lane/channel必須・既定値なし) |
| セッション(区間ごと) | `systemTap`(Listen区間)/ `voiceAgent`(live区間)/ `micFeed`(S33-4a: `mic`=Listen/Speak取込区間=`myMicCaptureActive`が真の間 / `self-test`=S6-7診断)/ `pcmPlayer`(S33-4b: `speak-tts`=逐次TTS再生区間 / `speak-stream`=realtime・live音声ストリーム区間 / `self-test`=S6-7診断。**逐次TTSとliveは別プロセス=CORE-1**)/ `embedClient`(diarize) | 区間終了で必ず停止。アイドル停止は不適用(区間が寿命)。S33-2でマネージャが追跡し、will-quitの`stopTrackedSessions()`が冪等な安全網 |
| 単一(アプリに1つ) | `hotkeys`(PTT監視) | **T71対象外**(別系統。分離に混ぜない)。宣言表には理由つきexemptで登録 |
| インスタンス(呼び出しごと) | `minutesFile`(`open -R`)/ swiftcリビルド・可用性probe(`appleFm`/`appleMt`/`appleTts`)/ S55 Commercial・Personal credential隔離worker / 両worker共通の`lsof`親identity probe(`credentialWorkerParent.ts`、AP-87) | 短命。登録簿は不要だが分類には属する(`minutesFile`とcredential 3 consumerは理由つきexempt)。credential workerはwindow表示後のdeadline+AbortSignalが寿命を所有する |
| **デバイス操作(第5分類)** | `audioSetup.ts`(`promisify(execFile)`×7。**CORE-3の実行系**。`spawn(`/`execFile(`のgrepに引っかからない) | ③=S33-3で同じマネージャの管轄へ移行済み(2026-08-15)。既定入力の切替は**実行権**`acquireDeviceOps('audio-route')`の単一アクセサ経由、読み取り/セットアップ/復元専用は非排他API(`audioDeviceStatus`/`virtualMicInUse`/`ensureAudioDrivers`/`removeLegacyAudioAggregate`/`restoreDefaultInput`) |

共有を許す資源は `{ shared: true, reason: '...', guardedBy: '...' }` の宣言必須。
現状の該当は1件: 逐次通訳STTとwhisper:8179の共用(guardedBy: `micRouting`。
[CORE-1](PRINCIPLES.md#core-1) の前提つき。クラウド活性時はレーン別WSのため該当しない)。

#### IPCの所有宣言(本数は`src/shared/ipc.ts`が正。以下は2026-08-15時点の32本の分類記録。履歴: 宣言時38本→④a=S33-4aで2本撤去→④b=S33-4bで6本撤去+表示イベント2本追加。その後T113〜T136で増減し、`LISTEN_SET_LANGS`はT126で撤去)

| 分類 | チャンネル | 段階4後 |
|---|---|---|
| 表示・入力(rendererの正当な所有) | LISTEN_START/STOP・LISTEN_SET_LANGS・THREAD_RESET・SPEAK_COMMIT・SPEAK_PTT・SPEAK_LIVE・MINUTES_×3・HISTORY_×5・HEADER_MENU・PANE_MENU・SETTINGS_×2・OPEN_PRIVACY_SETTINGS・SETUP_RUN・**SETUP_DIAG**(④b追加: S6-7診断の実行指示。診断本体はmain)・STATUS_GET / TRANSCRIPT・TRANSCRIPT_REMOVE・TRANSLATION・LIVE_MINUTES・SPEAK_STATE・STATUS・HISTORY_CHANGED | 操作の送出と表示のみ。残る |
| **取込の逆流(④a=S33-4aで撤去済み 2026-08-15)** | AUDIO_MIC_FRAME(マイクPCM)/ AUDIO_DEBUG_VMIC_FRAME(仮想マイク観測録音) | **撤去済み**: 取込はmain所有(`MicSessionController`+`micFeed`=audio-feed)。マイクPCMはIPC境界を渡らない |
| **音声PCM・音声制御(④b=S33-4bで撤去済み 2026-08-15)** | TTS_AUDIO・SPEAK_AUDIO_CHUNK・SPEAK_AUDIO_DONE(再生の順流)/ SPEAK_PLAYBACK_DONE・AUDIO_FLOW_REPORT(rendererが再生を持つ帰結)/ AUDIO_DEBUG_TX_FRAME(再生workletタップの逆流) | **撤去済み**: 再生とsink選択はmain所有(`SpeakPlayback`+`pcmPlayer`=audio-play --stream)。**音声PCMはIPC境界を渡らない(S33-1到達)** |
| 表示イベント(④bで意味を付け替え/追加) | SPEAK_AUDIO_MARKER(S18-1カラオケ進捗のテキスト境界)/ **SPEAK_PLAYBACK_POSITION**(④b追加: main駆動の再生位置イベント=playedBytes/playing/routed/generation) | 音声バイトオフセットのworklet同期から、mainがネイティブ再生の排水位置を押す表示イベントへ |

| ID | 仕様 | 検証 |
|---|---|---|
| S33-1 | **境界宣言**: 到達基準は「音声PCMと音声デバイス操作がIPC境界を渡らない」。すべての外部プロセス・デバイス操作は上表の5分類のどれかに必ず属し、共有は`{shared, reason, guardedBy}`宣言必須。**新しいヘルパー・IPCチャンネルを足すときは本節の表へ行を足す**(CORE-1の表更新と同じ運用) | 文書(check:docs)。②〜④の実装がS33-2〜S33-4として本表へ行を足す |
| S33-2 | **プロセス生成の一元化(T71段階2)**: 外部プロセスの取得は`src/main/helperProcesses.ts`の単一マネージャ経由。宣言表`HELPER_PROCESS_DECLARATIONS`が`node:child_process`のimport元**全ファイル**を上表の5分類で登録し(managed=取得APIあり / exempt=理由必須)、取得APIは所有権種別に応じ**lane/channel/sessionを必須引数**にして既定値を持たせない(S30-15/AP-16「型で相乗り不可能」の全ヘルパーへの一般化)。共有は`{shared, reason, guardedBy}`をコード上で宣言(現状はwhisper:8179の1件のみ)。**集約は共用ではない**: lane/ch別プロセスは別のまま所有者だけを一元化(CORE-1)。アイドル停止(`config.*.idleShutdownMs`)は各クライアント実装のまま。will-quitは登録簿系を`disposeAllHelperProcesses()`、セッション系を`stopTrackedSessions()`(冪等な安全網)で畳む。`audioSetup`(デバイス操作)は③=S33-3で管轄へ移行済み | `helperProcesses.test.ts`(宣言表とimport元の突合=完全性 / 迂回直接生成の機械検出 / レーン別インスタンス / セッション追跡)+`appleFm.test.ts`(S30-15系5本は無改変) |
| S33-3 | **デバイス操作の一元化(T71段階3)**: `audioSetup.ts`(CORE-3実行系)の呼び出しは`helperProcesses`の管轄。既定入力の切替(`interpreterOn/Off`)は**デバイス操作の実行権**を表す単一アクセサ`acquireDeviceOps(owner)`経由でのみ可能で、実行権は**アプリ内で同時に1系統だけ**(型=`DeviceOpsOwner` unionの唯一の要素`'audio-route'` / 実行時=保持中の二重取得はthrow、`release()`後のハンドルは失効)。**AudioRouteManager(S6-8 v4/v5)の意味論は不変**: desired-state直列キュー・5sタイムアウト・verify+再適用・ドリフト監視・S6-11起動時復帰はそのまま。実行権=「所有」、キュー=「使い方」で、キューの直列性は単一実行権に裏づけられる。復元専用の非排他安全網`restoreDefaultInput(context)`は`off`(実マイクへの復元)のみ許す(起動時S6-11=保持者誕生前 / will-quitのspeak未生成。復元最優先=CORE-3)。**will-quitの復元は`disposeAllHelperProcesses()`と独立に必ず走る**(テストで固定)。`audioSetup`の直接import(値・動的とも)は`helperProcesses`以外のsrcから禁止、`set-default-input`文字列は`audioSetup.ts`のみ(走査テスト) | `helperProcesses.test.ts`(S33-3系: 実行権の二重取得拒否 / 返上ハンドル失効 / will-quit独立性 / audioSetup直接import・`set-default-input`の機械検出)+`audioRoute.test.ts`(S6-8系は無改変) |
| S33-4a | **マイク取込のネイティブ化(T71段階4a)**: rendererの取込(`audio/capture.ts`+App.tsxのマイク開閉制御)を撤去し、main所有の取込セッションへ移設。`AUDIO_MIC_FRAME`/`AUDIO_DEBUG_VMIC_FRAME`の撤去=**マイクPCMがIPC境界を渡らない**(S33-1到達基準の取込側)。構成: `audio-feed`の取込枝を48kHz/50ms出力で流用(出力レート/チャンクを引数化。liveの24k/480呼び出しは無変更)→`MicFeed`(`main/audio/micFeed.ts`。宣言表にsession登録、再起動は内蔵しない=再解決を伴うため所有者が行う)→`MicSessionController`(`main/audio/micSession.ts`。区間判定は純関数`myMicCaptureActive`の**消費者付け替えのみ**。S7-4ダッキング/S7-7既定入力追従=2秒監視/S7-16再試行/S7-18死亡除外/S28-1 VPIO縮退を移設)。48k→16k/24k分配+STT_LANE_GAIN+dbg-mic録音は旧IPCハンドラを無改変で移設(**CORE-2**: ChannelIngest/AudioJournalの経路は「源がIPCフレームからヘルパー出力になる」だけ)。**CORE-3**: 取込は現在のデバイスを読むだけで、S33-3のdevice-ops実行権に触れない。**EC(CORE-0b)**: 既定はraw素通し=旧rendererの既定挙動(EC/NS/AGC全false、S7-19 v2)を実装から特定して踏襲。`JIDO_CAPTURE_EC=1`はVPIO(S28-1)へマップ(Chromium ECは選択肢ごと消滅、T80①はraw vs VPIOのA/Bになる)。listening遷移は`ListenPipeline.onListeningChange`で購読(E2EのdebugServerが`listen.start`を直呼びしても取込が追従)。`/inject/mic`注入経路(V2/V11)は無改変、V9の`JIDO_E2E_MIC`はmainが直接読む | `micFeed.test.ts`+`micSession.test.ts`+`micResolve.test.ts`+`helperProcesses.test.ts`(宣言表・セッション追跡)+V9(実機ループバック)・V2/V11(注入経路の無退行)。変異注入確認済み: ダッキング除去/排他除去/追跡漏れ/Listen停止漏れの4種で計6テストが落ちる |
| S33-4b | **再生とsink選択のネイティブ化(T71段階4b)**: rendererの再生資産(`audio/playback.ts`=TTS / `audio/speakStream.ts`=ストリーム+worklet`pcm-stream-player.js` / `audio/diagnostics.ts`=S6-7診断 / `audio/virtualMicPrefs.ts`=候補保持+App.tsx再生系エフェクト)を撤去し、main所有のネイティブ再生へ移設。`TTS_AUDIO`/`SPEAK_AUDIO_CHUNK`/`SPEAK_AUDIO_DONE`/`SPEAK_PLAYBACK_DONE`/`AUDIO_FLOW_REPORT`/`AUDIO_DEBUG_TX_FRAME`の撤去=**音声PCMがIPC境界を渡らない**(S33-1到達基準の再生側。CSP事故クラス=AP-04と「UIクラッシュが音声を殺す」S31-5型事故のクラス根絶)。構成: `audio-play`へ`--stream`モードを追加(stdin PCM16→リング→AVAudioSourceNode。worklet のプリロール/underrun計数/デクリック=S8-14/S8-17を移植。**CORE-0b: audio-feedは取込専用でstdinは終了検知のみ=注入枝が無いため、出力デバイス束縛の構造を既に持つaudio-play拡張を選択**)→`PcmPlayer`(`main/audio/pcmPlayer.ts`。宣言表にsession登録=speak-tts/speak-stream/self-test。再起動は内蔵しない=sink再解決を伴うため所有者が行う。MicFeedと同じ様式)→`SpeakPlayback`(`main/speak/playback.ts`。sink解決の一元化=S6-1・フェイルクローズ=AP-05・S7-16(c)再解決・done後500ms破棄・S14カウンタ)。**Speak状態機械(S4/R10)の意味論は不変**: speaking→idleはmainが排水完了(drained)を直接検知して駆動(旧renderer完了通知の置換)、barge-in=cancel/タイムアウト復帰/playback-stalledは`abortAll`(SIGTERM即停止)、ウォッチドッグ(既知TTS尺+余裕)は無改変。**CORE-1**: 逐次TTS(speak-tts)とlive音声(speak-stream)は別プレイヤープロセス。**CORE-3**: 出力は仮想マイクのみ=不在時はプレイヤー不起動(フォールバック経路が構造的に不存在)。再生位置はS15-1/S15-2/S18-1の表示イベント化(`SPEAK_PLAYBACK_POSITION`)。S6-7診断はmainのループバック(`audioSelfTest.ts`+`SETUP_DIAG`)へ。CSPは本段階では変更しない(4cの掃除判断) 再生drain後の診断待ちと遅延完了通知も元の再生世代へ束縛し、取消後の旧完了通知と送達更新を破棄する。固定descriptor経路の48kHz/16ch Float32 planar形式はDiscreteInOrderの明示的channel layoutで構築する。2chを超えるとnilになるchannel数だけのinitializerやmonoへの縮退を使わない。 | `speakPlayback.test.ts`+`pcmPlayer.test.ts`+`audioSelfTest.test.ts`+`speakSession.test.ts`/`speakRecovery.test.ts`(排水→idle・barge-in)+`flowMonitor.test.ts`(playback-stalled)+`helperProcesses.test.ts`(宣言表)+V3(実音声閉ループ)/V8(流量)。変異注入確認済み: ①排水完了→idle遷移の除去=3テスト落ち ②barge-in停止の除去=2テスト落ち ③underrun集計除去=1+playback-stalled規則除去=1 ④仮想マイク不在時のスピーカーフォールバック注入=3テスト落ち |
| S33-4c | **残渣掃除(T71完了)**: CSPの`media-src`から`blob:`を撤去(rendererのメディア使用ゼロのため。**復活条件=rendererへメディア再生を足すときで、その前にAP-04/AP-22を読む**——経緯コメントをindex.htmlのCSP直上に常設)。S30-7は「送出保証」の仕様として言い直し(v2。守るテスト=V3は不変)。文書回付は[履歴](archive/notes-for-docs-thread-S32.md)へ保存済み | `npm run test:e2e:seq`(CSP変更時必須=S30-7 v2)+`check:docs` |
| S33-4d | **デバイス監視の常駐read-only helper**: `createAudioDeviceStatusReader('mic')`で取得し、Mic監視区間とwill-quitの既存追跡が停止を所有する。`audio-setup serve-status`はNDJSON要求`{id:string}`ごとに最新の`statusJSON()`を取得し、`{id,status}`をflushする。main run loopを維持してHAL通知を処理し、stdin待ちはutility threadへ置く。S7-7の2秒周期は、デバイス変更だけでなく未解決入力の再試行・再起動上限の解除も担うため維持する。前要求のsnapshotを再利用せず、EOF/timeout/不正応答/停止はそのchildの要求を失効する。区間停止・再起動より古い応答を新しい区間へ適用せず、古い要求が完了した後も監視を継続する。デバイス切替前・NinjaMic復元後の成否確認はS33-3のone-shot実状態確認を維持する | `audioStatusReader.test.ts` + `nativeAudioSetupStatus.test.ts` + `micSession.test.ts` + `helperProcesses.test.ts` + `audioSetupRecovery.test.ts` |

## F. UI

### S18. コクピットUI改善
| ID | 仕様 | 検証 |
|---|---|---|
| S18-1(改) | **liveカラオケ進捗**: liveレーン(realtime/simul両方)は`outputTranscript`デルタ受信ごとに`SPEAK_AUDIO_MARKER`で`{id, text:デルタ, endByteOffset:その時点の累計送出音声バイト数(24k PCM16)}`を送る。rendererはSpeakBarのlive表示を2段にし、下段へ現在文(直近の文境界から)を折り返しつきで全文表示、**mainの再生位置イベント(`SPEAK_PLAYBACK_POSITION`のplayedBytes。改=S33-4bで旧workletバイトオフセットから入力の意味を付け替え)**と各マーカーの`endByteOffset`の比較で送出済み部分をカラオケ式に色分けする。表示窓の決定(`liveKaraokeWindow`: 再生済みの完結文は落とし、現在文+未送出を残す。上限300字)は`@shared`の純関数で**無改変のまま再利用**。live突入・離脱でマーカーはリセット、保持は直近100個に制限。playback-stalled自動復旧のプレイヤー世代交代(generation変化)でも旧基準マーカーを破棄する | `playbackPosition.test.ts`(liveKaraokeWindow)+実機 |
| S18-2 | **発言ログのstick-to-bottom**: 自動追従は「最下部付近(40px以内)にいるとき」のみ行い、上へスクロール中は新着で位置を動かさない。最下部付近判定は`@shared`純関数`isNearBottom(scrollTop, scrollHeight, clientHeight, threshold=40)`。最下部を外れたらログ右下に↓ボタンをオーバーレイ表示し、押下で最下部へ移動して追従再開する | `transcriptView.test.ts`(isNearBottom)+実機 |
| S18-3 | **表示切替の常時表示**: 発言ログのペインをflexカラム化し、ヘッダ(タイトル+併記/原文/相手/自分)は固定、スクロールは本文(`.segments`)のみに限定する。ヘッダはスクロール量に関わらず常に見える | 実機(目視) |

### S19. 発言ログ調停者(LogArbiter)
設計の経緯は[archive/DESIGN-LOG-ARBITER-S19.md](archive/DESIGN-LOG-ARBITER-S19.md)(役割終了)。現行の正は本書。書き込みエージェント3者(L-相手/L-自分whisper/S-T)の
直接書き込みを廃し、ルールベース純関数の単一調停者へ一元化する(LLM不使用・トークンコスト0)。

| ID | 仕様 | 検証 |
|---|---|---|
| S19-1(v4) | **調停ルール**: 相手ch候補はAI送出タイムライン(+tailマージン、config)内かつ直近spokenへのn-gram containment≥閾値でdrop(回り込み)。me候補(S-T/me-whisper)は相手発話アクティブ窓内かつ採択済み相手**原文のみ**へのcontainment≥閾値でdrop(マイク混入)。v2: 訳文は音声として再生されない(受信側はテキストのみ=R19)ため照合対象から除外する。含めると同話題同言語のme発言が語彙重なりで誤爆する(E2E V8で実証、containment0.61)。時間窓外はテキスト類似でもdropしない。n-gramはラテン=単語・CJK=文字バイグラム併用、containment=|候補∩履歴|/|候補|(短い断片エコーを検出)。実地再現ケース("Taku Tsudzuki"→"Taku Suzuki"断片)と非既定ペアをテストに含める。v3: me候補にもAI送出タイムライン(+tail)内かつ直近spokenへのcontainment≥閾値のセルフエコーdropを追加。**v4(実地2026-08-21)**: スピーカー回り込みではme finalがremote finalより先着し得る。remote確定時に直前meを同じarbiterで再判定し、reverseならrenderer・ContextStore・session snapshot・meeting log・翻訳待ちから除く。到着順で重複表示/保存の有無が変わることを禁止する | `logArbiter.test.ts`+`listenThread.test.ts`+`test:e2e:start-real` |
| S19-2(改) | **AI送出タイムライン**: mainの実送出点(ネイティブ再生への音声チャンク投入=S33-4bで旧SPEAK_AUDIO_CHUNK送出から付け替え)を壁時計区間`[first, last]`として記録し、2秒以内の連続チャンクを結合。判定時に`end+aiOutTailMs`まで有効とする。一括TTS WAVは`[投入時,投入時+WAV尺]`を記録し、live/逐次speaking両方をカバーする | `speakSession.test.ts`+`speakRecovery.test.ts` |
| S19-3 | **時刻の統一**: 表示時刻をListen開始からの壁時計経過へ統一。相手whisperの音声クロックは各STTセッションの最初のイベント受信時に壁時計へアンカーして換算(表示順逆転の解消)。me側はS17-9の壁時計を継続 | `listenThread.test.ts`+実機 |
| S19-4 | **書き込み一元化**: onSttEvent(final)とaddSpeakTranscriptはアービタの採否を経てのみstore/IPCへ書く。dropされた候補のpartialはTRANSCRIPT_REMOVEで消す。音声経路には触れない | `listenThread.test.ts`+`test:e2e` |

### S21〜S26. 商用コクピットUI v2
3カラム化(履歴サイドバー|発言ログ+発話ドック|リアルタイム議事録)。
**renderer情報設計のみの変更で、音声経路(キャプチャ〜STT〜送出)には一切触れない。**

| ID | 仕様 | 検証 |
|---|---|---|
| S26-1(v2) | **履歴一覧**: 新形式(`sessions/<stamp>/`=segments.jsonlの存在で判定)と旧形式(`transcripts/*.md`)の**両方を走査**して合流し、同一stampは新形式が勝つ(新形式は派生描画をtranscripts側にも残すため二重表示させない=S35 Phase3)。index等の別ファイルは持たない=正本はファイル。stampはローカル時刻へ復元し、不正な形式(パストラバーサル含む)はスキップ。hasRecordingは新形式=`audio/*.wav`の存在/旧形式=recordings走査 | `history.test.ts` / `historyV2.test.ts` / `historyMain.test.ts` |
| S26-2 | **サイドバーのグルーピング**: 今日/昨日/過去7日/それ以前。各グループ内は新しい順、空グループは非表示。検索はタイトルの部分一致 | `history.test.ts` |
| S26-3(v2) | **md逆パース(閲覧専用の過去資産)**: `parseTranscriptMarkdown`(@shared/history)は`renderTranscriptMarkdown`(S12-2)とラウンドトリップし、話者・時刻・原文・訳(zh含む=R23)を保持。未知の行・未知の訳ラベルは無視(前方互換)。原文言語はmdに記録されないため表示分類のみ`guessLang`ヒューリスティックで補う(通訳経路には不使用)。**S35 Phase3で旧形式のみの会議の読み口に格下げ**: 新形式があればsegments.jsonl畳み込み(言語・id・endMs保持)が優先され、meeting.json破損時もsegments.jsonlだけで閲覧を継続し`MeetingHealth`(dropped/seqRegression/metaBroken)を閲覧バナーに表示する | `history.test.ts` / `historyV2.test.ts` / `historyMain.test.ts` |
| S26-4 | **閲覧モード**: 履歴選択で中央=保存済みトランスクリプト(読み取り専用)、右=保存済み議事録md。Listen中もパイプラインは一切止めず、新着finalはサイドバーの未読バッジで通知。「● 開始」「通訳キー操作・live開始(SpeakStateのidle離脱)」で自動的にライブ表示へ復帰する | typecheck+実機 |
| S26-5(v3) | **リサイズスプリッタとパネル表示切替**: サイドバー|中央、中央|右パネルの縦境界をドラッグでリサイズ。各パネルは**表示/非表示の2状態**(macOS標準)。トグル(SF Symbols相当のsidebar.left / sidebar.trailingアイコン=`icons.tsx`のSVG。絵文字・矢印記号は使わない)の配置原則: **表示中は折りたたみ対象パネル自身のツールバー内**(サイドバー先頭行/議事録パネルのpane-head)、**ヘッダーへ出すのは非表示中のみ**(再表示手段として。メモ.appと同じ)。最小幅(サイドバー180/右240)未満へ引き切ると非表示へスナップ。ダブルクリックで既定幅。幅・表示状態は`UserSettings.uiLayout`へ永続化し再起動後も復元 | `cockpitLayout.test.ts`+実機 |
| S26-6 | **履歴の整理と基本操作(メモ.app型)**: サイドバー上段=フォルダ(常設「すべての会議」+ユーザーフォルダ、件数バッジ)、下段=選択フォルダ内の会議。フォルダ分類・表示名は`userData/history-meta.json`のみに持ち、会議本体(md/wav)は無改変。**右クリック=ネイティブコンテキストメニュー**(会議: 名前を変更/フォルダへ移動/Finderで表示/ゴミ箱へ入れる。フォルダ: 名前を変更/削除)。削除は`shell.trashItem`(可逆)で対象に**会議フォルダ`sessions/<stamp>/`丸ごと**を含む(S35-1: 削除=フォルダ削除)。Finderで表示は新形式なら会議フォルダを開く。フォルダ削除は中の会議を未分類へ戻すのみ(データ非破壊)。**リネームはダブルクリックまたはメニューからinline編集**(Enter確定/Escキャンセル、空文字で日時タイトルへ復帰)。閲覧中の会議が削除されたらライブ表示へ自動復帰 | `history.test.ts`(メタ純関数)+実機 |
| S21-1(v3) | **右パネル=リアルタイム議事録**: S49の原文から生成した議題別要約を表示。話題見出しと要約文を分け、原文は「元の発言を確認」で話者・時刻付きに展開する。未要約件数は状態表示とし、現在論点や議題一覧に混ぜない。コピーの見出しと状態文はS26-9のUI言語に従う。旧snapshotのtext-only項目は互換表示する | `liveMinutesUsability.test.ts`+`minutesPanel.test.tsx`+実Electron |
| S22-2(v2) | **画面キャプチャ抑制（best effort）**: `BrowserWindow.setContentProtection`(macOS: NSWindow.sharingType=.none)を`UserSettings.screenShareProtection`(既定ON)で即時反映する。ただし、ScreenCaptureKit等を使う共有先が取得できる場合があるため、プライバシー境界や「必ず映らない」とは扱わない。Settingsは限界と共有開始前のプレビュー確認を明示する | `settingsCloudTransition.test.tsx`+署名済み実機のZoom/Meet/Teams/QuickTimeマトリクス |
| S26-7(v9) | **ヘッダーの情報設計**: 操作と状態を同じcapsule語彙で並べない。会議中に3秒以内の判断が必要な「● 開始」と会議単位の「クラウド」は先頭に常設する。クラウドが未選択のときは「同時通訳も」を短く添え、API未設定等でも便益を隠さない。便益はbuttonのaccessible descriptionにも結ぶ。英語は「Cloud」「Live interpreting」とし、既定でも使える翻訳・議事録を新機能のように長いbutton名へ列挙しない。ブースト中は「同時通訳」switchを直後に表示し、ブーストと音声送出を別の持続状態として操作できる。「音声保存」のみnative overflowへ収納する。認証・現在の機能別残り時間は1つの操作へ集約する。mainの自由文や`Error.message`をrendererへ渡さず、positive-listで`AppOperationalNotice{code,severity,summary,occurredAt}`へ変換する。Headerはsetup issueを「問題があります」に固定し、分類済み詳細だけを診断面へ出す。改行は実ヘッダー幅で判定し、1120px以下は言語、800px以下は状態を別行にする | `headerPerformanceMode.test.tsx`+`publicStatusNotice.test.ts`+`operationalStatusNotice.test.tsx`+`commercialHeaderUx.e2e.ts`+1440/1280×640/934/320px実描画 |
| S26-8(v2) | **操作アクセス経路の設計原則**(DESIGN-UI-COCKPIT-V2 §2.7のマトリクスが正): ①操作は結果が現れる対象の上に置く(名詞→動詞) ②主要操作は最低2経路(対象上の左クリック+メニュー)。**右クリックのみ・メニューのみの操作を禁止** ③リスト行の副次操作はホバー露出の「…」ボタン(左クリックで右クリックと同一のネイティブメニュー) ④状態表示はクリックで扱える場所への入口(LLMバッジ→設定APIキー節、経路警告→診断) ⑤破壊的操作は直接操作に置かずメニュー+可逆(Trash)のみ ⑥**全域のテキスト用コンテキストメニュー**(macOS標準): 編集欄=カット/コピー/ペースト/すべて選択、選択テキスト=コピー(`attachTextContextMenu`。Electronは既定で右クリックメニューを出さないため明示配線) ⑦発言ログのセグメント右クリック=「原文をコピー/原文+訳をコピー」(選択中はグローバルのコピーに譲る) ⑧**階層フォールバック**: コンテンツペイン上の右クリックは必ず「オブジェクト項目→ペイン項目→グローバル項目」の3層メニューを出す(`showPaneMenu`)。**ペイン上の右クリックが無反応であることを禁止**。発言ログ=セグメントコピー/すべてコピー/書き出す、議事録=コピー/書き出す ⑨**ペインヘッダの「…」**: 各ペインのヘッダ右端に「…」を置き、ペインの右クリックと同一メニューを左クリックで開ける(行「…」のペイン版) ⑩**どこからでも設定へ**: 全ペインメニューの末尾に「新しい会議を開始…」「設定…」を含める。具体の追加: 議事録パネルヘッダ「書き出す」/サイドバーヘッダ「新しい会議」/履歴行ホバー「…」/LLMバッジ・経路警告のクリック導線 | 実機(目視)+§2.7マトリクス照合 |
| S26-9 | **表示言語は会議言語から独立した12言語**: `en/ja/zh-Hans/ko/es/fr/de/pt-BR/hi/id/vi/ar`を`uiText`と同梱catalogから表示する。既定はmacOS言語。地域差は同じ言語へ解決し、Portugueseはpt-BR、ChineseはHansのみ対応、Hantやその他の未対応言語・不正localeは英語へfallbackする。既存system/ja/enと明示12言語preferenceはsettings IPCで検証し、会議のlanguage-preferences-v2は変更しない。documentのlang/dir、日付・通貨、native menu・通知・字幕・全設定・同意/課金の文面まで同じ解決を使う。ArabicはRTL、会議本文・言語endonym・APIキー等は自身のdirectionを保持する。値は翻訳後にplaceholderへ挿入し、未訳キーや欠落tokenはsource/corpusテストで検出する。履歴の日付・グループ・未命名タイトルだけをUI言語で表示し、保存済みの会議タイトルや本文は書き換えない。保存先500MB未満の継続警告、ログ作成失敗による開始不能、終端翻訳の未完了保存、終了処理未完了は個別typed noticeを保持する。Cloud選択と同時通訳の明示送出は分け、翻訳で送信・同意・保持・料金の意味を変えない。 | `uiLanguage.test.tsx`+`uiCopyCoverage.test.ts`+`settingsStore.test.ts`+`uiLanguage.e2e.ts` |
| S25-1(v2) | **Settingsの情報設計**: 左navと単一目的paneの6節（一般、言語、会議、音声、保存とプライバシー、アカウント）。通常値は自動保存、credentialは明示保存/解除。一般はmodesの永続選択を置かず、端末内の通常経路と会議単位Boostの違いだけを説明する。音声は実マイク/既定入力/仮想マイクの読取専用状態+診断とし、選択UIを置かない。アカウントは認証、現在の利用枠、料金面への入口を一箇所に集約する | `settingsCloudTransition.test.tsx`+`billingSurface.test.tsx`+typecheck+実描画 |

### S31. コクピットUXの再設計(2026-08-11 ユーザーレビュー)

前提となる設計原則(ボタン増殖の抑止。S26-7の延長として明文化):
1. **操作はオブジェクトの隣に置く** — ヘッダー=セッション、議事録パネル=議事録、発話ドック=自分の発話。
   議事録の生成をヘッダーへ置かない(閲覧モードで対象が曖昧になる)
2. **ホットキーはUIの影** — ホットキー操作は必ず対応するクリック可能なUIを持つ。UIに無い操作を
   ホットキーだけで提供しない
3. **1機能1コントロール、状態はコントロール自身が表す** — 開始と停止を別ボタンにしない
4. **常設ボタンは「会議中に3秒以内に押す必要があるもの」だけ**。残りは各ペインの「…」へ

| ID | 仕様 | テスト |
|---|---|---|
| S31-1 | **逐次通訳の主コントロール=発話ドックの通訳ボタン**(`InterpretButton`)。従来は操作がホットキーのみでUIに存在せず、マウスだけで通訳を始める経路が無かった(原則2違反)。**トグルスイッチにしない**: トグルは「持続する設定/モード」の語彙で同時通訳がそれに当たる。逐次通訳は「開始→送出で1件が完成する有限のトランザクション」=アクションなので押しボタンで表し、押し込み表現(`.phase-recording`)が進行中を担う。**クリック=開始/送出(シングル)**、**押しっぱなし=離すと送出**(`PTT_HOLD_MS`をキーボードと共有)。ジェスチャはキーボードと非対称でよい(マウスは狙って押すので誤爆せず、Fnキーは常時手が乗るためダブルタップを維持しないと会議中に生声が切れる)。GUI操作は`SPEAK_PTT`でmainの同一状態機械(`onHotkeyTap`/`onPointerHoldStart`/`onPointerHoldEnd`)へ入り、経路を二重に持たない。ボタン横に**設定連動のキーバッジ**(`pttBadgeLabel`)を出し、`AppStatus.pttReady=false`(入力監視の権限なし/ヘルパー起動失敗/キー未設定)なら`pttFallbackReady=true`の時だけ`⌥Space`へ倒し、未登録時はクリック操作を示す | `pttBadge.test.ts`+実機 |
| S31-2(v4) | **同時通訳は高性能クラウド専用**。local時は操作を幽霊的に残さず、開始の隣の「ブースト」が明確な入口を担う。ブースト選択中は同時通訳switchを常設し、Listen前とcloud不成立中だけdisabled+理由を示す。ONは翻訳AI音声の相手への送出、OFFは自分の言葉で話す状態であり、いずれもBoostのcloud文字起こし・翻訳・議事録は継続する | `headerPerformanceMode.test.tsx`+`commercialAdmission.test.tsx`+`commercialHeaderUx.e2e.ts` |
| S31-3(v3) | **議事録の任意タイミング更新**: 議事録パネルヘッダの「全体を更新」(`MINUTES_REFRESH`→`refreshLiveMinutesNow()`)で、S30-13の猶予・間隔を無視して確定segmentから根拠付き台帳を即時再構築し、右パネルへ反映する。生成済み表示は入力へ使わない。**ファイルは書かない**(保存は「詳細議事録」の役割)。常設ボタンを増やさないため低頻度の「コピー」は…メニューへ寄せる | `liveMinutesCoverage.test.ts`+実機(目視) |
| S31-5 | **用語統一「録音キー」→「通訳キー」**: Listen中は自分の声も常時書き起こされており「録音」は事実と齟齬がある(「今まで録っていなかったのか」という誤解を生む)。このキーが始めるのは録音ではなく通訳。ボタン・設定ラベル・ツールチップ・権限メッセージ・ドキュメントを全面的に揃える。アイコンもただのマイクではなく**通訳マイク**(マイク+双方向の変換矢印=`InterpretMicIcon`)にして、録音一般との区別を絵でも保つ | typecheck+実機(目視) |

## G. 処理モード・エンジン選択

### S20. ローカル完結モード
**2026-09-04 S62改訂**: ローカルSTTは導入済みexact localeのApple SpeechAnalyzerを優先し、
不成立はWhisper。翻訳・議事録・読み上げはApple純正(FM/Translation/AVSpeech)。
初回Whisperデータ準備もUIで隠さず、Apple不成立時の常時縮退を保つ。

| ID | 仕様 | 検証 |
|---|---|---|
| S20-1(v5) | **端末内標準と会議単位override**: `UserSettings.processingMode`は旧版読込互換の内部値であり、Settingsの選択項目でも新しい会議の既定値でもない。fresh/legacyとも会議overrideなしはlocalで始め、HeaderのBoostだけが現在の会議にin-memoryのcloud意図を与える。逐次通訳中の変更は発話scopeのprovider/sessionを固定したまま、そのidle終端へcloud detachとlocal provider反映を一括保留する。保留値は会議mode generationを持つ。後着Boostはpreflight成功時だけ新generationをcommitして旧Local保留を失効させ、待機中の後着Localまたは拒否されたBoostでは受理済みLocalを保持する。`JIDO_PROCESSING_MODE`はE2E専用の逃がし弁 | `meetingProcessingMode.test.ts`+`localStack.test.ts`+設定UI/typecheck |
| S20-2(v2) | **プロバイダ選択マトリクス**: cloudは実効性を検証したOpenAIキー→Apple FM→null。localはキー有無に関係なくApple Foundation Models固定(`selectLlmPlan`は`'openai' \| 'apple-fm'`の2値)。FM不可(Apple Intelligence無効等)はnullとし理由をUIへ案内する(S30-1) | `localStack.test.ts`(4象限)+`npm run test:listen:local` |
| S20-4(v3) | **localでのlive通訳は廃止**: 旧local `simul`/`SayStreamTts`経路はS30-6でsuperseded。端末内モードの`startLive`は音声effectを開始せず理由を通知し、逐次通訳と議事録は継続可能。同時通訳は会議単位ブースト後のcloud経路だけで使う | `localStack.test.ts`+`npm run test:e2e:local`(V8) |
| S20-5(v2) | **文単位ストリーム合成**: `SayStreamTts`は注入されたTtsProvider(現在はAppleTts一本=S30-4)を文分割純関数で区切って直列合成し、チャンクごとにWAVヘッダを除去した24kHz PCM16 monoを流す | `localStack.test.ts`(ja/en/zh・flush) |
| S20-9(v3) | **E2E翻訳受入とlocalプロファイル**: V1/V2翻訳はcloud/localとも必須で、STT不成立・翻訳不可を成功へ変換しない。`done`状態の訳文が固定fixtureの予算レビュー・来週金曜日を保つことを検査し、空・誤言語・既知の否定/拒否を拒む。同じfixture判定を`test:translate`でも使う(汎用の意味品質採点ではない)。`JIDO_E2E_PROFILE=local`は`JIDO_PROCESSING_MODE=local`を伝搬し、Apple Foundation Modelsのhelper/probe不可なら即fail、`AppStatus.llmEngine=config.appleFm.label`も検査する。V8のlocalはS30-6のlive開始拒否、cloudは`DebugState.liveEngine=simul`を実値で検査する。localチェック名には`[local]`を付ける | `e2eProfile.test.ts`+`translationSmoke.test.ts`+`npm run test:e2e:local`(実機) |
| S20-10 | **オフライン完走証明**: `npm run test:e2e:local:offline`はseatbeltで外向きnetworkを拒否しlocalhost/unixだけを許可する。`JIDO_E2E_OFFLINE=1`時は冒頭でOpenAI models endpointへの3秒fetchが失敗することを`[offline] external egress blocked`として必須判定し、成功時はfailする。loopback上のWhisper/Apple FMヘルパー/debug APIの到達性は通常の起動・E2Eチェックで検証する | `offline.sb`レビュー+PM実機実行 |
| S20-15(v2) | **LLM切替中表示**: `refreshProviders`は再検出開始時に`llmEngine`/`llmLocal`を空にして「翻訳エンジンを切替中…」を即時表示し、完了時に新エンジン名で上書きする。多重起動による表示不整合はS6-12(単一インスタンスロック)が機構で防ぐ | 実機UI確認(切替両方向) |
| S20-17 | **E2Eハーネス頑健化(実地2026-08-11)**: (a) V11 speaking中チェックはV1/V5と別のen3文言(sales/conference/autumn系)を使う。enPcm再利用だとV8 liveでAIが発話するjaPcm英訳と語彙が重なり(実測containment 5/9=0.556≥閾値0.55)、確定がS19-1のAI送出窓+tail内に入った場合にdrop-echoへ誤爆してフレークする(症状: remote finalsEmittedが増えず`no remote final while phase was forced to speaking`)。(b) dev-app終了時の子孫プロセス探索は`/bin/ps`(setuid rootのためseatbelt配下でexecがEPERM)ではなく`pgrep -lP`のBFSで行う。旧実装はoffline実行でps失敗→掃除を丸ごとスキップ→Electron孤児が8299を塞ぎ、後続runがpreflightで全滅した。(c) 失敗調査用に`JIDO_E2E_DEVLOG=<path>`でdevアプリ全ログを保存でき、`JIDO_E2E=1`時はSTTエンジン選択・final・gate/arbiter判定・whisper所要msを`[dbg]`で出力する。(d) **V11のme確定判定は「新セグメントID」を要求しない**(実地2026-08-14): R17結合が働くとme確定は既存IDへのテキスト追記として現れる(meレーンVADが床ノイズでinSpeechロック→25s強制分割チェーン→gap=0で常時結合。localはS30-6でliveを通らずS17-7の結合リセットが無いため常時失敗だった)。V11でしか注入しないja2文言のテキスト一致+isFinalで判定する(AP-21) | `logArbiter`のcontainment実測+`test:e2e:local:offline`連続実行(2回目が起動できること=掃除の検証)+(d)は`test:e2e:local`全緑 |

### S28. 音響エコー抑制
| ID | 仕様 | テスト |
|---|---|---|
| S28-1 | **同時通訳マイクの音響AEC(opt-in)**: `audio-feed`第4引数`1`でApple VoiceProcessingIO取込(同一出力デバイスに鳴る他アプリ音声=会議相手音声・AI音声のスピーカー漏れをマイク信号から打ち消す。Kanary/FaceTime同方式)。AGCは自前ゲインと干渉するため無効化。`config.speak.live.voiceProcessing`(既定false=S7-19(v2)のraw取込を維持)、`JIDO_VOICE_PROCESSING=1/0`で強制。**フェイルオープン**: VPIO起動2秒以内の異常終了はVoiceAgentがraw取込へ自動縮退して継続。既定ONへの昇格は実機A/B(スピーカー再生環境でS19-1 drop-echo発生数と訳質を比較)の結果で判断する。ヘッドレス環境ではVPIO初期化が進まないことを実測済み(TCC/デーモン依存)——実機アプリ文脈での検証が受け入れ条件 | `voiceAgent.test.ts`(引数・縮退)+実機A/B(未) |

### S30. ローカル端末内スタック
ローカルモードの翻訳・議事録・読み上げをmacOS内蔵AIへ一本化(2026-08-11): 旧STT=SpeechAnalyzer(S27)、
字幕翻訳=Translation、LLM(議事録・逐次整形・simul翻訳)=**Apple Foundation Models
(Apple Intelligence)**、TTS=AVSpeech。
**改訂(2026-09-04 S62)**: 旧SpeechAnalyzer実装の撤去判断は維持しつつ、偽無音注入を持たない
modern streaming後継を追加。**ローカルSTTはApple優先、whisper.cpp縮退**。
縮退レーン(Qwen/llama.cpp・Ollama・Kokoro・say)とモデルDL機構は全削除する。
**訂正(2026-09-04 S62)**: 追加ダウンロードゼロではない。Appleは言語別Speech asset、Whisperは
`ggml-large-v3-turbo.bin`(large-v3-turbo、約148MB)を要する。Whisperは`auto`・asset未導入・非対応・起動失敗を
必ず受けるため、modelは**必須縮退資産**([AP-06](ANTIPATTERNS.md#ap-06))。
OD-4により初回起動時にバックグラウンドで`userData/models`へ自動取得する。
DL中も録音とAudioJournalは開始し、checksum検証後のみatomic配置してSTTが合流する。
Windows展開を見据えた抽象は作らない(Mac一本化決定に従う。必要になった時に別途設計)。

| ID | 仕様 | テスト |
|---|---|---|
| S30-1 | **llm-appleヘルパー+OpenAI互換アダプタ**: `scripts/llm-apple.swift`→`vendor/bin/llm-apple`。`probe`=Apple Intelligence可用性(`{available,reason}`。reason=appleIntelligenceNotEnabled/modelNotReady/deviceNotEligible/osTooOld)。`serve`=NDJSON要求`{id,system,prompt[,maxTokens,temperature,structuredOutput]}`→ストリーミング応答`{id,delta}`*→`{id,done}`(失敗は`{id,error}`)。議事録の`structuredOutput=minutes-v1`だけは`@Generable`型付き生成を使い、途中snapshotを連結せず、型の完成を検証した最終JSONを一度だけ返す。空deltaは進捗としてinactivity期限を更新する。型付きsnapshotの低頻度更新を許容するため、この形式だけinactivity猶予を通常の3倍とする。形式未指定の既存streamは互換維持。要求ごとに`LanguageModelSession(instructions:)`を新規作成、`{id,cancel:true}`で生成中断、起動時prewarm、stdin EOFは実行中ジョブをドレインして終了。TS側`AppleFmClient`はOpenAI SDKの使用面(`chat.completions.create`、stream両対応)だけを実装した`Llm.client`アダプタである。messages→system統合+prompt結合を行うが、`maxPromptChars`超過は生成前に明示失敗し、先頭を黙って切り詰めない。意味を知る各consumerが上限内へ分割する。ストリーム中断(barge-in)とinactivity timeoutはcancel送出し、放棄したnative生成を残さない。可用性理由は`fmReasonMessage`でユーザー向け操作案内へ変換。**既知挙動**: FMは同一プロンプトでも稀に`unsupportedLanguageOrLocale`を返す(E2E実測)。simulレーンはIncrementalTranslatorのdirty追走+S16-7(非fatalで破棄しない)で自己回復する | `appleFm.test.ts`(純変換、超過拒否、フェイクヘルパーでアダプタ形状)+`llm.test.ts`(理由文言)+`npm run test:listen:local` |
| S30-2 | **LLM選択の2値化**: `selectLlmPlan`は`'openai' \| 'apple-fm'`。local=常にapple-fm、cloud=検証済みキーでopenai・キー無し/無効はapple-fmへフォールバック(旧Ollamaプローブ削除)。`llmLocal`(S29-1のセキュア/ハイクオリティ表示)は実プロバイダから導出のまま | `localStack.test.ts`(4象限) |
| S30-3 | **字幕翻訳のApple一本化**: localモードの`this.translator`は`AppleTranslator`のみ(LLM非依存=FM不可でも字幕翻訳は動く)。一時失敗は同一要求をAppleで1回だけ再試行し(再試行前のensureChildで死んだ常駐プロセスは自動再起動)、それでも失敗ならエラーを上げてlistenが翻訳エラー表示する。sourceLang不明は`source:"auto"`+candidates=`config.appleMt.languages`値でヘルパーの言語検出に委ねる(LLM縮退なし)。資産未導入・未対応・言語識別不能・取消は同じ要求を再送せず型付き理由を返す。生成された短文は同じ節の生成本文languageContextを補助に使い、原文の言語や導入済み言語で強制しない。十分に判別できる本文の言語は文脈で上書きしない | `appleMt.test.ts` + `appleMtLanguageContext.test.ts`(auto候補・再試行・R23 zhペア) |
| S30-4 | **TTSのApple一本化**: `createLocalTts()`=`AppleTts`直結(ルータなし)。probeはロケール別の導入済み最良声(premium>enhanced>compact)を返しそのまま使う=**compact声でも動作**(品質ゲート撤廃。高品質化はOS設定→アクセシビリティ→読み上げコンテンツからの手動DLをセットアップ画面が案内)。cloudのキー無しフォールバックもsayではなくAppleTts。live文単位合成は`SayStreamTts(AppleTts)`=`apple-tts-stream` | `appleTts.test.ts`(選択固定)+試聴ベンチ`/tmp/jido-tts-bench` |
| S30-6 | **同時通訳はクラウド専用**: ローカルモードでは`startLive`が開始せず理由を通知する(オンデバイスLLMでは同時通訳のパフォーマンスが出ないためのユーザー仕様決定 2026-08-11)。ヘッダーのトグルもlocal実効時はdisabled+理由tooltip。逐次通訳(通訳キー)はlocalでも提供する。E2E localプロファイルのV8は「開始が拒否されidleに留まる」検証へ置換 | `npm run test:e2e:local`(V8 live拒否)+実機UI |
| S30-7(v2) | **逐次通訳AI音声の送出保証**: 逐次AI音声は仮想マイクへ**実信号として**届くこと(無音・未送出を「送信成功」と誤認しない)。v1はrenderer blob再生の生命線としてCSP `media-src blob:` を要求していたが、S33-4bで再生がmainネイティブへ移設され、**S33-4cでblob:をCSPから撤去**(rendererにメディア使用ゼロのため。復活条件と再発事故の形はindex.htmlのコメントとAP-04/AP-22)。(a) 送出TTSバイト数`ttsAudioBytes`の`/state`公開、(b) E2E/デバッグ時の`[dbg]`ログはv1から継続 | `npm run test:e2e:seq`(ja→en/en→ja/zh→ja。仮想マイク実信号peak>0.012+ai音声バイト増。**CSP変更時は必ず実行**) |
| S30-8 | **ガードレール拒否文を発話しない**: オンデバイスFMは会議の普通の発言でも安全ガードレールが誤作動し拒否文を返すことがある(実測: 「デフォルトでOS標準のものを使いたい」相当の内容で `I'm sorry, but I cannot provide a response to this request as it is inappropriate and offensive.`)。通訳は訳文をそのまま相手へ読み上げるため、純関数`looksLikeRefusal`(@shared/llmOutput)で拒否の定型を検出し、検出時は**自動送話を止め、原文と翻訳失敗・未送出を発言ログに残して通知**する(2026-09-10 OWNER承認、旧原文読み上げは撤回)。空応答・翻訳例外・エンジン利用不能も同じ終端とし、S66-2の再試行へつなぐ。謝罪を含む正当な訳文(「申し訳ありません、遅れました」等)は通す | `llmOutput.test.ts`+`speakRecovery.test.ts` |
| S30-9 | **レーンごとに独立プロセス(設計原則の徹底)**: 相手ch聞き取り・自分ch聞き取り・翻訳・議事録は互いをブロックしないよう別プロセスで並行させる。STTは既に分離済み(当時: 相手=stt-apple / 自分=whisper-server :8179, S1-9。現在はS32-1)だったが、**翻訳が単一プロセス共用**かつ**逐次通訳の翻訳が議事録と同じFMプロセス**を使っていたため、議事録生成中に逐次通訳の初回トークンが0.6秒→**19.4秒**へ悪化し「翻訳中のまま出ない」事故になった(実測2026-08-11)。対処: (a) `AppleMtOptions.lane`でレーン別の常駐プロセスを持つ(`listen`=相手ch字幕 / `speak`=逐次通訳)、(b) localの逐次通訳の翻訳は**FMではなくspeak専用Apple Translationプロセス**を使う。cloudは従来どおり文脈・スタイル注入のLLM Rewriter | `npm run test:e2e:seq`+競合実測(修正後: 逐次1.5s/議事録1.7s/字幕2.3sが並行) |
| S30-10 | **FM出力の上限**: `config.appleFm.defaultMaxTokens`(既定700)を呼び出し側未指定時に必ず適用し、議事録の根拠抽出は1チャンク1200、プロファイル蒸留は800を明示する。Live/詳細議事録はS49の根拠付き要約を使い、localは原文chunkを最大1,000文字かつ推定450 token、出力は900 token以内。nativeの型付きschemaを注入する。完走しないchunkは指定言語の未要約通知と原文参照IDを残し、原文本文を議事録へ混ぜず、成功cacheにも入れない。無制限だとFMが敷衍を続け(実測: 議事録1回で19.3秒・3392文字)、CPUと自身のプロセスを長時間占有する | `appleFm.test.ts`(既定上限の付与)+`minutesGeneratorEvidence.test.ts`+競合実測 |
| S30-11 | **終了と画面異常の可観測性**: (a) `before-quit`の片付け(議事録保存・既定入力の復元)は最大8秒で打ち切り、cleanup/期限の後はpinned Nodeのdirect-exit境界で必ずmain processを終了する。`app.exit`/`process.exit`/SIGTERMはattached inspectorやnative teardown hookを同期的に待つactual packaged再現があるためterminal oracleにしない。旧実装は`preventDefault()`後の非同期連鎖が1つでも固まると exit に到達せず、**窓を閉じてもプロセスとヘルパーが残るゾンビ状態**になった。(b) `render-process-gone`/`unresponsive`を記録しユーザーへ通知する(従来は無記録で「アプリが落ちた」の切り分けが不能だった)。(c) rendererのerror/warningコンソールはJIDO_DEBUG時も本文を転送せず、levelと文字数だけをmainに残す | `quitGuard.test.ts`+`debugPrivacy.test.ts`(期限切れで必ずexit・exitの一意性・片付け失敗/同期例外でも終了+コンテンツ非保持)+`commercial-100-packaged-journey.ts`+実機(⌘Q後にプロセスが残らないこと) |
| S30-12 | **LLM出力の正規化と描画の隔離(実地事故 2026-08-11)**: LLMはスキーマを指示しても要素の形を守らない(実測: LiveMinutesの`actionItems`を文字列でなく`{task, deadline}`/`{content}`で返す)。旧実装は`as string[]`の型アサーションで素通しており、rendererのReactが `Objects are not valid as a React child` を投げて**ツリー全体がunmount→画面が真っ暗**になった(会議中にコクピットが消える致命事故)。対処: (a) main→rendererの関門で純関数`normalizeLiveMinutes`(@shared/liveMinutes)が要素ごとに実型を検査し「担当: 内容(期限)」形式の文字列へ落とす(型アサーション禁止)、(b) 発言ログ・議事録パネルを`ErrorBoundary`で包み、壊れた値が来てもパネル単位で切り離して通訳・字幕は動作継続する | `liveMinutes.test.ts`(実地入力の再現含む)+ErrorBoundary目視 |
| S30-13 | **議事録の生成ペース(ユーザー決定 2026-08-11)**: 旧実装は確定発言のたびに4秒デバウンスでオンデバイスLLMを走らせ、会議中ずっと生成が続いて端末が重くなっていた。`config.liveMinutes`で (a) Listen開始から`startDelayMs`(既定5分)は生成しない(序盤は材料が乏しく幻覚も出やすい)、(b) 以後は`intervalMs`(既定5分)に1回だけ更新、(c) 実行中の再入は積み上げず次周期に委ねる。`refreshLiveMinutesNow()`(UIの即時更新)は猶予と間隔を無視して即時生成する。書き出しは別のLive更新を起動しない | `liveMinutesSchedule.test.ts`+実機(会議中の負荷) |
| S30-14改 | **仮想マイクはNinjaMicが主経路、BlackHoleは非常口(ユーザー決定 2026-08-12)**: 候補は`['NinjaMic 16ch', 'BlackHole 16ch']`の順。**BlackHoleを同梱・自動導入しない**理由はGPL-3.0(頒布リスク。ARCHITECTURE §12c)であって「使わせない」ではない。**NinjaMicが入らない/壊れた端末で、ユーザーが自分でBlackHoleを入れれば通訳音声は相手へ届く**。旧v1(2026-08-11)は候補をNinjaMic1つに絞ったが、これは非常口ごと塞いでいた。**再発防止の要は候補の数ではなく順序と単一解決関数**である。仮想マイクが2つ入っている端末では「アプリは片方へ再生/診断と会議アプリはもう片方を参照」という食い違いが起き、AI音声が届かないのに原因が見えない事故になった(実測: 相手が聞く音の録音が25分間RMS=0)。旧デバッグ用仮想マイク録音はS9-6で廃止済み。候補外の仮想デバイスしか無い端末は「仮想マイク未検出」として扱い、勝手に別デバイスへ流さない。明示指定は`JIDO_VIRTUAL_MIC`で上書き。**同梱側の機構**: インストーラが導入するpkgは`vendor/drivers/NinjaMic.pkg`だけ(`packaging.test.ts`が宣言を、`npm run preflight:dist`が実体を検査し、`vendor/drivers`にBlackHoleのpkgを置くとビルド前に落ちる)。コード内の`BH16`表記は歴史的名称として互換維持 | `virtualMic.test.ts`(両方入り→NinjaMic優先/NinjaMic無し→BlackHoleへ解決)+`packaging.test.ts`+`npm run preflight:dist`(GPL pkgを置いてexit 1を確認済み)+`audioPlan.test.ts` |
| S30-15 | **FMもレーン別プロセス(S30-9の適用範囲を議事録系へ拡張)**: `getLlm(lane)`は**laneが必須**(既定値を作らない)。新しい消費者が無意識に他レーンへ相乗りして「重い生成がリアルタイム処理を待たせる」事故を再発させないための型による強制。レーンは`subtitle`/`speak`/`live`/`live-minutes`/`minutes`/`distill`で、localではレーンごとに別の`llm-apple`プロセスを持つ(`getAppleFmClient`が登録簿。同一レーンは使い回し)。プロセス生成は遅延なので使わないレーンは無コスト。**無操作`config.appleFm.idleShutdownMs`(既定90秒)でレーンのプロセスを停止**し、常駐を増やしっぱなしにしない(次の要求で自動再起動)。`will-quit`で全レーンを畳む。cloudは従来どおり単一のOpenAIクライアント(ネットワーク越しで分離不要)。実測: 確定議事録(4.1秒)の生成中にリアルタイム議事録1.35秒・逐次通訳1.35秒が並行完了。**寿命境界**: 同じレーンへの同時初回要求は一つの起動を共有する。終了時は起動待ち・実行中要求を即時失敗として回収し、古いプロセスのstdout/exit/errorが再起動後の要求へ作用しない。ready待ちの呼出元取消は他の呼出元を止めず返り、ready timeout/pipe error後は次の要求で再起動できる（`appleFmOwnership.test.ts`）。**T128**: Listenのスレッド/セッション初期化(`resetConversationState`)は世代ガード済みの`live-minutes`レーンLLM(`minutesLlm`)を保持したまま生成器だけを再生成し、reset経路でレーン所属が字幕レーンへ変わらない | `appleFm.test.ts`(レーン別インスタンス・同一レーン再利用・未使用レーンは非起動・アイドル停止・停止後の再起動)+`listenMinutesLane.test.ts` |
| S30-16 | **配布物の棚卸しと機構的な検証(AP-17/OD-4)**: `scripts`は実行時に要るものだけへ絞り、ネイティブhelperと話者埋め込みモデルを同梱する。Whisperlarge-v3-turboモデルは`extraResources`から外し、初回起動で`userData/models`へ自動取得する。`packaging.test.ts`が宣言を、`preflight:dist`が同梱資産実体を守る | `packaging.test.ts`+`whisperModelDownload.test.ts` |
| S30-17(T72/T73) | **アイドル停止を翻訳・TTSへも適用(S30-15の適用範囲を広げる)**: FMだけが`idleShutdownMs`でプロセスを畳み、`AppleTranslator`/`AppleTts`は`dispose()`まで常駐し続けていた(CORE-0「片側だけ直した」状態)。TTSも起動を同時要求で共有し、取消/終了は開始前の声の照会・ready待ち・合成中の要求を失効させる。古いstdout/exit/errorは新プロセスへ作用せず、ready timeout後は次回に再起動する（`appleTtsOwnership.test.ts`）。両者に`config.*.idleShutdownMs`(既定90秒)を追加し、実行中の要求が無くなったら常駐プロセスを終了する(次の要求で`ensureChild`が自動再起動)。レーン分離でプロセス数が増えるため、使っていないレーンを畳むのは分離とセットの作法。翻訳側はレーン別インスタンスとアイドル停止のテストが**存在しなかった**ため併せて追加した(実装だけあってCORE-1の機構的裏づけが無い状態の解消) | `appleMt.test.ts`(レーン別・アイドル停止・停止後の再起動)+`appleFm.test.ts` |
| S30-5 | **旧汎用モデルDL機構の撤去**: `config.localAssets`・`LOCAL_MODELS_*`・旧多モデルUI・不要依存は戻さない。例外はOD-4のWhisper単一artifact取得だけで、URL/hash/配置先/retryを`WhisperModelManager`が所有する | typecheck+`whisperModelDownload.test.ts` |
| S30-16改 | **配布検証の関心分離(AP-18)**: `packaging.test.ts` が `extraResources` の実体存在を `existsSync` で検証しており、`.gitignore`対象の `vendor/**`・`data/models` が無いworktree・クリーンクローン・CIで**必ず失敗**した(worktree並行が標準運用のため事実上いつでも赤)。**宣言の正しさ=ユニットテスト / 実体の存在=`npm run preflight:dist`** へ分離。テスト側はビルド時生成資産を「1つでも揃っていれば全部揃うことを要求」の条件付き検証にした。撤廃資産・タイポの検出力は不変(注入試験で確認) | `packaging.test.ts`(worktreeで緑)+`npm run preflight:dist` |

### S32. クラウドSTT主経路(2026-08-14、端末内はS62で改訂)
2026-08-14の実声A/Bを受け、**BoostのSTTはOpenAI Realtime transcriptionを正**とする。
S69-2の言語別選択を優先し、Apple対応言語のBoost・端末内・Boost縮退はS62のApple優先・Whisperフォールバックとする。旧Apple実装の撤去は
S32-3の履歴であり、後継は偽無音注入や`auto`強制を持たない別実装である。
サービス上の位置づけはS61で改訂し、**端末内=日常の標準、クラウド=意図的な高性能ブースト**とする。
> 前提(CORE-0b): この章の決定はすべて「実声A/Bでクラウドの品質が明確に上」という計測に
> 依存する。モデル改定等でこの前提が変わったら選択規則(S32-1)から再検討する。

| ID | 仕様 | テスト |
|---|---|---|
| S32-1 | **クラウドSTT主経路+選択純関数**: クラウドのSTTは`OpenAiRealtimeStt`(`src/main/pipeline/stt/openaiSpeech.ts`、WS `wss://api.openai.com/v1/realtime?intent=transcription`)。session.updateは`{type:'transcription', audio.input.format=audio/pcm@24k, transcription.model/language, turn_detection:server_vad}`。partial=`conversation.item.input_audio_transcription.delta`(item_id別に累積)、final=同`.completed`(**サーバのtranscriptが正**。delta累積で上書きしない)。completedの言語は旧`language`と現行`languages:[{code}]`の両形を受理する。話者推定と並べ替えの音声時刻は`input_audio_buffer.speech_started.audio_start_ms`/`speech_stopped.audio_end_ms`を正とし、これらが欠落した場合だけ送信済み音声時間へ縮退する。completedはturn間の到着順が保証されないため、S1-13/14でitem/session照合と音声時刻整列を行う。音声は16k正規形→`resample16to24`→base64 append、PTT flushは`input_audio_buffer.commit`。モデルは`config.openaiStt.models`(既定`gpt-4o-mini-transcribe`/品質`gpt-4o-transcribe`、`JIDO_STT_CLOUD_MODEL=quality`で切替)。**選択は純関数`decideSttEngine({engine, mode, cloudActive})`**。start失敗・セッション途中のWS断はフェイルオープンでwhisperへ縮退。`JIDO_STT_ENGINE`の逃がし弁は維持し、E2EはlocalWhisper強制。**CORE-4**: languageは必ず明示し、'auto'だけをフィールド省略へマップ。**CORE-1**: 相手ch・自分ch・逐次通訳(Speak)はそれぞれ別WSセッション。S27-1の無音キープアライブは移植しない | `openaiSpeech.test.ts`+`transcriptAssembler.test.ts`+`sttFailOpen.test.ts`+実機スモーク`scripts/experiments/openai-stt-smoke.ts` |
| S32-2(v2) | **PersonalのBoost入場証明**: `@shared/cloudHealth`のunknownは利用可能にしない。`src/main/cloudHealth.ts`は保存済みAPI keyをBearerに持つauthenticated GETの2xxだけをreadyとし、401、無認証の到達、キー未設定、offline、probe前はLocalのままとする。Headerはcloud healthを直接再解釈せず、`MeetingProcessingState`からの単一presentationのみを表示する | `cloudHealth.test.ts` + `cloudCredentialTransition.test.ts` + `cloudSttS39.test.ts` |
| S32-3(v2) | **旧Apple STT撤去と後継境界**: 2026-08-14に偽無音keepalive・会議開始時asset取得・言語境界不備を持つ旧実装を撤去した判断は維持する。2026-09-04の後継はS62として新規実装し、当時のフェイルオープンと後段ゲートを維持しつつ、導入済みexact localeだけを選ぶ | `appleSpeech.test.ts` + `sttFailOpen.test.ts` + `translationStateResend.test.ts` |
| S32-4(v10) | **単一状態union**: raw axisをcomponentごとに換算せず、mainが`local / boost_admitting / boost_ready / boost_starting / boost_active / boost_degraded / boost_leaving`を正規化する。`boost_active`は必須core laneが全てcloudのときだけ許可し、初回確立失敗はLocal、active後の障害はBoost degradedと区別する。Header主要statusはlaneを列挙せず1文+1 actionとし、lane snapshotは詳細面と機構検証に限る。同時通訳のstarting/on/stopping/off/recovery-requiredと現在featureの残量もこのunionから投影する。Relayはprocessing ownerがeffect capabilityを受理するまでPCMを保留し、Personal/BYOK直結もListen journalをtransport-ready sessionへ流さず、同じstate revision / meeting generation / intentの`boost_active`公開後だけ解除する。OFFは開始待機を含む後着effectをgenerationで無効化し、進行中の逐次・同時発話、STT/realtime/TTS、AI残音、route、cloud provider、relay client、進行中session POST、server active再照合、late / lost 201 reservation、retryの停止receiptが揃ってからLocalを公開する。cleanup失敗時は`boost_leaving(cleanup=retry_required)`で同じsession identityを保って再試行を許し、Local表示を先取りしない。authority lossは既存cleanup leaseを失効させ、cleanup-only tokenによるDELETE / active照合receiptの完了後にだけtombstone→account-invalidated→terminal Local / signed-outを公開する。Commercial UI previewはruntime secret欠落をPersonalへ誤投影せず、fake configured / in-memory readyを持つeffect-zero fixture relayで本番と同じowner capability chainを通り、main直書き迂回・network・音声転送・予約・課金を0とする | `processingState.test.ts` + `processingStateOwner.test.ts` + `meetingProcessingMode.test.ts` + `languageRuntime.test.ts` + `listenThread.test.ts` + `speakRecovery.test.ts` + `relay.test.ts` + `commercialAdmission.test.tsx` + `commercialBootstrap.test.ts` + `headerPerformanceMode.test.tsx` + `commercialHeaderUx.e2e.ts` |
| S32-5 | **Whisperは将来対応**: モデルmanagerの製品bootstrap、需要時取得、再取得UIを停止し、旧再取得IPCは副作用なし。通常起動・会議・逐次・同時通訳・障害回復でWhisperのDL/hash/server起動を行わない。配布appと現行artifact factoryはWhisper native資産を同梱・取得しない。既存ローカルmodelや履歴は削除しない。単独研究用の実装・回帰は現行製品の到達経路から分離して保持する。 | `appleOnlyPolicy.test.ts` + `sttFailOpen.test.ts` + `prepareSpeechLanguages.test.ts` + `languagePreferencesRace.test.ts` |

### S37. Edition別配布ビルド(P-09 / T97)

| ID | 仕様 | テスト |
|---|---|---|
| S37-1 | **Personal / Commercialは共通コアと共通UIを正本にし、compile-time adapterだけを分ける**。既定の`npm run build`はPersonal、配布可能な`.app`は`npm run build:personal` / `npm run build:commercial`でそれぞれ`dist/personal` / `dist/commercial`へ生成する。electron-viteの`@edition/main`・`@edition/renderer` aliasは選択editionの入口だけを解決し、Rollup pluginが全chunkのmodule graphを検査する。Personal graphに`src/main/commercial/`または`src/renderer/src/commercial/`が混じればbuildを失敗させる。差分はBYOK対managed API、認証、料金、権限を表すedition adapterへ閉じ、状態union、presentation selector、meeting/audio/language/UI componentをedition別に複製しない。PR CIは両editionのcompile、共通状態・表示test、bundle検査を同じrevisionで必須化する。前提(CORE-0b): Personalはserver不要のBYOK直接続を、Commercialの認証・課金・relay実装の進捗や障害から隔離するため、実行時フラグではなくcompile-time分離にする。T98/T99の商用コードは必ず上記commercialディレクトリ配下へ置く | `test:edition-parity`+`packaging.test.ts`(コマンド契約)+`build:compile:personal` / `build:compile:commercial` |
| S37-2 | **`preflight:dist`はeditionを実成果物で検査する**。共通configはedition runtimeをimportせず、editionの識別は既存adapterとbuild manifestが所有する。build成功だけで起動済みとせず、両版の実Electron first windowまで確認する（循環依存の反例は`liveMinutesUsability/ liveMinutesCoverage.test.ts`の禁止importと`uiLanguage.e2e.ts`）。main/rendererが出力するedition manifestのeditionとCommercial module listを照合し、Personalでは商用module 0件かつ`jido-commercial-edition`不在、Commercialでは商用moduleありかつPersonal BYOK設定marker不在を要求する。manifestは相対module IDだけを保持し、開発者の絶対パスを配布物へ入れない。配布前はnative helper/model/driver実体も含む通常preflightを使い、clean CIは`--bundle-only`で同じbundle契約だけを検査する。 | `packaging.test.ts`(両edition相互marker変異)+`npm run preflight:dist -- --edition=personal\|commercial [--bundle-only]` |
| S37-3 | **料金・利用状況UIはpresentationだけをedition共通化する(P-10)**。共有`AccountBillingSurface`、固定copy、formatter、純粋な`billingReducer`、型付き`AccountBillingGateway`を単一実装にし、同じfixture stateではPersonal/CommercialのDOM・accessibility tree・visualを一致させる。Personal adapterはCommercial main/IPC/network/shellを一切呼ばず、最終購入操作だけ`unsupported_in_personal`を返し、UIは隣接説明と`aria-live`で必ず結果を示す(silent no-op禁止)。Commercial adapterだけが認証・課金IPCを呼ぶ。実データ、edition marker、最終action result、およびedition固有credential設定(Personal BYOK / Commercial login)はparity対象外 | `billingSurface.test.ts`(共通fixture parity、Personal CTA結果)+`packaging.test.ts`(Personal graph/IPC非混入) |
| S37-4 | **artifact factoryはrelease profileを降格させない**。`personal-invite`、sandbox dependencyの`initial`、live dependencyの`commercial-live-initial`、製品対象の`commercial-100`を別々のclosed profileとする。`commercial-100`/`Commercial100`はrootの`RELEASE-ENVIRONMENT-0.3.json#/commercial100`にbindし、dependencyへ降格してビルド・署名・publishする入力はbroker effect前にrejectする | `artifactFactory.test.ts`(actual root authority positive + downgrade mutation) |
| S37-5 | **ElectronのCommercial権限境界はmain frame固定**。BrowserWindowは`sandbox=true`/`contextIsolation=true`/`nodeIntegration=false`、CSPはdefault denyとし、違うframe/WebContents/origin/pathからの全invokeをhandler前にrejectする。navigation/redirect/new-windowは既定denyで、external openはHTTPSのexact owner-host allowlistのみ。IPC payloadはmainのtyped decoderでboundedにし、renderer/preloadへtoken/keyを返さない | `electronTrustBoundary.test.ts`+`settingsStore.test.ts` |
| S37-6 | **packaged Commercial oracleはbuild directoryでなく`.app/Contents/Resources/app.asar`と隣接Resources/Info.plistのactual bytesを読む**。edition manifest、`commercial-100` identity、login/admission/purchase/support/account/logoutのproduction channel、3 mode、hash検証済みruntime resource、`jidotsuyaku` callback宣言を同時に要求する。全`JIDO_COMMERCIAL_*`を除いたFinder相当起動で実ログイン入口を操作し、Supabase HTTPS authorize URL 1件を`openExternal`直前で捕捉してactual browser/network effect 0を証明する。resource欠落/drift/partial overrideは別の負例でeffect 0へ閉じる。このlocal oracleは署名/notary/live callback journey証拠を代替しない | `commercial100PackagedJourney.test.ts`+`commercialRuntimeConfig.test.ts`+`commercial.test.ts`+`test:e2e:commercial-100-packaged` |
| S37-7 | **CommercialのFinder起動に必要なpublic runtime configとOAuth callback宣言は署名対象artifactへbuild時に固定する**。通常`build:commercial`とartifact factoryの`commercial-100` buildは、root/server authorityのexact bytes+各SHA-256とSupabase publishable keyを入力にし、rootが`configured`かつlive authority全項目がnon-nullで、server projection・publishable-key SHAが一致した場合だけ`Contents/Resources/commercial-runtime-config.v1.json`を生成・同梱する。unconfigured/null/partial/hash mismatch/service-role系keyはpackage前にrejectしresourceを生成しない。runtimeは5個の`JIDO_COMMERCIAL_*` envが**全て無い場合だけ**packaged resourceへfallbackし、root/server exact bytesをresource内SHAで再検証して既存のlive/live整合検査へ通す。envは5個全部が揃うexplicit overrideだけを優先し、partial/mismatch時にpackaged側へ逃げない。customer Commercialの`Info.plist`は`CFBundleURLTypes`で`jidotsuyaku`をexact宣言し、runtimeの`setAsDefaultProtocolClient`+`open-url` handlerへOS callbackを到達させる。artifact factoryはsign brokerより前にresourceの実在/内容とこのplist宣言を再検証する。PersonalおよびCommercial dependency artifactはresource・callback宣言を生成/同梱せず、PersonalはCommercial module/keyも含めない。前提(CORE-0b): publishable keyとpublic endpoint authorityは配布可能だが、token/service-role keyは不可。authorityが未承認の間はbuildを止める方が、全顧客のlogin不能artifactを出すより安全 | `commercialRuntimeConfig.test.ts`+`packaging.test.ts`+`artifactFactory.test.ts`+`commercial100PackagedJourney.test.ts`+`test:e2e:commercial-100-packaged` |

**S26-6b batch intent identity**: renderer/mainはUUID `operationId` + current-history-containedなunique `stamps[]` + typed actionだけを受け渡す。同IDはper-item journalから再開、同IDの別内容はeffect 0で拒否、同内容の新IDは新intentとして実行する(A→B→Aを過去のsuccessで潰さない)。active meetingは常にeffect 0。旧command-content-hash journalは過去successを権威化せず空v2へ有界移行する。検証=`historyMain.test.ts` + `historySidebarBatch.test.tsx`。

### S38. Commercial account minimum UI (T98)

| ID | 仕様 | テスト |
|---|---|---|
| S38-1 | **CommercialのみのPKCE browser login**: deep link callbackは`COMMERCIAL_AUTH_SCHEME='jidotsuyaku'`と`auth/callback`を単一config定数で構成し、state/verifierをmainだけで生成・照合してSupabase token endpointへ交換する。authorize要求の`provider`はconfig定数`COMMERCIAL_AUTH_PROVIDER`(owner裁定=Google)から付け、文字列を直書きしない。access/refresh tokenはElectron `safeStorage`で永続化し、renderer IPCには`authenticated` booleanと表示用profile/残量DTOだけを返す。前提(CORE-0b): PersonalのBYOK経路と認証・課金障害をcompile-timeに隔離するため、Commercial本体は`src/main/commercial/`と`src/renderer/src/commercial/`だけに置く | `commercial.test.ts`(PKCE state不一致拒否、公開stateのtoken非存在)+`build:personal` |
| S38-2 | **残高・同意・購入導線**: Commercial HeaderBarは`GET /api/quota`を30秒周期で表示し、設定内で`/api/me`、`/api/consents/current`/`/api/consents`、`/api/catalog`を表示・操作する。**同意は文面ごと**: 各要求に`document_url`の「文面を読む」リンクと個別の同意ボタンを出し、一括同意のボタンを持たない(法的に分離すべき同意を束ねない=UX §同意)。`document_url`はcheckout URLと同クラスの検証(`validateDocumentUrl`: HTTPS・userinfoなし・APIと同一origin)を通し、落ちた文面は**リンクも同意ボタンも出さない**(読めないものに同意させない)。packはcatalog確認後にmain生成`Idempotency-Key`付き`POST /api/purchases/pack`を行い、返却URLがHTTPS・userinfoなし・portなし・allowlist host完全一致のときだけ外部browserへ開く。serverの`code`はUX-SPEC §12 v1固定copyへ写像し、生のprovider/DB/Stripe errorを画面へ出さない。カード入力UIは作らない。**URL-onlyの旧実装はT98時点のbaselineであり、購入response・冪等回収・完了判定はS38-4が上書きする** | `commercial.test.ts`(allowlist変異、error copy v1網羅) |
| S38-5(v2) | **Logout barrier**: Commercial logoutは最初にauth/purchaseの新規admissionをsealし、実行中HTTPをAbort、購入watchとcurrent relayをterminalにしてからsigned-out tombstoneをdurable保存する。seal後はPKCE/refresh/purchase/browser open/session作成が0。ただし既存reservationのDELETE / active照合だけはrefresh不可のcleanup-only tokenで継続する。strict cleanup receiptの失敗・期限超過ではtombstone / account-invalidated / signed-outを先取りせず、sealedのまま同じsession identityで再試行する。tombstoneは古いencrypted tokenより強く、遅延responseはauth generation不一致でtokenを復活できない | `redesign/commercialLifecycle.test.ts`+`commercial.test.ts`+`billingPurchase.test.ts`+`relay.test.ts` |
| S38-3(v2) | **会議を置換しない共通料金surface**: Headerの残高ボタン、警告/枯渇のpersistent banner、設定内「料金・利用状況」はすべて同じ右sheetを開く。sheetを開いてもmeeting/listening/議事録/言語/AudioJournalは不変で、現在レーン、残高、モード別概算、価格、付与量、失効、非自動更新、法的注意、購入状態を一画面に示す。料金badgeの実効modeはSpeak実行状態だけから決め、`live=simul`、`recording/translating/speaking=consecutive`、`idle=listen`とし、残時間と警告もserverの`estimated_seconds_by_mode` / `warn_level_by_mode`から同じmodeを選ぶ。別modeの最悪警告を現在modeへ複製しない。不正・欠落quotaを残高0へ丸めない。dialog semantics、focus trap、Escape、起点へのfocus return、keyboard-only、`aria-live`、色以外の状態表示、200% zoomを満たす | `billingSurface.test.ts`+`commercialAdmission.test.tsx`+visual/Electron E2E |
| S38-4(v2) | **購入attemptはOpenAPI v0.3のserver状態を正とする**。catalogのstrong `ETag`を確認snapshotとして`If-Match`へ送り、412 `catalog_changed`では再確認に戻す。mainは`purchase_attempt_id`、`Idempotency-Key`、snapshot、期限をterminalまで保持し、同一操作の再押下・browser起動失敗・再起動後も同じattemptを回収する。return/deep link/app focus、cancel page、browser closeはserver stateを変更せず、遅れて届いたcreditを否定しない。owned `GET /api/purchases/{purchaseAttemptId}`と`GET /api/quota`だけで`credited`を確定し、POST URLは直接開かない。初回foreground confirmはowned GET後に1回だけ自動openし、再起動/replay回収は明示REOPEN後の再GETでだけ開く。待機は有限timeoutと手動再確認/support referenceを持つ。checkout URL/JWT/keyをrendererへ出さず、各状態遷移でHTTPS/userinfo/port/host allowlistを再検証する。**v2(T122/T123)**: `purchase_attempt_id`未取得のresumeが412 `catalog_changed`となった場合は永続attemptを破棄し、次回confirmを最新catalogの新attemptとして開始する(旧実装は一律transport_error化で購入導線が恒久固着)。terminal(credited/expired)判定は永続storeのstateのみを正としメモリ複製を持たず、再起動後も初回confirm内で回収→clear→新規開始する。rendererのBillingState書込口は単一dispatcher(純粋reducer)に限定し、push/pull/recheckは単一のwire→event変換(`purchaseStatusEventFromWire`)を通す | `billingPurchase.test.ts`(412、二重押下、再起動、遅延webhook、cancel競合、timeout、URL変異)+`billingReducerWiring.test.ts`+server consumer-contract |
| S38-5 | quota warning/exhaustedのOS通知dedupeはmeetingIdを必須ownerにし、cloud attemptがある会議はactiveEpoch、local-only会議は`local`を第2キーに使う。local会議だけ通知を落とさず、同一meeting/eventのprocess restart後再通知をしない | `billingNotification.test.ts` |
| S38-6 | **support/account lifecycleはstatic copyではなくserver contractの実consumer**。supportはbot-first ticket create/statusのみでstatus tokenをmainから出さない。account export/delete/cancelは型付きIPCとserverのlifecycle authorityを使い、delete成功時は即時にS38-5の全drainを実行する。local meetingはcloud account deleteと結合しない | `commercial.test.ts`+`commercialAdmission.test.tsx` |
| S38-7 | quota/catalogのmoney fieldはJPY/senのnonnegative safe integerだけを受理する。NaN/null/string/negative/fraction/unsafe integerは0へ丸めず応答全体を拒否し、残高0や価格0を表示・購入に使わない | `commercial.test.ts` |
| S38-8 | **初期市場のapp起動funnelはCommercial mainだけが送る**。認証復旧後のproduction起動経路から、process内で固定した`event_id`・`milestone=app_boot`・`occurred_at`だけをbest-effort送信し、失敗再試行でも同じ`event_id`を使う。音声・書き起こし・翻訳本文・汎用payload・secret/token/credentialを含めない。session/purchase/usage/credit lotの計測はserverのdurable fact ownerから導出する | `commercial.test.ts`+server measurement suite |
| S38-9(v8) | **現料金policyの非live境界**: root `pricing-policy.json`が`runtimeAuthority=false`または`liveSaleAllowed=false`の間、Commercialのcatalog/confirm/reopen/status/recovery/deep-link復帰/legalと外部checkout起動はmainと購入coordinatorの二層gateでfail closedにする。購入coordinatorの`saleAllowed`は必須・default denyとし、serverの旧live activation関数もsource gateとDB execute revokeで停止する。UIは旧pack snapshotを条件にせず、通常Commercial経路から明示的な`design_preview`を副作用0で返し、policy `pricing-2026-09-05-owner-8`と機械照合したFree / Personal / Proの3カード、JPY/USD固定価格、月・年額、プリペイド4種を**購入不能な設計プレビュー**として表示する。Freeは端末内処理が毎月6時間でBoost込み枠なし、Personalは端末内処理が無制限でBoost込み枠なし、Proは端末内処理が無制限でBoostが毎月2時間である。初回・FreeへのBoost自動付与を持たず、無料付与は原価予算予約済みクーポンだけに限定する。exact価格とPro込み時間はowner-approvedのFIX値だが、プレビューを販売開始の承認として扱わない。Personalは顧客向けプラン名であり、Personal editionとは別概念とする。root CIはroot-only/full-graph scopeを明示し、コメント除去と入口固有guard削除に加え、no-op bodyと`&& false`によるsemantic bypassをfail closedにする。full graph CIはengineの型検査とCommercial購入effect-zero testsを必須実行し、source文字列だけを販売boundaryの合格根拠にしない。subscription entitlement、policy hash、JPY/USD残高分離、legal/auto-purchase gateが同時に実装・承認されるまで遮断を外さない | `commercialAdmission.test.tsx`+`billingPurchase.test.ts`+`billingSurface.test.tsx`+server live-activation tests+root `check:pricing-policy`（production/preview effect-zeroとpolicy projection） |
| S38-10 | **保留中(`held_sen`)を使用済みと分けて見せる**: server OpenAPI `Quota.held_sen`(0093でrequired・additive)は「未確定の予約額」であり、`remaining_sen`/`balance_jpy`は確定済み請求を差し引き、保留分を除いた利用可能額である。mainは`held_sen`欠落(旧server・Personal/BYOKは到達しない)を0とし、不正値はS38-7と同じclassでquota全体を拒否する。renderer `MoneySnapshot.commercial_balance.heldSen`から単一selector `balancePresentation`だけが「利用できる残高」と「保留中(最大¥N=切り上げ上界)」+一文(会議終了時に実際の利用分だけ確定、実際の利用を超えて請求しない)を投影し、0/欠落/Personalでは保留中を出さない。rendererに独自の金額演算を置かない。engine DTO⇔OpenAPI `Quota`の対応は`COMMERCIAL_QUOTA_WIRE_FIELDS`で機械照合する。前提(CORE-0b): `charged_sen_total`はsession単位の事実でQuotaに無いため「使用済み」は金額でなく「残高へ反映済み」として説明する | `billingSurface.test.ts`(present/absent/zero/invalid)+`billingSurface.test.tsx`(S38-10 render)+`commercial.test.ts`(S38-10 parser)+`quotaContract.test.ts`(OpenAPI parity) |

### S39. Commercial relay client (T99)

契約の正はkakigori-server所有の [AsyncAPI 0.4.0](../../server/docs/contracts/asyncapi.yaml) / [OpenAPI 0.5.0](../../server/docs/contracts/openapi.yaml) / [openapi-llm 1.3.0](../../server/docs/contracts/openapi-llm.yaml)(root側は2026-08-24以降MOVEDスタブ)。
engine文書は実装上の差し込み方と縮退だけを所有し、wire schemaを複製しない。

| ID | 仕様 | テスト |
|---|---|---|
| S39-1 | **Commercial限定session lifecycle**: relay実装は`src/main/commercial/relay/`に隔離し、Personal/BYOKのprovider直結は不変。Commercial relay構成ではS38のsafeStorage tokenをmain内だけで使い、`POST /api/sessions`(Idempotency-Key)、応答喪失時の`GET /api/sessions/active`、`DELETE`を実装する。1 meeting=1 logical sessionで通常はmode=`listen`。逐次=`consecutive`、同時=`simul`、言語変更はいずれも現sessionを終了し、同じmeeting_idで新sessionを作る。Commercial relay構成では残存BYOK keyもprovider直結へ使わない | `relay.test.ts`(StartSessionRequest zh含む、HTTP Bearer/冪等回復)+`build:personal`/`preflight:dist` |
| S39-2 | **AsyncAPI v1 WS**: UpgradeだけにBearerを置き、queryは`session_id/meeting_id/session_generation/last_acked_seq`の4項。ClientAudio seqはlogical session内でremote/my共通単調増加、受信最大seqをACKし、replayを通常処理する。同一seq・同一payloadは許容し、改変replayは`seq_integrity`。heartbeatは10秒。stale_tokenはS38 token更新後に即再接続、takeover_limited/1012/異常断は指数backoff、契約上retry不可の4403 reasonは停止する。`session_ended(replaced)`は同じlogical sessionへ再接続し、`heartbeat_lost/idle_timeout/max_duration/error`は新sessionを再作成する | `relay.test.ts`(query、global audio seq、ACK/replay、close/session終端裁定、heartbeat、stale token再接続) |
| S39-3(v2) | **provider境界と音声**: Relay STTは`SttProvider`、push翻訳は`TranslationProvider`、音声通訳は`RealtimeTranslationSession`の実装として注入する。`stt_result→SttEvent`、`translation_result→TranslationUpdate`、24kHz PCM16 `audio_out(my)`→既存`sendRealtimeAudio`経路へ写像する。入力はcapture正規形PCM16/16kHz/monoを変えず、逐次確定は`ClientFlush{lane:'my'}`。WS transport readyは送信権限ではない。processing ownerがcurrent capabilityを受理するまでPCM/flushをepoch付き有界queueに留め、拒否・OFF・logout・epoch変更で破棄する。relay結果も既存`gateSttEvent`を通り、capture/AudioJournalは変更しない(CORE-2/4) | `relay.test.ts`(DTO写像、16k audio payload、effect capability受理前の送信0)+`processingStateOwner.test.ts`+`openaiSpeech.test.ts`/`sttFailOpen.test.ts`回帰 |
| S39-4(v5) | **Boost degradedとauthority lossを分離**: `connection_failed`と一時的service failureはBoost選択を保った`boost_degraded`とし、cloud laneを停め、Listen STTはAudioJournalを保持してwhisperへ縮退する。同じmeeting/generationのBoost本体はfresh availability確認後に自動復帰できるが、同時通訳はreasonを問わず自動再開しない。`stale_token`またはrefresh-token失敗は一時障害ではなく`authority_lost`であり、同じaccount lifecycle ownerが`seal→purchase dispose→meeting/relay strict cleanup receipt→tombstone→account_invalidated exactly once→release`を完了してからsigned-outを公開する。receipt失敗時は`boost_leaving(retry_required)`とrevoking accountを保ち、signed-outを先取りしない。quota_warning/purchase_prompt/quota_exhaustedはtyped通知と残量更新へ流す | `commercial.test.ts` + `redesign/commercialLifecycle.test.ts` + `meetingProcessingMode.test.ts` + `relay.test.ts` + `sttFailOpen.test.ts` |
| S39-5 | relay replacement PCMはitem/byte/ageの3上限を持ち、超過はtyped `backpressure`として音声effect 0にする。HTTPはabsolute deadline+Abortを持ち、stop/logoutはhalf-open requestを残さない | `relay.test.ts` |
| S39-5(v3) | **重複・欠落の扱い**: replayはat-least-onceとしてutterance_id/segment_idの既存upsertへ渡す。`audio_out`はtransientで再生し直さず、server由来の実欠落`translation_gap`だけをwire eventとして扱う。relay交換中の保留PCMはactiveEpochを持ち、新sessionへ送れるのは同epochだけ。Headerのlanguage swapとmode-only swapはいずれも新epoch、profile保存だけ同epochとし、旧selection PCMを新selectionとして解析しない。new epoch PCMはnew ready後に送る。old epochを排水不能でもAudioJournal/local STTは維持し、client起因欠落はengine-local `language_switch_cloud_gap`として`(meetingId,fromEpoch,toEpoch,lane)`ごとに1回通知しwire eventを捏造しない | `relay.test.ts`(同一replay許容/改変拒否/epoch一致/mode新epoch/gap owner)+PM受入: V系+WS断注入 |
| S39-6 | **会議中チャージ復帰**: `quota_exhausted`(WSイベント/`session_ended(quota_exhausted)`/セッション作成時の`insufficient_balance`)で縮退した後も、meetingが生きている限りlogical sessionの再作成を**遅いバックオフ(初回30秒→上限120秒・無期限)**で試行し続ける。サーバが残高復活(pack購入=RB-4)後にセッション作成を受理したら、既存のready→復帰経路(S39-4)でListen STTをrelayへ**会議中復帰**し、逐次通訳も次の発話からクラウドへ戻る。**同時通訳は自動再開しない**(S39-4の「停止してidle」を維持。再開はユーザーの明示トグル)。通知は縮退時(既存文言)と復帰時(「クラウド処理に復帰しました。次の発話からクラウドで処理します。」)の各1回のみ。`forbidden`/`frozen`/契約上retry不可の4403は従来どおり停止(再試行対象にしない)。availability reducerの意味は不変(`available=false, reason='quota_exhausted'`のまま試行し、readyで回復)。 | `tests/relay.test.ts` |
| S39-7(v3) | **credit確定とrelay readyを別状態として扱う**。購入status=`credited`を受けたら残高反映通知とquota再取得を行い、meetingが生存しcloud希望中の場合だけ、S39-6の遅いcadenceを壊さないsingle-flightの即時wakeを1回要求する。`POST /api/sessions`の201は復帰完了ではなく、現在generationのWS `ready`を受けた時だけavailabilityを回復しListenをcloudへ戻す。初回token取得/Upgrade/ready待ちの失敗はterminal理由でない限り遅い再試行へ戻る。meeting終了、local選択、`forbidden`/`frozen`/retry不可4403では停止する。復帰sessionはcontroller lock下のcurrent `cloudAttempt={activeEpoch,catalog:{catalogRevision,catalogManifestSha256},pair,mode,path,directionalCapabilityIds}`を不可分に取得し、nullならPOST 0、new selectionのauthorization barrier前はold attempt、後はnew attemptを使う。OpenAPI v0.3ではcatalog identityをattempt内で保持・検証するがHTTP `catalog_revision`送信0、T105-B2/OpenAPI v0.4がactive後だけattemptのcatalogRevisionを送る。SHAはlocal artifact検証用とし、current profile/catalogからの再合成は常に0。同時通訳はidleのまま | `billingPurchase.test.ts`(credited wakeのsingle-flight)+`relay.test.ts`(201≠ready、初回WS失敗、停止条件、cloudAttempt barrier/null/catalog A→B/v0.3送信0/v0.4 attempt由来) |
| S39-8 | **(T121)provider credentialとクラウド活性のSSoT**: OpenAI provider keyの取得は`credentials.ts`の単一getterだけが所有し、`saveSettings`はenvへ書き戻さない(envは開発時の初期入力のみ。旧実装は無関係な設定保存で削除済みkeyがenvへ復活しrelayを迂回)。Commercial relay構成ではgetterが常にnull(fail-closed)。クラウドSTT活性は`isCloudSttActive()`一本で、relay構成は`relay.available()`・それ以外はCloudHealth+keyを内部分岐し、呼び出し側へ構成分岐を漏らさない。relay非活性はwhisper縮退(S32) | `credentialsS39.test.ts`+`cloudSttS39.test.ts`+`settingsStore.test.ts` |
| S39-9 | **Commercial live environment preflight**: credentialとendpointはそれぞれ独立なenvironment metadataを必須とし、現targetは明示`live/live`だけをruntime configとして構築できる。metadata欠落またはcross-pairは`EnvironmentMetadataMissing | EnvironmentMismatch`でclient構築前に拒否し、network/provider/money effectは0 | `redesign/commercialLifecycle.test.ts` |
| S39-9 | **(T127)relayワイヤ境界の防御**: 受信server event(9種)とHTTP session応答は`protocol.ts`のdecoderで構造検証し、既知契約違反・protocol_version不一致・不正`ws_url`(https/wss+同一または許可origin以外)はprotocol_error→既存のローカル縮退へ倒す(fail-closedで会議は継続)。未知typeは前方互換で無視。client内の未送信PCM queueは有界(既定10秒、oldest-drop+gap記録)、seq再送payload保持は256件窓。wire語彙はserver契約(kakigori `docs/contracts/`)の中立語彙のまま扱い、製品概念を持ち込まない | `relay.test.ts` |
| S39-10 | **Commercial metered議事録lane**: Boostは通訳lane・議事録LLM（非対応言語のレーンのみrelay STTも必須）がcurrent generation / intent / account generation / relay epochで揃った場合だけactiveへcommitする。議事録providerはnative JWT付き`/llm/v1/chat/completions`のnon-streaming要求だけを所有し、字幕・逐次・同時通訳のstreaming laneへ注入しない。入場確認は**S67-3のusage token発行**(旧: 非課金`/llm/v1/capabilities`。server契約に存在せず404だった=2026-09-12境界監査B-1)で、completion / reservation / customer content送信は0。preflight結果は開始時のauthority generation + relay epoch + availability revisionが現在値と一致する場合だけclientへcommitし、全billable要求はprocessing capabilityを送信前後に再検証する。LLM入口の401はusage tokenの1回再発行(S67-3。JWT refreshや認可喪失にしない)、SDK retryは0とする。各要求はaccount epoch + meeting generation/ID + Boost intent + relay epoch + lane + allowlisted request bodyから決定論的`Idempotency-Key`を導出し、server DB台帳の同一key/hash replayで応答喪失後の二重hold・provider call・chargeを禁止する。障害発生時はavailability revisionをcallback前に失効させ、保持済みの古いclientによる追加送信を0にする。429/502/503は`boost_degraded(minutes_unavailable)`、`minutes=local`へ縮退し、relay STT・翻訳と安全な同時通訳は維持できる。402は`quota_exhausted`としてrelay PCM/flushと同時通訳を即時失効させ全cloud laneをLocalへ倒すが、同じmeeting / intent / relay epochを保持してS39-6/7の遅いquota再試行またはcredited wakeからだけfresh proofを取り直す。403は`account_blocked`としてattemptをstrict revokeし、retry 0とする。議事録復旧は4 scopeを再検証し、`LiveMinutesGenerator`の既処理台帳を保ったままproviderだけを交換する。`MeetingStateExtractor`もlocal→cloud境界より前のsegment IDとprevious stateを除外し、過去発言を暗黙再送しない。承認済みrate cardにmodelがない環境はCommercial release gateとしてfail closedにする | `commercialManagedLlm.test.ts`+`commercial.test.ts`+`relay.test.ts`+`processingState.test.ts`+`listenMinutesLane.test.ts`+`liveMinutesCoverage.test.ts`+`meetingState.test.ts`+server契約suite |
| S39-11 | **stop時のdelivery challenge drain**(server load-audit deviation 4): serverはtickの`delivery_challenge`を最終`translation_result`の後に非同期billing書込を挟んで送るため、結果直後のstopでsocketを閉じるとchallengeが飛行中のまま失われplatform lossになる。`RelayClient.stop()`は同期的に返り(呼び出し側のLocal commit/既定デバイス復元を待たせない=CORE-1/CORE-3)、readyなsocketでは音声/flush送出を止めたうえでsocketを開いたまま受信とack(`ack`/`delivery_ack`)を続け、静穏250msまたは上限1.5秒で`stop`送信→close 1000する。stop要求後に届いた最終結果は受領者が保証されないため`delivery_ack`の根拠にしない(受け取っていない訳を課金しない)。drain中のserver closeは再接続せず即終端。件数と待機msを`onStopDrained`でlogする。ready前のstopは従来どおり即close | `relay.test.ts`(S39-11: 飛行中challenge ack順序・静穏/上限・drain中の送出停止と非ack・close即終端・ready前) |

### S40. 配布署名とマイク権限(entitlement)

| ID | 仕様 | テスト |
|---|---|---|
| S40-2 | **取込の自己修復は自分で永久停止しない**。マイク取込の再起動上限(1分6回)で停止した場合も、次の1分窓が明けたらデバイス監視周期が再試行を再開する(通知あり)。前提(CORE-0b): 上限は暴走の抑制が目的で、会議の残り全部を無音にする片道切符ではない。相手ch側の同型(タップの再起動上限超過)はListen側の張り替え(S7-17 v2)が新しいタップセッションを作って抜ける | `micSession.test.ts`(上限停止→1分後に再開) |
| S40-1 | **Hardened Runtimeで署名する`.app`は`com.apple.security.device.audio-input`を持つ**。宣言は`build/entitlements.mac.plist`(Electron必須の`cs.allow-jit`/`cs.allow-unsigned-executable-memory`/`cs.disable-library-validation`と同居)で、`package.json build.mac`の`entitlements`と`entitlementsInherit`の両方が指す。配布ビルドは`electron-builder`の**後**に`scripts/verify-entitlements.sh`で**署名済み現物**のentitlementと`NSMicrophoneUsageDescription`を検査し、欠落でビルドを失敗させる。前提(CORE-0b): entitlement欠落はビルドも署名も成功し、**署名を張り替えて既存のTCC許可が要件不一致になった瞬間**にだけ発現する(tccdが`requires entitlement ... but it is missing`でプロンプトも出さず拒否し、CoreAudioは全サンプル0を返し続ける)。実地2026-08-20はこれで15分の会議中、自分の声が一度も入らなかった。実行時の自己修復(S7-18 v3)は復帰を自動化できるが、entitlementの欠落そのものは配布物側でしか直せない | `packaging.test.ts`(宣言と検査の配線)+`scripts/verify-entitlements.sh`(署名の現物) |

### S41. Language Settings V2 Phase 8の完了証拠

| ID | 仕様 | テスト |
|---|---|---|
| S41-1 | Language Settings V2の完了判定はplan §1.6の`LE2E-01`〜`19`（`07b`を含む20行）を正とし、全行にcommit、日時、edition、packaged種別、userData、provider、fixture env件数、network call、assertion、artifactを残す。`blocked_external`は証拠として保持するがcompleteに数えない。`LE2E-04/06/07/07b/13/14`はreal providerかつfixture env 0でなければpassできない | `languageV2Phase8Evidence.test.ts` + `npm run test:e2e:language-v2` |
| S41-2 | `test:e2e:start-real`は`otherLanguage=null`のproduction V2 storeを使い、`JIDO_E2E`/catalog/capability/billing fixtureを注入しない。renderer Startから実tapと実micの両セッションを起動し、画面final、`remote.wav`、`mic.wav`、durable segments、履歴を同時に検査しenv dumpを保存する | `npm run test:e2e:start-real` |
| S41-3 | TCCはdev Electronと署名済み`com.takutsuzuki.jido-tsuyaku-kun`を別identityとして扱う。署名済みappに対し、Microphoneをreset→許可→Start、reset→拒否→明示errorと設定導線、システム設定で再許可→再起動→Startを手動確認する。network chaosは実cloud session中の切断→復帰で録音/AudioJournal/STTの連続、error表示、復帰後の新しい翻訳操作の成功を証拠化する。自動再開はassertしない | Phase 8 runlog + 画面/ログ/env dump |

### S42. 品質修正Phase 0(2026-08-23。訳文消失・設定保護・保存no-op・検証インスタンス誤認)

| ID | 仕様 | テスト |
|---|---|---|
| S42-1 | 翻訳状態(queued/running/done/failed)の更新は`TRANSLATION`のstate-only更新で送る。**訳文本文を持たない`TRANSCRIPT`全量再送を行わない**: rendererのTRANSCRIPTマージはown-propertyの`translations: undefined`を「クリア」として適用するため、mainのstoreが訳文を持たない時点の全量再送は到着済みの訳文を消す(AP-33)。undefinedクリアの意味論は原文訂正時の意図的クリア(`commitAcceptedFinal`)専用 | `translationStateResend.test.ts` |
| S42-2(v2) | 一般設定の`settings.json`はtmp+fsync+renameのアトミック書込。OpenAI APIキーはElectron `safeStorage`で暗号化した別blobだけへ保存し、JSONへ平文を書かない。旧JSONの平文キーは暗号化blobの永続化後にだけ除く。parse失敗時は原本を`settings.json.corrupt-<ts>`へ退避し、暗号化blobは残す。safeStorage不可・復号失敗を平文保存へ縮退しない | `settingsStore.test.ts` |
| S42-3 | 設定保存は保存値の同異にかかわらず実効processingModeを再評価する(同値保存=明示的な再試行要求)。cloud希望またはAPIキー変更の保存はクラウド活性を再probeする。`JIDO_PROCESSING_MODE`指定時は不介入(E2E決定性) | `processingModeSave.test.ts` |
| S42-4 | 使い捨てuserData(一時ディレクトリ配下)での起動は、ウィンドウタイトルに検証用インスタンスであることを恒久表示する(ページ内容は不変=UI parityへ影響しない)。leave-openを持つE2Eハーネスは終了時のkill指示を出力する(AP-34) | `ephemeralProfile.test.ts` + 実機目視 |

### S43. 品質修正Phase 1(2026-08-23。結合上限・セッション境界・時刻系統一)

| ID | 仕様 | テスト |
|---|---|---|
| S43-1 | 確定前のセグメント結合(S1-14)は累積時間15秒・累積文字数300以内に限る。上限超過は別候補とする。採択済みfinalは結合せず原文IDを保持する(S1-13) | `segmentMerge.test.ts`+`reviewFinalReplacement.test.ts` |
| S43-2 | 保留中の実効processingMode(pendingProcessingMode)は、Speak idle遷移に加えて**録音開始境界でも適用する**。設定UIの「次のセッションから反映します」と反映点を一致させる(通訳機能を使わないユーザーでも停止→開始で反映される) | 配線(`AudioRuntime.startListening`のprepareMeeting。S65)。判定純関数は`processingModeSave.test.ts` |
| S43-3(v2→S72) | **ノート境界**(新しいノート)は会話状態の**単一リセット表**(`resetConversationState`)を通す。停止→開始は同一ノートの再開で `resetRunState()`(S72-4)だけを通す。旧v1(停止→開始=完全リセット)は S72 で置換: threadGeneration++・翻訳ジョブ/pending/sessionSegments・ContextStore・議事録生成器・結合状態。停止間際のin-flight翻訳は新セッションのUI・store・保存へ届かない | `listenSessionBoundary.test.ts`(変異注入で2件落ちを確認済み) |
| S43-4 | meレーン(whisper)の表示時刻もremoteと同じく最初のSTTイベントで壁時計へアンカーし、S19-3/S35-3(Listen開始起点の壁時計経過)へ全レーン統一する。me STTセッション再作成時はアンカーを張り直す | `listenSessionBoundary.test.ts`(変異注入で1件落ちを確認済み) |
| S43-5(v2→S72) | rendererはノート境界(`AppStatus.note.stamp` の変化=S72-5)で発言ログを空にする。旧v1は録音の開始遷移(listening false→true)だった。startMsはセッション相対のため、持ち越すとstartMsソート(S1-13)が旧セッション行を新セッション行間へ差し込む。停止中の読み返しは保持。初回のlistening=true受信は新会議遷移とみなさず復元する。既知のfalse→trueまたは稼働中の会議scope交代では読込も無効化する | `listenSessionBoundary.test.ts`(純関数`transcriptAfterNoteChange`) |
| S43-6 | Apple MT翻訳キューはNode側で1-in-flightに直列化し、`requestTimeoutMs`は処理開始(dispatch)起算で計る。ヘルパーは完全直列ループのため、投入時起算のタイマーは先頭の長文1件でキュー待ちの後続を全滅させた。取消signalはキュー待ちと起動待ちにも適用し、取消要求をdispatch・再試行しない。実行中の取消はそのhelperを終了させ後続を解放する。dispose以前の要求は全て取消し、新しい明示要求だけが再起動できる。 | `appleMt.test.ts` |

### S44. 速報(暫定)訳レーン(2026-08-23。ユーザー決定=速報は「直して直して」型)

| ID | 仕様 | テスト |
|---|---|---|
| S44-1 | 字幕レーンにpartial由来の速報訳を流す。ProvisionalTranslator=①初回partialは即訳、以後デバウンス(config.listen.provisional) ②文キャッシュ: 完結文は1回だけ訳し、再訳は末尾未完部分のみ ③latest-wins: 同時飛行1、飛行中の更新は完了後1回だけ追走 ④settle(確定)後・reset(セッション境界)後はemitしない(清書レーンが置換) ⑤速報はstate:'running'のTRANSLATIONで届き、UIは暫定スタイルで区別(S3-6 v2)。速報レーンは文脈注入なし(低遅延優先)、失敗は黙殺(清書が最終品質を担保) ⑥**(T118)**同一segmentIdでもtargetごとに進行状態・文キャッシュ・emitを独立保持し(状態キー=segment×target)、複数targetへ速報訳を出す。segment単位の同時飛行1と、言語変更後の新target開始を保つ | `provisionalTranslator.test.ts` + `translationStateResend.test.ts` + `transcriptView.test.ts` |

### S45. ストレス実測からの修正(2026-08-23。同時発話の直列待ち・短発話の誤ラベル破棄)

| ID | 仕様 | テスト |
|---|---|---|
| S45-1 | 字幕翻訳のApple MTレーンをch別に分離する: `listen`=相手ch / `listen-me`=自分ch。清書・速報の両方が`translatorFor(track)`で選ぶ。同一レーン共有は同時発話(クロストーク)で先着順の直列待ちになり、速報訳テールがp95 6.4sまで伸びた(ストレス実測)。CORE-1の適用。cloud(LLM API)は並行可能なので同一インスタンス | `helperProcesses.test.ts` |
| S45-2 | STT言語ラベルを本文スクリプトで補正する(`correctSttLang`): かな→ja / ハングル→ko の**一意対応のみ**。漢字のみ(ja/zh判別不能)とラテン文字(未対応言語との区別不能=S1-6ゲート保護)は上書きしない。ゲート(S1-8)と表示言語・翻訳ターゲットの両方に適用。実測: 1.4秒の日本語相槌がlang=koで届きmeゲートが破棄していた | `langs.test.ts` |

### S46. 同一言語ペア=議事録モード(2026-08-23、ユーザー指示)

| ID | 仕様 | テスト |
|---|---|---|
| S46-1(v3) | **相手の言語=自分の言語は正当な状態**(議事録アプリとしての利用)。保存・読込・V1 migration・set_pair・UIセレクトのどこでも拒否・置換しない。それぞれのselectは自分のfieldだけを変え、未編集fieldをswap/flipしない。録音・書き起こし・議事録は通常どおり動き、翻訳ターゲットが空になるため清書・速報とも発行されない。翻訳runtimeはphrase boundaryで物理停止するがListenへはexact same pairを反映する。後続のdistinct pairは会議中の最後のauthorized mode/pathから通訳runtimeを再構築する。通訳機能(逐次/同時)の開始時だけ`same_language_pair`ガードで案内する(録音は止めない) | `languagePreferencesV2.test.ts` + `languagePreferencesRace.test.ts` + `languageSettingsV2.test.tsx` + `languageRuntimePairTransition.test.ts` + `speakLanguageSwitch.test.ts` + `translationFeatureAvailability.test.ts` + `listenSessionBoundary.test.ts` |

### S47. 録音の明示オプトイン(2026-08-24、ユーザー決定)

製品の基本形は**文字起こし・議事録アプリ**であり、音声の永続保存(録音)は相手の許可を
前提とする明示オプトイン。S35-8の常時録音(2026-08-16決定)を上書きする。
前提(CORE-0b): 録音はプライバシー観点で相手の同意が必要な行為だが、議事録生成は
テキスト(`segments.jsonl`)のみに依存する(S35-2)ため、音声を保存しなくても製品価値は成立する。

| ID | 仕様 | テスト |
|---|---|---|
| S47-1 | **録音は既定オフ**。オプトインなしのセッションでは音声WAV(remote/mic/ai)を一切ディスクへ書かない。`JIDO_DEBUG=1`も裏口にせず、debug専用WAV/本文JSONL writerは持たない。会議フォルダ・文字起こし・議事録は従来どおり保存する。ヘッダーの「音声を保存」スイッチ(`recording:set`)が唯一の有効化経路で、`AppStatus.recordingEnabled`で状態を配信する。機能availabilityがtrueでもsession opt-in前のstatus/copyは「音声は保存しない」であり開始を予告しない。スイッチ位置とON/OFF文字を二重表示しない。オフの間の履歴ラベルは「文字起こし中」(録音中と表示しない) | `recordingOptIn.test.ts` + `retentionDisclosure.test.tsx` + `debugPrivacy.test.ts` |
| S47-2 | **オンにした時点から録音する**(許可の意味論と一致): 会議中にオンへ倒すと録音器を生成し、許可前の音声は残さない。オフ後の書き込みは0だが、オン区間のWAVは残す。各OFF→ONの単調consent epochをmeeting metaとWAV名へ追記し、再ONは必ず新partを開いて旧partをtruncateしない。aiも同じgate/epochに従う | `recordingOptIn.test.ts` |
| S47-3 | **トグルはセッション単位**: 停止(stop)またはresetThreadで毎回オフへ戻し、前セッション/前meetingのオンを引き継がない。E2E証跡は本物のUIトグル経由で有効化する(環境変数の裏口を作らない) | `recordingOptIn.test.ts` + `test:e2e:start-real` |
| S47-4 | **meeting lifecycleとterminal resultを一元化する**: `LISTEN_START`、`LISTEN_STOP`、`THREAD_RESET`、logout、quitはprocess-wideの`MeetingRuntimeCoordinator`が持つ同じFIFOを通る。meeting resource IDは固定し、start/resetごとにepochを単調増加させる。stop/reset要求はcleanupのawaitより先にmeetingをsealし、admitted `UtteranceScope`を同期invalidateする。resetは次epochを開いてからSpeak/routeとListen/recording/logを期限付きで畳み、各await後の`canCommit`で旧resetの新stamp/openを拒否する。要求待ちと重複抑制は最後に受理した1要求を正とし、間に別commandが入った同種要求を古いpromiseへ合流させない。連続する同一要求だけsingle-flightとする。LISTEN_STOPの端末内mode復帰も同じFIFO内で完了させ、次Startによる追越しを防ぐ。入力停止・provider close・resource解放の未完了は旧会議に保持し、停止の再試行で失敗箇所だけを再実行する。timeout中の同一effectは並行実行せず、その終了を待つ。未終了cleanupがある間は新Start/Resetを拒否し、翻訳・保存結果だけの未完了はこれと分ける。timeout=`incomplete`、dependency error=`failed`を成功表示と混ぜない。stopの`MeetingFinalizationOutcome`はlogout/renderer/append-only meeting meta/history/minutesへ同じ型で伝播する | `listenThread.test.ts` + `redesign/personalRuntime.test.ts` + `redesign/meetingCommandOrdering.test.ts` + `redesign/meetingStopRetry.test.ts` + `meetingStopBoundary.test.ts` + `speakRecovery.test.ts` + `startWithoutTranslation.test.ts` + `recordingOptIn.test.ts` |

### S48. TS⇔Swift音声ヘルパー境界の契約(2026-08-26、T113/T116)

前提(CORE-0b): TSとSwiftヘルパーはプロセス境界を挟んで「どのデバイスか」「どのフォーマットか」を
それぞれ独自解決しており、片側変更・同名デバイスで静かに食い違う(SSoT監査waveの発見A-3)。

| ID | 仕様 | テスト |
|---|---|---|
| S48-1 | 親(TS)がCoreAudio statusで一意解決したデバイスUIDを`--device-uid`でaudio-feed/play/recordへ渡し、Swift側はUID厳密一致のみで解決する(名前部分一致へ縮退しない。名前引数は後方互換として残置)。VoiceAgent/MicFeedはrate・chunkをspawn引数で常に明示する(Swift既定値への暗黙依存の禁止)。audio-tapのready行は`format=pcm16-16k-mono`(`shared/pcm.ts`の定数から組立)を必須とし、不一致時はPCM取込を開始せずヘルパー再起動系へ倒す(CORE-2/CORE-4: 誤レートを黙って流すことが最大の破壊) | `systemTap.test.ts`+`voiceAgent.test.ts`+`micFeed.test.ts`+`pcmPlayer.test.ts`+`virtualMic.test.ts` |
| S48-2 | **通常のNinjaMic送話はmono PCM16LEをstdinへ送る**。UIDで実デバイスを解決し、helperの30秒有界リングとNode pipeの背圧を守る。リング満杯時はproducerだけを待たせ、5秒間消費が進まない・入力エラー・奇数byte終端は非0失敗とする。rawはnmws/nmwdを開始条件にせず、drainedをローカル再生完了として扱い、nmwr受領証や相手への送達成功へ昇格しない。明示的`fixedDescriptorBridge: true`のqualification経路だけ従来のNMRD/NMAK・full token/PID・BEGIN/FINALIZE・receipt exact照合を維持し、失敗時に途中でrawへ切り替えない。配布時は`build-native-audio-play.mjs`がSwift source SHAをMach-Oへ埋め込み、source/build-script/binary hashとbehavior markerをmanifest化する。preflightはmissing/stale/mutationを拒否する | `nativeAudioPlayRaw.test.ts`+`pcmPlayer.test.ts`+`ninjaMicHelperProtocol.test.ts`+`packaging.test.ts`+`tests/e2e/virtualMic.e2e.ts` |
| S48-3 | **Language V2 snapshotはrevision単調増加**。rendererはmain push後に遅延したinitial read/command responseが返っても、小さいrevisionをUIへ再適用しない。active phraseは旧pairで完走、次のphrase境界だけが最新pairを使い、旧callback/PCMを混ぜない | `languageSettingsV2.test.tsx`+`languageRuntimePairTransition.test.ts`+`speakLanguageSwitch.test.ts` |

### S49. 全発言を根拠にするリアルタイム議事録と記述粒度(2026-08-26、ユーザー指示)

前提(CORE-0b): 翻訳用のローリング文脈は低遅延・定額入力が目的で直近発言を優先するが、議事録は
会議全体の論点・決定・持ち越しを残すことが目的であり、同じ切り詰め規則を共有できない。

| ID | 仕様 | テスト |
|---|---|---|
| S49-1(v4) | **Liveは確定原文全体を議題別に要約する**。詳細exportと同じ根拠ID付きchunk編集器を使い、生成済み概要を次の事実入力へ戻さない。全ての原文を時系列chunkへ分け、長い発言もtoken/文字上限内に分割する。原文・話者・時刻・議題情報・出力言語が不変なchunkは再利用し、遅着翻訳やlifecycle終端情報だけでは再生成しない。変更・削除後は現在の原文から再構成し、未要約の範囲は指定言語の通知と原文参照IDで残し、原文を要約に見せない。provider失敗chunkは次の原文更新または全体更新で再試行する | `liveMinutesCoverage.test.ts`+`detailedMinutesGenerator.test.ts` |
| S49-2(v4) | **全モードで全会話の話題を保持し、古い話題を件数制限で落とさない**。簡潔は各話題の一文要旨、標準は経緯と結論の要約、詳細は背景・根拠・具体的論議まで表示する。粒度変更だけでは再推論しない。決定・action・質問は根拠付き項目を保持する。複数話者の話題全体を単一話者へ誤帰属させない。自動更新の予約は連続発話で先送りせず、実行中に要求があれば追従更新を一件保持する。新規会議の既定は簡潔 | `liveMinutesCoverage.test.ts`+`minutesDetail.test.ts`+`minutesPanel.test.tsx`+`liveMinutesSchedule.test.ts` |
| S49-2a | 相づち・言いよどみだけの根拠で議題を作らない。元発言はLLM入力に保持して合意の文脈を失わせず、意味のある語句が続く発言は除外しない。Native schemaも議題0件を許す。現在論点は有効な議題の最後の原文時刻から決定し、A→B→Aの再訪を反映する。生成失敗は独立状態へ投影する。機械検査のID一致だけで要約内容を正しいと主張しない | `liveMinutesUsability.test.ts`+実Apple FMの模擬会議確認 |
| S49-3 | **保存用議事録は全粒度でLiveと共通の根拠付き編集パイプライン**。会議単位の成功source要約とin-flight要求をLive/終了保存/exportで共有し、原文・言語・brief・provider/model・schemaが同じchunkを再生成しない。失敗chunkだけは次要求で再試行する。明示的な全体更新はcache revisionを進め、旧要求の遅着が新cacheを書き戻さない。次会議は別cacheを持ち、旧会議の非同期保存は元のcache/provider/入力を保持する。隣接する同一話者の同一・近似segmentだけを畳む。別発言を挟んだ再採用・再確認は新しい根拠として保持し、Apple FM上限内のchunkごとに議題・経緯・主張・応答・結論を文章化する。exportは議事録を先頭、時系列の文字起こし全文を末尾に置く。議事録内の出力は`最重要アクション / 決定事項 / 概要 / 議題別の議事詳細 / 未解決の問い / 参加者`の順。全summary/detail/decision/action/participantに実在evidence IDを必須化し、対象chunk外IDの項目は捨てる。話者は参加者欄、呼びかけ、自己言及、所属、応答関係から推定できるが、会議入力に出ない氏名は拒否し、不明なら`me / S1 / S2 / S?`へ縮退する。推定話者は`推定`と明示する。期限は根拠原文の表現と一致するものだけを採用し、相対日付を勝手に絶対日付へ変換しない。一chunkの不正JSON/provider失敗はそのchunkの未要約通知と根拠IDを残し、他chunkとファイル保存を失敗させない。手動エクスポートはLiveの選択粒度に関係なく常にこの詳細版を生成する | `detailedMinutesGenerator.test.ts`+`minutesGeneratorEvidence.test.ts`+`minutesReuse.test.ts`+`listenMinutesLane.test.ts` |
| S49-5 | **Apple端末内の保存時最終編集（方式3）**: Personal/Commercial共通で会議中のsource要約を再利用する。終了保存/exportの議事録生成開始から合計300秒の期限を原文要約と最終編集で共有する。未処理sourceの要約を優先し、その完了後の残時間で全議題の要旨を段階的に整理し、決定変更等の候補を原文照合する。段階ごとの固定配分は設けない。元の詳細・参照は保持する。予算切れや失敗は部分整理/未完了と明示し、原文を削除しない。検証できない変更を断定しない。同一入力の成功編集と進行中要求を会議cacheで共有し、期限切れで別の呼出元が所有する要求を取り消さない。Liveとcloudには最終編集を追加しない。300秒は議事録の処理予算であり品質・完了保証ではない。先行するタイトル生成はこの予算に含めず、停止から保存完了までの時間保証とはしない | `minutesDeadline.test.ts`+`localMinutesFinalizer.test.ts`+`appleFm.test.ts` |
| S49-4 | **cloud議事録モデル選定のrelease gate(機械gate+盲検人手rubric)**。通常候補はLuna→Terraの順に同じ長時間評価へ通し、期待集合外fact=0、詳細coverage≥95%、中央位置coverage≥95%、critical recall=100%、全factの根拠検証、必須scenario 6種、p95≤120秒、model名・価格を伏せた2名以上の人手rubric(relevance / coherence / consistency / fluency各4/5以上)を全て通る最安構成を採る。機械gateは`src/shared/minutesQualityGate.ts`、実測artifactからの選定は`npm run eval:minutes-models`。初期baselineはTerra。Solを通常経路へ固定せず、Terra不合格の比較証拠がある場合だけ昇格候補にする(`minutesModelPolicy.ts`)。実会議評価artifactは未取得で、gateは選定手続きの正であって現行runtimeのmodel切替はしない | `minutesModelPolicy.test.ts` + `minutesQualityGate.test.ts` |

指定言語以外の文章が生成された場合は、文字体系と外国語の長い節の矛盾を検査する。
Appleローカル生成では字幕とは別の`minutes`翻訳laneへ、言語違反のある生成済みproseだけを渡して修復する。議題のtitle/synopsis/summary/detail、action/decision/question本文、participantのrole、最終編集のoverview/check.statementに限定し、原文・根拠ID・話者・owner・期限・未知のJSON項目は変更しない。
生成後は先に参照・形状を検査し、不採用項目を翻訳へ渡さない。言語修復はfield単位で成功本文を保持し、失敗fieldだけを未処理に残す。タイトル・要旨だけでは原文を被覆したと数えず、採用summaryまたはdetailの参照だけで被覆を計算する。summaryが失敗しても正常detailを全粒度で表示する。
会議cacheは生成draftと成功翻訳を保持する。次要求では失敗翻訳を先に再試行し、成功済みFM/翻訳を繰り返さない。翻訳未完の本文をFMで作り直さず、それ以外の未引用根拠は補完できる。未引用根拠の補完は元chunkの文脈を保持して不足IDだけを指定し、被覆が厳密に進む間だけ続ける。進捗なし・取消・全体期限で停止するため、補完回数は根拠数で有界となる。翻訳を注入しない生成器の言語修正は一度までとする。
内部segment IDと時刻は原文台帳とcache identityに保持し、モデルへはevidence ID・話者・本文だけを渡す。会議、原文、言語、brief、provider/model、schema、明示再生成revisionの分離を維持する。未完結果を成功cacheへ昇格させない。本文の被覆が完了してもaction等の未処理があれば根拠IDを保持し、Liveと保存で一部未完了を通知する。最終編集そのものの成否は原文要約の被覆と分けて判定する。
残る未要約範囲は原文を要約として採用せず、指定言語の未要約通知と根拠IDを残す。
入力に実在する明示的な原語引用、短い技術用語・固有名は保持する。これは明白な文字体系の検査であり、
ラテン文字言語間の完全な判定や内容の正確性の保証ではない。出力言語変更は進行中の旧言語結果を失効させ、新言語の生成を一件追走させる。`minutesLanguage.test.ts`と詳細/Live回帰で検証する。
保存時最終編集の概要・照合候補・中間cacheの言語検査にも、対応する根拠IDの原文を渡して引用を検証する。
最終編集も各生成応答のproseを一度だけ翻訳修復し、失敗時は言語目的のFM再要求をせず既知の部分整理を保持する。内部照合のboolean判定は維持し、表示しないexplanationは翻訳しない。翻訳依存がない場合だけ、概要の言語違反は2回目の要求に明示的な言語修正を加え、同じ元の議題要旨を入力し直す。要求は各編集groupで最大2回とし、未翻訳の英文や架空の引用を許可するために判定を緩めない。修復の待機も同じ全体期限で取り消し、字幕laneや別の呼出元の要求は取り消さない。`minutesLanguageRepair.test.ts`・`minutesDeadline.test.ts`・`localMinutesFinalizer.test.ts`で検証する。

### S50. 音声経路の静かな死と起動失敗の有界化(2026-08-29、K6差分監査)

| ID | 仕様 | テスト |
|---|---|---|
| S50-1 | Realtime通訳WSの予期しない`close`は`error`と同じterminal経路へ1回だけ流し、liveの再接続または逐次の失敗表示を起動する。呼び出し側の明示closeは失敗として通知しない。`audio-feed`はprocessがexitしなくてもstdoutが10秒途絶したら異常とし、既存の有界再起動経路へ合流する | `realtimeSpeech.test.ts` + `voiceAgent.test.ts` |
| S50-2 | local Whisper推論HTTPは30秒のabsolute timeoutを持ち、hangはAbortして既存の単一再試行へ合流する。再生流量の`playerChunksOut`は実際に直送または保留queueへadmitしたchunkだけを数え、受入拒否で`playback-stalled`を假装回復しない。同一backpressure episodeのユーザー警告は1回に抑制する | `whisperClient.test.ts` + `speakPlayback.test.ts` |
| S50-3 | 逐次通訳のreadinessは15秒で終端化し、pending/PTT沈黙を残さない。仮想マイク切替後のLLM/STT準備例外も開始トランザクションに含め、必ずidleへ戻し既定入力を復元する。復元自体の失敗は握りつぶさず、route状態をunknownとしてユーザーへ1回通知する | `speakRecovery.test.ts` + `audioRoute.test.ts` |
| S50-4 | Commercial staging smokeはrootとserverの固定byte authorityからだけendpointを構成し、旧単独envで差し替えない。health/readyは有界deadlineを持ち、reportは使用したauthority hashを含む | `commercial100PackagedJourney.test.ts` |
| S50-5 | **逐次発話の権限判定にphaseを使わない**: production `SpeakController`はactive meetingから発話ごとの`UtteranceScope(meeting epoch + utterance epoch)`をadmitする。cancel/stop/resetはscopeを同期invalidateし、STT callback、MT delta/final、TTS result、再生投入、表示、発言ログ、delivery、style保存は各副作用直前のtoken commit guardを通る。旧callbackは新発話が同じ`translating`/`speaking`へ戻ってもeffect zeroとし、conditional cleanupは同一scopeだけをclearする | `speakRecovery.test.ts` + `redesign/personalRuntime.test.ts` + `startWithoutTranslation.test.ts` |

### S51. 監査修正wave T129(2026-08-30、ブラインド監査所見の閉塞)

正本監査=root `docs/audits/BLIND-RELEASE-AUDIT-2026-08-30.md`。計画=`docs/briefs/T129-audit-fix-wave.md`。
S1-12(v4)とS6-9改2の更新も本waveによる。

| ID | 仕様 | テスト |
|---|---|---|
| S51-1 | **(W1)whisper同梱バイナリは可搬rpathで固定する**: materialize時にLC_RPATHから絶対パスを除去して`@loader_path`を付与し、ad-hoc再署名後のバイトをsha256固定する。資産検査はバイト一致に加え**LC_RPATHの絶対パス不在とwhisper-serverの実行ロードsmoke**を必須にする(バイト固定だけでは壊れたバイトを正として保存する)。既存資産が検査に落ちたらmaterializeは再ビルドへフォールバックする | `whisperReleaseAssets.test.ts`+`check-whisper-release-assets.mjs`(負のoracle=旧バイトでFAIL実証済み) |
| S51-2 | **(J-3)speaker-embedヘルパーはNODE_PATHで解決起点を明示する**: dev=`<root>/node_modules`、packaged=`<Resources>/app.asar/node_modules`。解決失敗のエラーには探索起点を含め、JIDO_DEBUGでready/起点を観測できる | `speakerEmbedResolution.test.ts` |
| S51-3 | **(J-9)配布版はswiftcへfallbackしない(P23のクラス適用完了)**: audio-setup / fn-listener / llm-apple / translate-apple / tts-appleの5系統は、packaged判定下でバイナリ存在+実行可否のみ検査し、欠落は各系統の既存エラー経路(例外/onStatus/デグレード)へ落とす。devのmtimeリビルドは維持 | `packagedSwiftHelpers.test.ts` |
| S51-4 | **(J-6)mainの最終防衛線と破棄済みwindow送信の排除**: composition root(`index.ts`+`runtime/{UiIpcRegistry,BillingRuntime,AudioRuntime,compositionState}.ts`)は`webContents.send`を直接呼ばず`sendToWindow`/`withUsableWindow`を通す(機械検査)。cockpitは'closed'で`setCockpit(null)`。uncaughtException/unhandledRejectionはlast-resortハンドラで記録+継続し、ダイアログ全死を作らない | `mainProcessHardening.test.ts`+`ipcSend.test.ts` |
| S51-5 | **(J-7/CORE-5)relay `translation_result`の言語validatorは生成済みwire言語集合から導出する**: ハードコード列挙(ja/en/zh)を残さない。未知言語は拒否 | `relay.test.ts`(ko/zh通過・未知拒否) |
| S51-6 | **lifecycle終端情報は内部観測専用**(2026-08-30ユーザー裁定): 発話ごとの`speechOutcome`/`translationOutcomes`はjournal・停止時集約(S47-4)・effect gating(P22)にのみ使い、**顧客向け表面(発言ログUI・議事録LLM入力・transcript.md書き出し)へラベルを出さない**。「日本語訳完了(OpenAI, 75 bytes)」等の内部ラベルが4面に漏れていた実地事故の再発防止。outcomeだけの確定はLiveMinutesの再カバレッジも起こさない | `transcriptPaneListening.test.tsx`+`liveMinutesCoverage.test.ts`+`transcriptMarkdown.test.ts` |

### S52. 監査修正wave 2026-08-30(第2回ブラインド監査所見の閉塞)

監査記録=[RUNLOG 2026-08-30リリース監査](runlogs/RUNLOG-AUDIT-2026-08-30-RELEASE.md)。
主クラスは2つ: **「クラウド接続が閉じずに沈黙する故障の無検知」**(S52-1〜5)と
**「エラーを分類したのに回復・通知しない非対称」**(S52-4/11/13〜15)。

| ID | 仕様 | テスト |
|---|---|---|
| S52-1 | **WS沈黙検知の共通部品** `attachWsHeartbeat`: プロトコルping/pongで「閉じずに沈黙するWS」(half-open TCP・スリープ復帰・サーバwedge)を検知しonDeadを1回呼ぶ。検知のみを担い、terminate・再接続は呼び側の既存復旧機構に任せる(CORE-0: STT/realtimeの両WSが同一部品) | `wsHeartbeat.test.ts` |
| S52-2 | **クラウドSTTの沈黙検知と強制縮退**: セッションWSはopen時にheartbeat(`config.openaiStt.heartbeatIntervalMs`=10s)を張り、死亡は既存onError経路へ合流+terminate。さらに「確立成功後、転写イベント0のままエラー死」が連続`forceLocalAfterNoEventFailures`(=3)回で会議の残りをローカルwhisperへ強制し1回通知する(イベント受信でstreakリセット、停止/リセット/refreshProvidersで解除。クォータ枯渇等の「接続はできるが使えない」無限循環の遮断) | `openaiSttHeartbeat.test.ts`+`cloudSttForcedFallback.test.ts` |
| S52-3 | **live realtime WSの故障3クラスの可視化・有界化**: (a)沈黙WSはheartbeat(`config.speak.realtime.heartbeatIntervalMs`)で検知→terminate→既存transport終端通知→再接続機構へ合流(「同時通訳ONのまま相手に無音」の遮断) (b)再接続エピソードの初回失敗で1回だけ「再接続中(この間の発話は通訳されません)」を通知し、正常イベント復帰でエピソードを畳む(3連続失敗の停止メッセージは従来どおり) (c)WS open前の音声キューは`preOpenQueueMaxFrames`(30s)で有界、超過は古い方から破棄 | `realtimeSpeech.test.ts`+`liveReconnectNotice.test.ts` |
| S52-4 | **retryable翻訳失敗の自動drain**: pendingTranslateへ積んだ契機で単一の有界タイマー(`config.listen.translator.pendingRetryMs`=30s)が既存drain処理(refreshProvidersと共通の`drainPendingTranslations`)を呼び、API瞬断回復後に自動で訳を確定させる。世代ガードで会議跨ぎ発火を遮断、resetで破棄。relay側のstop時usage delivery challenge drainは別物でS39-11 | `pendingTranslateDrain.test.ts` |
| S52-5(v2) | **relay復帰時のlive自動再開を禁止**: relay断時は同時通訳の送出・AI残音・音声routeを閉じ、復帰時はBoost本体のcloud laneだけを再開する。相手へ音声を出す同時通訳は、停止reasonや回復までの時間を問わず、ユーザーの新しい明示ONだけで再開する | `meetingProcessingMode.test.ts` + `speakRecovery.test.ts` + `relay.test.ts` |
| S52-6 | **スレッド初期化も録音4系統を閉じる**: THREAD_RESETはトグルOFF(RECORDING_SET)と同じくAI 2系統(逐次/live)の`disableRecordingPersistence`を必ず呼ぶ(listen側2系統はresetThread内)。閉じ漏れはlive継続中の訳音声が「録音OFF表示」のまま旧会議フォルダへ書かれ続けるS47違反(監査所見) | `recordingOptIn.test.ts`(既存)+`AudioRuntime.resetThread`配線(S65) |
| S52-7 | **commercial配布物の無構成起動は明示エラー**: `app.isPackaged`かつcommercial editionでrelay実行時構成(authority)が無い場合、起動時にエラーダイアログを表示する(無言でBYOKの顔に縮退させない。会議機能はローカルで続行) | `BillingRuntime.bootCommercialEdition`配線(S65。factory実走J-4/J-5で実機確認) |
| S52-8 | **配布署名: 単体実行ヘルパーはappと同じentitlementsで署名する**: AppPackagingManifestのmach-o-leafのうちライブラリ(.dylib/.node)以外は`entitlementMode: 'exact-profile'`(audio-input含む)。Hardened Runtime+entitlements空のヘルパーはtccdがプロンプトなしでマイク拒否する(S40-1と同クラス。ローカル署名の--deepでは露見しない) | `artifactFactory.test.ts`(S52-8) |
| S52-9 | **NinjaMic.pkgの配布ゲート**: commercial-liveのパッケージ開始時に系譜sidecarの`distributionAllowed: true`を要求し、無署名preflight pkgの同梱を公証段でなくパッケージ開始時に落とす | `artifactFactory.test.ts`(S52-9) |
| S52-10 | **ネイティブヘルパーの系譜検査をクラス適用(F-4)**: `audio-feed`/`audio-tap`/`audio-record`もP23系譜方式(`build-native-lib.mjs`のNATIVE_HELPERSテーブル+SHA manifest)でソースから再現ビルドし、`check-required-native-helpers.mjs`が現行11ヘルパーのstale binaryと、**vendor/bin全Mach-Oのminos ≦ `build.mac.minimumSystemVersion`(=26.0)** を検査する(minos 26.0のヘルパーをLSMinimumSystemVersion 12.0のappが同梱していた監査所見F-1の再発防止)。旧audio-feedバイナリは`--device-uid`無視で別デバイス誤配線し得た(実害経路) | `node scripts/check-required-native-helpers.mjs`+`npm run test:tap` |
| S52-11 | **TTS失敗は無言にしない**: 逐次通訳のTTS例外は「音声合成に失敗したため、この発話は相手に再生されませんでした」を1回通知してidleへ戻す(翻訳失敗の未送出通知と同様。リトライ・代替TTSはしない=有界損失の受容) | `speakRecovery.test.ts`(S52-11) |
| S52-12 | **Speakバー直接発話(commitText)も録音経路と同一の仮想マイク経路に乗る**: TTS再生前にenterRoute+仮想マイク健全性チェックを踏む(踏まないとTTSは仮想マイクへ再生されるのに既定入力が実マイクのままで相手に一切届かない)。進入失敗の扱いは録音経路と同一、退出は既存のidle遷移のexitRouteに任せる | `speakRecovery.test.ts`(S52-12) |
| S52-13 | **translate-appleのハング復旧**: リクエストタイムアウトでヘルパープロセスを破棄し、次要求の既存再spawn機構で復旧する(pendingの消去だけでは1-in-flightチェーンが会議終了まで閉塞)。起動待ちも有界とし、ready/応答バッファ/処理中要求/終了通知はhelper個体に所有させる。旧helperの遅延終了は後継の要求を変更しない。 | `appleMt.test.ts`(S52-13) |
| S52-14 | **会議ログ追記失敗の再試行**: segments/audio.jsonlの失敗chunkはバッファへ戻し順序を保って次flushで再試行する。保持上限(`config.sessionLog.maxRetryBufferBytes`=4MB)超過は古い方から破棄。失敗episodeの初回のみ`onWriteError`でUI通知へ配線 | `sessionLog.test.ts`(S52-14) |
| S52-15 | **録音・ログ書込失敗の可視化**: MeetingRecorderの書込失敗(broken遷移)は`onBroken`で1回、会議ログ書込失敗は`onWriteError`で会議ごとに1回、既存通知経路でユーザーへ可視化する(明示オプトインした録音が無言で消えない。パイプラインは止めない)。broken遷移はmeeting metaへ`recording_broken`行を残す。broken前に受理された待機フレームも書込時に遮断し、停止通知後にWAVを再作成しない | `recorder.test.ts`(S52-15)+`providerLifetimeAudit.test.ts`+`recordingBrokenNotice.test.ts`+`aiAudio.test.ts` |
| S52-16 | **debugServerのpackagedゲート**: パッケージ配布物ではJIDO_E2E(注入・全文読み出し)を無効化し、JIDO_DEBUG(content-freeの/stateのみ)だけを顧客診断用に残す(parityフィクスチャのpackagedガードと同クラス) | `debugServer.test.ts`(S52-16) |

### S53. Commercial署名バンドルの不変条件(2026-08-30、Finder起動実測の閉塞)

| ID | 仕様 | テスト |
|---|---|---|
| S53-1(v2) | **Commercial releaseが使うSwift helperは署名前に全数materializeする**: `stt-apple`を加えた`NATIVE_HELPERS`正本の現行11本を、通常edition buildとartifact factoryの両producerが同一materializerでpreflight前に生成する。**署名前preflight**はraw binary SHAもexact検証する。**署名後runtime**はDeveloper ID署名がMach-O bytesを正当に変えるためraw SHAを再要求せず、manifest owner/exact source SHA/binary内埋込source SHA/世代markerをread-only検証する。改変防止はcodesign deep/strictが所有する。missing/staleは顧客可視エラー経路へfail-closeし、packaged/test-host target asarで`swiftc`を起動しない | `swiftHelperLineage.test.ts` + `packagedSwiftHelpers.test.ts` + `packaging.test.ts` + `node scripts/check-required-native-helpers.mjs` |
| S53-2 | **日常buildとrelease署名を別のproducerにする**: 通常の`build:personal`は`CSC_IDENTITY_AUTO_DISCOVERY=false`で証明書の自動発見を止め、builderの入力が未署名・ad-hoc・Developer IDのいずれでも、finalizerがHardened Runtime付きad-hocへ正規化する。PersonalのDeveloper ID署名・公証は別入口の`artifact:personal`だけが、unsigned build→AppPackagingManifestに基づく署名→DMG署名→notarize→stapleの明示stageで所有する。Commercial finalizerは従来どおりouter appのdeep/strict検証、non-ad-hoc、exact 10文字Team ID、designated requirementのBundle ID / Apple generic anchor / Developer ID Application leaf OID / leaf OU=Team、Hardened Runtime、secure timestampを要求し、不一致を再署名せず失敗する。`codesign -dvvv`のAuthority displayは正常Developer IDでも`(unavailable)`になるため判定に使わない。nested signableごとのexact identity/entitlementはAppPackagingManifestとsign broker receiptが所有する。前提(CORE-0b): 実装未完了の日常buildに配布identityを与えるとTCC identityとrelease証跡を不必要に変更するため、配布を意図した明示pipeline以外はad-hocに閉じる | `packaging.test.ts` + `artifactFactory.test.ts` |
| S53-3 | **`.app`のビルド出力取込とDMG組立はsymlinkのターゲット文字列をそのまま保持する**: Node `cpSync`の`verbatimSymlinks: true`を必須にし、frameworkやdylibの相対リンクを元ビルドディレクトリへの絶対リンクに変換しない。directory-tree gateはframeworkの`Binary -> Versions/Current/Binary` / `Current -> A`連鎖をrealpathでtree内の実体へ正規化し、絶対・脱出・dangling・cycleリンク拒否は維持する | `artifactFactory.test.ts`(framework symlink-chain copy oracle) |

### S54. Commercial未認証readinessと顧客artifactの同一性(2026-08-31、実配布物S4閉塞)

| ID | 仕様 | テスト |
|---|---|---|
| S54-1 | **未認証中のloginを利用状況refreshから分離する**: Commercial header/accountはauth未確定・signed-out・quota timeout/failureのいずれでもloginを操作可能にし、login操作中だけ二重押下を抑止する。mainはPKCE開始をsingle-flight化し、1操作episodeにつきGoogle `/auth/v1/authorize`を1回だけ`openExternal`する。利用状況確認は8秒で終端化し、失敗後は再確認導線を出す。Commercialのmode名と利用可否を別表示にし、authenticated quotaの`entitledNow=true`かつ`blocked=false`が確認できるまでcloud利用可と表示しない。Commercial構成欠落時はPersonal BYOK/cloud-healthへ縮退しない | `commercialAdmission.test.tsx` + `commercial.test.ts` + `commercialBootstrap.test.ts` + `commercial-100-packaged-journey.ts` |
| S54-2 | **顧客へ渡すCommercial appはcustomer artifact profileでなければならない**: `commercial-live-initial`はserver/driver依存物検証用であり、顧客DMGのSHIP証拠に代用しない。顧客配布は`commercial-100` profileから生成し、実`.app`のhash検証済みruntime resource、exact `jidotsuyaku` callback宣言、Finder相当envでの未認証truthful UI、login click前browser/network effect 0、1 click=1 Google PKCE URLをsign前後に検査する | `artifactFactory.test.ts` + `commercial100PackagedJourney.test.ts` + `commercial-100-packaged-journey.ts` |

### S55. 全edition起動時credential hydrationの非同期隔離(v2、2026-09-05 Personal実機再発)

前提(CORE-0b): Electron 41.7.1の`safeStorage`復号は同期APIだけであり、macOSのlegacy Keychain・
locked Keychain・ACL確認待ちは呼出し元threadを無期限に止め得る。2026-08-31はCommercialで、
2026-09-05はad-hoc Personal再build後のAPI key復号で同じ閉塞を実測した。資格情報の用途にかかわらず、
main startupで同期復号してよいeditionはない。

| ID | 仕様 | テスト |
|---|---|---|
| S55-1(v2) | **全editionで、最初のmain windowを表示するまでKeychain/safeStorageを呼ばない**。main moduleのimport自体が失敗した場合も、bootstrapからOS表示言語の起動失敗を表示して終了し、無画面の常駐状態を残さない（`bootstrapFailure.test.ts`）。main thread上の一般設定readはcredential-deferredかつin-memory cacheへのeffect 0とし、`createCockpit`は同じ非secret settings snapshotを使う。Personalも保存済みOpenAI credentialを同期復元しない。画面共有保護は原因扱いせず、保存値の適用だけを維持する | `commercialCredentialStartup.test.ts` + `personalCredentialStartup.test.ts` + packaged legacy-Keychain window oracle |
| S55-2(v2) | **Commercial tokenとPersonal API keyは、それぞれ同じ署名対象 executableのedition別隔離workerで復号する**。worker guardとfull mainはbuild後も別chunkに保ち、workerはexact parent executable以外を拒否する。親のexact userData pathをclosed/bounded stdin requestで渡し、worker自身のdefault profileへfallbackしない。mainはwindow表示後にだけworkerを起動する。deadline超過・worker異常・locked/ACL待ちはworkerを終了し、遅延完了をgenerationで捨てる。credential実値をrenderer・argv・env・logへ渡さない。**parent identity probe(`lsof -Fn`)はlocaleを`LC_ALL=C`に固定し、`\xNN`逃がしをbyte復号してから比較する**(Finder起動=LANG無しで日本語app pathが必ず不一致になった、AP-87。両edition共通module `credentialWorkerParent.ts`) | `commercialCredentialStartup.test.ts` + `personalCredentialStartup.test.ts` + `credentialWorkerParent.test.ts` + `commercial-keychain-startup.ts` |
| S55-3(v2) | **credential hydrationだけではnetwork/login effectを発生させない**。成功時はin-memory credentialだけを確立し、Personal cloud health/provider refresh、Commercial購入回復/account refreshはhydration完了後の既存ownerが別操作として行う。timeout/late completionは新しい明示保存、auth/profile/relay/purchaseを変更しない | `commercialCredentialStartup.test.ts` + `personalCredentialStartup.test.ts` |
| S55-4 | **一般設定保存とlegacy credential移行はcredentialを巻き戻さない**。API keyを明示変更したpatchだけが暗号blobを書き、言語・表示・保存先等の保存はblobへeffect 0とする。blob確立前の旧平文keyは一般設定保存でcarry forwardする。Personal workerは一般設定を書かず、暗号化tempをfsync後にhard-link no-replaceでpublishし、競合時は既存blobを正として返す。成功後はmainが最新settingsから旧fieldだけを除く。明示保存のrevisionが進んだ後着worker結果は棄却する | `settingsStore.test.ts` + `personalCredentialStartup.test.ts` |
| S55-5 | **provider credentialはUserSettingsの既知キー射影の外へ出さない**。settings.jsonの読み書きとSafeSettingsは`USER_SETTINGS_KEYS`(`src/shared/types.ts`)への射影だけを通し、旧buildが書いた未知キーをload→saveで持ち回らない。UserSettingsに無いcredential形field(旧`cartesiaApiKey`等。S16-6でCartesiaの設定UI/保存を撤去した後も平文で残り、`toSafeSettings`のname-based除去をすり抜けてrendererへ渡っていた)は読込時にsettings.jsonから除去し、除去したfield名だけをログへ出す(値は出さない)。移行先は無い(現行コードに読み手が無い)ため、残存値は発行元での失効を促す。新しいprovider keyをUserSettingsへ足すとcredential形ガードが落ち、`credentialStore`(userData/*.bin)側への配線を強制する | `settingsStore.test.ts` + `settingsView.test.ts` |

S55-2/S55-4の保存側境界も同じである。Personalの明示API key保存は5秒期限の隔離workerだけが
暗号化し、main threadではsafeStorage read/writeを実行しない。設定patchはread→effect→persist全体を
直列化し、worker完了後に最新settingsへmergeする。quit開始時はactive workerを中断し、queued writeの
新規起動も拒否する（personalBillingEdition.test.ts）。

### S56. NinjaMic remote AudioServerPlugIn custom property transport(2026-09-01、実機S4閉塞)

| ID | 仕様 | テスト |
|---|---|---|
| S56-1 | **nmws/nmwd/nmwrのpayloadはremote CoreAudio境界だけCFDataで運ぶ**。driverは`cust`で3 selectorをCFPropertyList/qualifierなしとして公開し、Swift helperはCFPropertyListRef pointer sizeでGet/Setする。CFData内容の32/104/112-byte little-endian layout、Node decoder、payload SHA/cursor correlationは変更しない。CFData以外、長さ違い、未宣言selectorはeffect 0で拒否する。in-process driver table testだけで合格とせず、installed signed driverに対する`AudioObjectGetPropertyData`実呼出しと短いpayload receiptを受入証拠にする | drivers Rust custom-property/CFData test + `pcmPlayer.test.ts` + `ninjamic-diagnostics`実機 + short payload route E2E |

| S56-2 | **HAL full-mixの診断とアプリの送達証明を分ける**。WriteMixのcontext/PIDは入力readerでも現れるため、nmws/nmwrだけで個別アプリの音声所有権を主張しない。HAL client ID 0はHost専用で、明示qualification経路のアプリtokenとして拒否する。通常送話はS48-2のraw経路を使う。枠の再利用と停止timeout再試行は[driver lifecycle](../../drivers/docs/DESIGN.md)に従い、UIDとwire layoutを維持する。複数readerを残したままwriterを交代して実テスト音を受信でき、既定入出力を変えないことを実HALで検証する | `nativeNinjaMicToken.test.ts`+`redesign/ninjaMicWriteReceiptV2.test.ts`+`tests/e2e/virtualMic.e2e.ts`+driver SDK client lifecycle harness |

### S57. content-free process lifecycle journal(2026-09-01、クラッシュ切分け)

| ID | 仕様 | テスト |
|---|---|---|
| S57-1 | **Personal/Commercialのprimary main processは、閉じたschemaのlifecycle NDJSONだけを`userData`へ残す**。eventは`run-start` / `app-ready` / `window-shown` / `expected-quit` / `run-closed` / `render-process-gone` / `child-process-gone` / `unresponsive` / `uncaughtException` / `unhandledRejection` / `previous-run-unclean`に限定する。共通fieldはschema version、時刻、UUID run ID、PID、app/Electron version、editionだけ。例外はclass名、process終了はclosed reason/typeとexit codeだけを保存し、message/stack/name/service name、音声、書き起こし、URL、token、provider body、renderer payloadを受け取るfieldを持たない | `lifecycleJournal.test.ts`(closed schema / secret-bearing error negative) |
| S57-2 | **起動critical pathでfilesystemをawaitしない**。single-instance lockを取得したprimaryだけが非同期直列writerを開始し、`window.show()`より前のKeychain/network/audio依存を追加しない。書込失敗は握り潰して製品機能を継続する。active logは256KiB、backup 1本の最大2ファイルへrotateし、両方0600で作る | `lifecycleJournal.test.ts`(rotation / filesystem failure effect-zero) |
| S57-3 | **正常終了だけがactive markerを消す**。run開始時にatomic markerを置き、既存markerがあれば前回runを`previous-run-unclean`として記録する。`before-quit`は期待終了だけを記録し、既存の8秒cleanupが完了した後に`run-closed`をappendして、自分のrun IDと一致するmarkerだけを削除する。crash/SIGKILL/cleanup timeoutではmarkerを残し、次回起動で正常終了・main crash・renderer/helper異常を区別できる | `lifecycleJournal.test.ts`(unclean/restored/ABA owner check) + `quitGuard.test.ts` |

### S58. Personal system audio tap連続性とcross-lane speaker bleed(2026-09-01、YouTube実機S4閉塞)

| ID | 仕様 | テスト |
|---|---|---|
| S58-1 | **process tap aggregateはtapだけを入力/clock sourceにする**。物理既定出力をmain subdevice/subdevice listへ加えない。Bluetooth HFPマイク使用時に物理出力が16kHzへ切り替わっても、tap ASBD(通常48kHz)を唯一の変換元レートとする。既定出力変更listenerは不要で、tapは全system outputを継続取得する。helperの`ok:true`だけをreadyにせず、形式検証済みの最初のPCM16/16k/mono frameをmainへ渡した時点だけreadyとする。**初回だけでなく全relaunch**が10秒以内の最初のPCMを必須とし、stability windowもPCM後にだけ開始する。実機受入はwall時間とremote WAV音声時間の比が≈1、drift part分割0、aggregate Input-only | `audioTapSource.test.ts` + `systemTap.test.ts` + `systemTapResilience.test.ts` + Personal実機(20.85s wall / 20.85s audio、単一WAV) |
| S58-2 | **cross-lane speaker bleedはPCMを破棄せず、STT後の意味層で除外する**。remote/meの独立whisperは同じ音声でもfinal到着が数十秒ずれるため、到着壁時計と「直前me 1件」だけを根拠にしない。STTへ投入した各PCM batchの音声時計→会議時計anchorで逐次/live中のme投入停止を表現し、discontinuityを跨ぐeventはtimeline証拠なしへfail-openする。meをremoveできるのは、音声区間の重なり・remote原文との本文containment・bounded in-memory PCMのscale/±500ms lag不変な正規化相関の**3証拠すべて**が成立した場合だけ。録音/外部送信/PCM破棄はしない。履歴・PCM保持・計算量は上限付き。同時刻・同文でも音響的に独立した真正me、remote無音、離れた時刻の復唱は保持する。合成した確定前候補は構成元ごとの音声区間を保持し、全構成元が音響的に一致する場合だけ群をechoとして除く。一部が真正発話なら群を保持する。確定の先着・後着の両方で同じ判定を用いる。 | `crossLaneEcho.test.ts` + `crossLanePcm.test.ts` + `listenThread.test.ts`(20秒遅着、pause復帰、same-content independent、PCM byte-exact) |
| S58-3 | **STT sessionがfinal前に死んでも、最後のfinal以降の未確定PCMだけをAudioJournalからbyte-exactに1回replayする**。track/世代ごとにproviderの`final.endMs`を投入済み音声時計を上限にackし、`sessionAudioClock-lastFinalAudioEnd`のみを最大26秒(max utterance+pre-roll)まで巻き戻す。本文が意味層gateで非表示になってもaudio ackは進める。failure handlerはrewind/closeより先に現世代を同期invalidateし、遅着旧finalをeffect 0にする。capture時刻をframeと同じbounded ringに保持し、error時刻から逆算しない。確定済み音声を再送しないため、再認識本文の一致に依存したdedupeは不要。計画的provider切替ではreplayしない | `listenGate.test.ts`(確定済み20秒+未確定5秒から後半5秒だけをbyte-exact replay、意味層dropでもack、遅着旧final無効) |

### S63. OWNER同意済みローカル音声回帰gate

| ID | 仕様 | テスト |
|---|---|---|
| S63-1 | `local-corpus-replay-lib.ts`は追跡manifestをexact-key allowlistで解釈し、追加field、absolute path、symlink、workspace外、Git非ignore/追跡済みraw、非`0700/0600`、SHA-256/WAV metadata/duration不一致を拒否する。rawの保持・削除・送信境界の正はroot Security & Privacy §4.4とし、この例外を一般化しない | `localCorpusReplay.test.ts` + OWNER端末local gateの権限/SHA負の制御 |
| S63-2 | runnerはlegacy micの`post-stt-gain-v1`/6倍をmanifestから検証し、飽和の不可逆性を計数しつつ安全に1/6変換→実AEC→製品同等の6倍gainの順で処理する。新規mic収録は`pre-aec-raw16k`/gain 1だけとする。実AECの16kHz mono / 50ms pair、世代、連番、入出力数、hash、latencyを検査し、二重gainとAEC後gain省略を拒否する | `localCorpusReplay.test.ts` + OWNER端末local gate |
| S63-3 | AEC後のremote/me exact pairを同じmonotonic originからscenario指定の20ms/50ms cadenceで実時間送信する。端数frameは捨てずzero paddingもせず、再結合SHA-256で20ms/50msの両方をbyte-exact検査する。実`LocalWhisperStt`のme専用VADはmanifestの`pipeline.meVadAbsMinRms`と製品S62設定を一致させ、finalを`gateSttEvent`、`LogArbiter`、cross-lane echo、実`AppleTranslator`へ通す。本文はメモリ内でのみ使う。出力はcount、cadence/clock/drop/latency/process指標、content digest、manifest hashと`whisper`証跡に限る。`whisper`は開始前に実モデルbytesから逐次計算した`modelSha256`と、製品の起動引数/推論requestに対応する`decoder`(threads/beamSize/temperature/temperatureFallback/noLanguageProbabilities)だけを持つ。path・label・任意configは出さず、synthetic・モデル未読込はnull、読込後のREDでも取得済み証跡を保持する。この証跡単独を実音声試験の完了や意味品質の証明にしない | `localCorpusReplay.test.ts` + `localCorpusReleaseGate.test.ts` + `test:corpus:synthetic` + `gate:local-corpus` |
| S63-4 | runnerはloopbackの空きportを取り、`allowPortTakeover=false`で競合時に非所有PIDをkillせず`RED`へ閉じる。回帰中に起動したWhisper/translation PIDだけを追跡し、dispose後5秒で残る場合はそのPIDだけを強制停止してprocess leakを`RED`にする。動作中アプリの既定port/PID、音声device、会議、production、paymentに作用しない | `serverPool.test.ts` + `appleMt.test.ts` + OWNER端末local gateのleak=0 |
| S63-5 | `local-probe`は実コーパス/実AEC/STT/translation helper不在をtyped `SKIP`とするが、`owner-release`は同じ不在、一部scenario指定、digest未設定/不一致を`RED`非ゼロとする。`owner-release`は指定モデルの実SHA-256を製品`WhisperModelManager.WHISPER_MODEL_SHA256`と照合し、不一致は`whisper_model_mismatch`でmanifest/raw読込・port確保・helper起動より先に拒否する。hash読込不能は`whisper_model_unreadable`のREDとし、ファイル名だけでモデルを認定しない。`local-probe`は他モデルの比較を許可し実SHAを記録する。digestは1〜4個のexact SHA-256 allowlistに限定し、非決定的な実helperの有限な既知出力以外を受理しない。公開CIはsyntheticだけを実行しrawを持たない。`build-edition.sh`とartifact factoryの全実buildは、materialize/packageより前に同じOWNER-local gateを必須化し、fixture-effect-zeroだけを除外する。独立した不具合の切り分けに必要な一時診断appは通常のproduction設定で作成できるが、常用版へ置換せず配布せず、source/ASAR/native/modelのhashに`artifactPurpose=diagnostic-only`・実際の`releaseGate=RED`を結び付ける。録音harnessは診断appを明示したreceiptと`/private/tmp`配下の実体だけを受け入れ、診断結果をrelease PASSへ昇格させない。既定buildのskipフラグは設けない。OWNERが未決事項付き試作品の導入を明示要求した2026-09-11版は、この一時buildをローカル試用向けに導入可能とし、receiptへ`artifactPurpose=owner-prototype`・`releaseGate=RED`・復旧用旧appを記録する。配布合格とは扱わない | `localCorpusReleaseGate.test.ts` + `.github/workflows/local-corpus.yml` |

### S65. composition root分割(Phase 9、2026-09-06、move-only)

前提(CORE-0b): `src/main/index.ts`は約2,600行に全配線が集中し、変更のたびに音声・課金・UIの
関数が同じ閉包を共有していた。plan.md Phase 9の裁定どおり、**挙動・IPC channel名・閾値・
副作用の順序を一切変えず**に物理分割した。証跡: [RUNLOG-PHASE9](runlogs/RUNLOG-PHASE9-COMPOSITION-ROOT-2026-09-06.md)。

| ID | 仕様 | テスト |
|---|---|---|
| S65-1 | **所有分割**: `index.ts`(200行以下)はapp lifecycle(last-resort handler・single instance・lifecycle journal・startup-fatal・guarded quit・window-all-closed)と、`whenReady`内で3 runtimeのboot関数を**旧inlineブロックと同じ順序**で呼ぶsequencerだけを持つ(R10)。`runtime/UiIpcRegistry.ts`=BrowserWindow/caption rail/hotkey/quick caption/Language V2 service/**全`ipcMain.handle`登録**、`runtime/BillingRuntime.ts`=commercialEdition・relay/provider bootstrap・cloud authority hooks・Boost/processing-mode状態機械・通知・purchase recovery・deep link、`runtime/AudioRuntime.ts`=listen/speak/tap/AEC/mic/whisper model/言語runtime/`prepareFeatureStart`/`startListening`/音声IPC本体。旧module-scope変数のうち複数runtimeが読むものは`runtime/compositionState.ts`のES live binding(+setter)に置き、関数本体は移動前と同一テキスト | `uiIpcRegistry.test.ts`+`mainProcessHardening.test.ts`+`lifecycleJournal.test.ts`+`quitGuard.test.ts`(index.ts単体)+各source guard(`tests/helpers/compositionRoot.ts`経由でindex+runtimeの連結を読む) |
| S65-2(v2) | **IPC registry oracle**: 製品IPC(R2M 37ch=分割時の36ch+S66-2の`TRANSLATION_RETRY`、+Language V2の4ch)は`UiIpcRegistry`だけが`IPC.R2M.*`定数で`trustedIpcMain`に登録し、集合は分割前の`index.ts`が登録していた集合と一致する。`index.ts`は`ipcMain`を一切持たない。edition固有の`COMMERCIAL_*`は従来どおり`commercialEdition.install()`が所有し対象外。wrapperの引数個数は旧inline handlerと同じ(`trustedIpcMain`のpayload形状ガードを変えない) | `uiIpcRegistry.test.ts` |
| S65-3 | **依存方向**: `UiIpcRegistry`はBilling/Audioをimportせず、`index.ts`が`bindUiIpcRegistry(billing.uiRegistryDeps)`と`registerIpcHandlers({...audio.ipcPorts, ...billing.ipcPorts})`で接続する。`AudioRuntime`→`BillingRuntime`→`compositionState`は一方向で、Billing→Audioは`compositionState.prepareFeatureStart`(Audioが公開)越しのみ。runtime間の循環importを新設しない | `uiIpcRegistry.test.ts`(registryのruntime import禁止)+typecheck |

### S66. Boost不可理由の常時表示と失敗訳の一操作再試行(2026-09-06)

起動時のBoost利用可否は操作前にmainで自動評価する（2026-09-10 OWNER承認）。PersonalのAPI有無・到達性、Commercialの認証・同意・利用枠を、端末内LLM再検出から独立して表示する。Local起動時にcredential復元を理由とするLLM再初期化は行わない。実際の確認中だけ短いbusy表示を出し、未確認を「押すと判定する」という恒常状態にしない。Personal healthはactive booleanだけでなく不可理由の変化も通知し、キー変更時は旧probeを取り消して新しいキーを確認する。確認のみでBoost選択や有料処理は開始しない。回帰: `cloudCredentialTransition.test.ts`、`headerPerformanceMode.test.tsx`、packaged起動確認。


前提(CORE-0b): S61でBoostは「押すと理由別に分岐する入場button」になったが、押す前の画面は理由を
出さず、失敗した訳は`translationStates=failed`のまま行ごと消えていた(`slot()`がnullを返す)。
利用者は「なぜBoostが使えないか」「どの発言が訳せなかったか」を推測するしかなかった。
CORE-7の「現在どうなっているか→次に何をすればよいか→理由」を、状態正本からの投影として閉じる。

| ID | 仕様 | テスト |
|---|---|---|
| S66-1 | **Boost不可理由は閉じた判別共用体`BoostBlocker`から一文+一actionへ投影する**。`boostAvailability(state, language)`(`src/shared/processingState.ts`)が唯一のselectorで、`checking`/`available`/`transitioning`/`blocked`を返す。`blocked`は`entry`(入場前: `provider_credential_missing`/`provider_credential_rejected`/`signed_out`/`consent_required`/`no_allowance`/`account_blocked`/`offline`/`provider_unreachable`/`verification_failed`)、`degraded`(入場後: `BoostDegradedReason`の8値)、`leaving`(`cleanup_unverified`)の3段で、各理由はS26-9の全UI言語で互いに異なる一文と、Boost押下と同じ経路へ流れる単一の`action`+`actionLabel`を持つ。`processingPresentation`は`boostReason`としてこれをそのまま持ち、`boostDetail`/`boostAction`もここから導く(別の文言生成器を持たない)。Headerは`blocked`のときだけBoostの隣に`role=status`「クラウドを使えない理由」を常時表示し、compact gridでも独自行で隠れない(`.performance-toggle small`の非表示規則の影響を受けない)。Personal probe(`CloudHealthMonitor`)はfetch例外=`offline`、401/403=`configure_provider(cause: credential_rejected)`、その他非2xx=`service_unavailable`へ分類し(`CloudHealthState.failureCause`)、旧実装の「全失敗=service_unavailable」を廃止する。Commercialの分類は`boostEntryFromCommercialError`のまま(server-authoritative)。edition差は`BoostEntry`の供給元だけで、投影は共通 | `boostAvailability.test.ts`(全variant×UI言語・action整合・mutation fence・probe原因)+`headerPerformanceMode.test.tsx`(S66-1)+`cloudHealth.test.ts`+`processingState.test.ts` |
| S66-2 | **失敗した訳は発言ログで見え、一操作で同じsegment×言語だけ再試行できる**。`transcriptLines`はstate=`failed`の訳slotを`failure{reason,retryable}`付きの行として返し(旧: null=行が消える)、`TranscriptPane`は閉じた理由文(`translationFailureText`: `dependency-unavailable`/`rate-limited`/`unauthorized`/`invalid-output`/`adapter-failed`)と「再試行」buttonを表示する。再試行は`IPC.R2M.TRANSLATION_RETRY`(`listen:translation-retry`)へ`{segmentId, lang}`を送るだけで、rendererは再試行状態を持たない。mainは純関数`decideTranslationRetry`で`failed→queued`だけを遷移として認め(`done`/`queued`/`running`/未要求/非final/不明segmentはno-op、原言語への再試行もno-op)、`ListenPipeline.retryTranslation`が元segmentの話者から同じlane(`remote`/`me`)、同じ`lang`、同じ`translatorFor(track)`で`targets=[lang]`を再投入する(S52-4の自動drainからは同一keyを除き二重投入しない)。capture層に触れず(CORE-2)、他laneをblockしない(CORE-1)。逐次通訳laneの訳失敗(自動送話なし)は`classifyTranslationFailure`(listenと同じ純関数)で分類し、`SpeakTranscriptDraft.translationFailure`→`addSpeakTranscript`が同じ`translationStates=failed`として記録する。その再試行はlisten `me` laneのtext翻訳で訳を埋める(送話は利用者の別操作であり、この再試行では自動送話しない。未送出のspeechOutcomeを保持する。S4-6の送達補正による同一id再emitはretry後のtranslation状態を保持する)。表示形式「原文」では失敗行を出さない。`translationOutcomes`だけでstateが無いsegmentは失敗行にしない(内部観測のみ)。翻訳失敗した明示送話の原文は相手発言との一致で削除しない。復唱でも再試行元を保持する。 | `translationRetry.test.ts`(遷移・no-op・payload検証・理由文・分類・view行)+`translationRetryPipeline.test.ts`(zh→ja failed→queued→done、en→ko no-op、逐次lane me segment)+`transcriptPaneListening.test.tsx`(S66-2)+`uiIpcRegistry.test.ts` |
| S66-3 | **AsyncAPI `degraded`を入場後blockerへ投影する**。`degraded(reason=ceiling\|exposure_gate\|reserve_failed)`はserverが予約を延長できない事実で、logical sessionは生きている(予約済みrunwayは流れ続ける)。coordinatorはclientを止めず・session再作成timerも起こさず、`CloudRelayUnavailableReason`の`cost_ceiling`/`exposure_gate`/`reserve_failed`として`degrade`し、registrationのonErrorでlaneを端末内へ倒す(S61縮退。capture層に触れず音声を捨てない=CORE-2)。relay理由→`BoostDegradedReason`の写像は`boostDegradedReasonForRelay`(`src/main/cloudRelayContract.ts`)の1箇所で、`ceiling`/`exposure_gate`→`cost_ceiling`(platformの露出上限は顧客から見て同じ事実)、`reserve_failed`→`reserve_failed`。両理由はrecovery=`automatic_bounded`、action=`leave`(端末内処理へ戻す)の一文をS26-9のUI言語で持つ。`degraded(recovered)`はserver主導の縮退中だけ同じclient/attempt/epochで`onCloudAttemptReady`の再入場(fresh再検証)を要求し、接続断・利用枠停止など他理由の縮退は上書きしない。toastにしない。付随してS66-1の`service_unavailable`文を`connection_failed`と別文にした(同文だった) | `relay.test.ts`(S66-3: decode・client非停止・lane failover・recovered再入場/no-op・非上書き・写像)+`boostAvailability.test.ts`(S66-3 action/recovery・全縮退理由の文言相異) |
| S66-4 | **Boostのbusy状態(`boost_admitting`/`boost_starting`/入場判定`checking`)は必ず終端する**。これらはpresentation上`boostBusy=true`(クラウドボタン無効)であり、残ると利用者に復帰操作が一つも残らない。(1) Personal入場判定は`CloudHealthMonitor.resolveEntry()`が未判定ならfresh probeの完了を待ってから返し、`checking`のまま呼び出し側へ返さない。probe結果は監視ループ(`started`)の有無に関わらず反映し、`started`が決めるのは次回再検査の予約だけとする。(2) `checkBoostEntry`/`setMeetingProcessingMode('cloud')`は自分が公開したbusy状態を`ownsBoostTransaction(intentId)`で識別し、世代交代・例外・supersededを含む全ての抜け道で`releaseAbandonedBoostTransaction`を通す(`boost_starting`はproviderをLocalへ戻してから`unavailable(verification_failed, retry: manual)`を公開し、S66-1の一文+「再確認」を出す)。(3) `activateDirectBoostForCurrentMeeting`はrejectせずbooleanで返し、逐次通訳の完了待ちは`config.boost.speakIdleWaitMs`で有界とする。(4) 準備中の無効化に回転カーソル(`cursor: wait`/`progress`。macOSは「アプリが固まった」表示になる)を使わない | `cloudCredentialTransition.test.ts`(resolveEntryの終端・監視停止中・キー未設定)+`meetingProcessingMode.test.ts`(release経路・有界待機)+`boostAvailability.test.ts` |
| S66-5 | **保存済みキーを読み出せない状態を「未設定」と投影しない**(AP-91)。PersonalのKeychain読み出しは`PersonalCredentialHydrator`が`available`/`missing`/`unavailable`を返す。`unavailable`(worker失敗・期限切れ=OSの許可ダイアログ未応答)は`setOpenAiCredentialAccessBlocked(true)`として保持し、`CloudHealthMonitor.boostEntry()`は`unavailable(reason: 'credential_locked', retry: 'manual')`を返す。S66-1の投影は「APIキーをキーチェーンから読み出せません(アクセス許可が必要です)」+単一action=`retry`(もう一度読み出す)。読み出し成功・キー保存・キー削除は必ずこの事実を解除する。再試行(`resolveBoostEntry({retryCredential:true})`=利用者の明示操作)だけがmemoを捨てて`PERSONAL_CREDENTIAL_RETRY_TIMEOUT_MS`(60秒)で引き直し、自動更新経路は引き直さない | `personalCredentialStartup.test.ts`(投影・解除・再試行配線)+`boostAvailability.test.ts`+`uiCopyCoverage.test.ts`(10言語) |

### S67. engine⇄kakigori-server境界の整合(2026-09-12)

前提(CORE-0b): engineは`relay/protocol.ts`と`managedLlm.ts`でserver契約(`server/docs/contracts/*.yaml`)を**手書きで写して**おり、
asyncapi / openapi-llm を読むengineテストが無かった。2026-09-12の境界監査
([root audit](../../docs/audits/ENGINE-SERVER-BOUNDARY-AUDIT-2026-09-12.md))で、契約にある`degraded:backpressure`を検証器が弾いて
自ら接続を切る(B-3)、`consent_required`を`connection_failed`に畳んで無限再試行する(B-4)、LLM preflightが契約に無い
`/llm/v1/capabilities`へ行き404で議事録LLMが一度もreadyにならない(B-1)、LLM入口へuser JWTを送るが契約は`kk_*`/`cgt_*`のみ(B-2)
が見つかった。kakigori V2基本設計では公開path・token schemaは不変、LLM scopeはrelay sessionと別の**credential単位**、
計量の正本はserver側(clientはACK=争議証拠のみ)。engineはこれに合わせ、server未実装の発行口を**仮定として1箇所に隔離**する。

| ID | 仕様 | テスト |
|---|---|---|
| S67-1 | **`degraded(reason=backpressure)`はS66-3と同じ入場後blocker**。`RELAY_DEGRADED_REASONS`にbackpressureを含め、`CloudRelayUnavailableReason.backpressure`として`degrade`する(clientは止めない・session再作成timerなし)。`SERVER_DEGRADED_REASONS`に含めるため`degraded(recovered)`で同一client/generationのまま再入場する。Boost表示は既存の`service_unavailable`文 | `relay.test.ts`(S67-1: decode・非停止・recovered再入場)+`serverContractParity.test.ts` |
| S67-2 | **session作成(`POST /api/sessions`)の`consent_required`と`not_entitled`は利用者操作待ち**。`httpReason`は`consent_required`→`CloudRelayUnavailableReason.consent_required`(retry=`stop`、`boostDegradedReasonForRelay`→`BoostDegradedReason.consent_required`=after_user_action、`accept_consent`導線)、`not_entitled`→`quota_exhausted`(購入待ちのquota cadence。`boostEntryFromCommercialError`と同じ写像)。`forbidden`/`frozen`だけが`forbidden`(contact_support) | `relay.test.ts`(S67-2)+`boostAvailability.test.ts`(既存のconsent_required文) |
| S67-3 | **Commercial LLM入口はplatform usage tokenで認可し、user JWTを`/llm/v1/*`へ送らない**。`CommercialController.acquireLlmUsageToken()`が`POST /api/llm/usage-tokens`(**契約改版済み**: server main `7e2ebf00`、`x-contract-status: v2-draft`、実装はV2 apiプロセス(DEC-38)で未実装。path/payloadは`src/main/commercial/llmUsageToken.ts`の1箇所。応答はCommercial面に新設する`LlmUsageToken`の4 field、token種別は`cut_`系でEDdSA proof不要)を`/api/*`と同じJWT・同じ認可喪失lifecycleで呼び、`UsageToken`形(token/token_type=Bearer/usage_scope⊇llm.tokens/expires_at)をparseしてauthority generation単位でcacheする(期限30秒前に再発行)。`meteredLlmFetch`はBearer=usage token、LLM入口の401は**再発行1回→同じIdempotency-Keyで再送**し、JWT refreshや`api_stale_token`へ倒さない。`managedLlm.preflight`は発行成功=ready(capabilities probe廃止。modelはconfig固定)。発行口が404/403/402なら議事録LLMだけ不可(既存のsuspend)で、relay・翻訳・認可は無傷 | `commercialManagedLlm.test.ts`+`commercial.test.ts`(S67-3: 発行→401→再発行→再送、404で認可保持) |
| S67-5 | **relay originのallowlist**。V2はapi(`/api/*`)とrelay-api(WS)が別プロセス・別originになる(server BASIC §10.1)。engineは`/api/sessions`応答の`ws_url`を正としつつ、署名済みserver authorityの任意項目`relayOrigins`(正確なHTTPS originの配列。不正が1つでもあればauthority全体を拒否)を`CommercialRuntimeConfig.relayOrigins`へ通し、`RelaySessionApi`/`RelayClient`の`allowedWsOrigins`に渡す。未設定=API origin固定(現行V1と同じ) | `commercialRuntimeConfig.test.ts`(S67-5)+`relay.test.ts`(S67-5) |
| S67-4 | **server契約をengineテストが直接読む**(手写しの再発防止)。`serverContractParity.test.ts`は(1) asyncapi `DegradedPayload.reason` enum == `RELAY_DEGRADED_REASONS`(集合一致)、(2) engineが呼ぶ`/llm/v1/*` pathがopenapi-llmに存在、(3) S67-3の発行口がopenapi.yamlに現れたら`UsageToken`必須fieldを照合(現れるまでは仮定として通す)。契約側の変更はここで赤になる | `serverContractParity.test.ts` |

### S68. 柔軟な課金の表現(2026-09-12 owner方向。価格表の改訂はroot pricing-policy.json新版待ち)

前提(CORE-0b): ownerは「端末内(原価0)は完全無料で広告として配る/Boost(cloud)だけ前払いクレジット/料金は顧客が決める
(任意額の一括・月額)/累計支払額で特典解錠(例: 5万円でownerへの連絡コマンド)」を検討中([root計画 §2-4](../../docs/planning/CODEBASE-STRUCTURE-PLAN-2026-09-12.md))。
platform側は kakigori V2 R-46/R-47(`customer_set`はcreditに許さずserviceとして受ける)を採用済み・未実装。engineは
**型と純関数を先に置き**(CORE-7: typed state→単一selector)、画面と契約追従は価格方針の裁定(VISION §9 #14)後に配線する。
価格の数値はengineに持たない(Commercialはserver catalog、Personalは参照fixture)。
**`src/shared/billing/*`はkakigori課金パターンツールキット(server R-48、VISION §9 #16)の参照実装**であり、第二製品時に`@kakigori/billing-core`へ抽出する縫い目。
このディレクトリの純関数にengine固有のimport(`@shared`の他モジュール・main・renderer・electron)を足さない(`billingCoreIsolation.test.ts`で機械検査)。

| ID | 仕様 | テスト |
|---|---|---|
| S68-1 | **端末内の利用枠は料金モデルから導出する(S71、DEC-43)**。`LocalAllowance`=`unlimited`\|`monthly_hours{N}`。`parseLocalAllowance`は不正・欠落を無制限へ倒す(表示事実でfail-closedにしない=CORE-6)。`localAllowanceState`がN設定時だけ残量/枯渇を導出する。正の有限小数を許す。doorsは無制限、tiersのフリーは月4.5時間。利用時間の計測と停止導線はT144 | `flexiblePricing.test.ts` |
| S68-2 | **任意額(customer_set)はserviceの対価**。`CustomerSetTerm{min,max,cadence}`は運営版の外枠0〜1,000,000円の内側。`decideCustomerSetAmount`は税込整数だけを受け、**0円=`free_continue`(checkoutへ送らない)**、範囲外は理由付き。支援はBoostクレジットを付与しない(残高化しない)。**任意額チャージ**(owner 2026-09-12: `boost.topUp`、100〜1,000,000円、1円=1円で残高化、180日失効、cadence=one_timeのみ)は同じ`CustomerSetTerm`で表す別商品 | `flexiblePricing.test.ts`+`pricingPresentation.test.ts` |
| S68-3 | **特典はserverの`/api/me.feature_entitlements`を読むだけ**。`CommercialProfile.featureEntitlements`(`feature_code`+`source_kind`の一般形。欠落=[]、`cumulative_paid`を特別扱いしない)。解錠判定は`featureUnlocked`。閾値・失効文言はengineに置かない(権利が無い=解錠前と同じ表示) | `flexiblePricing.test.ts`+`serverContractParity.test.ts`(契約に現れたら形状照合) |
| S68-5 | **価格投影v2の型付き読取**。`src/shared/commercial-pricing-preview.json`(root owner-13の投影、schema `JidoTsuyakuPricingPresentation/v2`)は`parsePricingPresentationV2`だけが読む。key=`pricingModel`/`doors.monthlyPlan`/`tiers`(S71)/`policyVersion`/`liveSaleAllowed`/`local.allowance`(S68-1)/`boost{ticketPriceJpy,creditSen,validityDays,hourEstimatePhrase,volumeDiscount,bundles}`/`support{kind:'customer_set',minJpy,maxJpy,cadences,grantsBoostBalance:false,perks[{featureCode,thresholdCumulativePaidJpy}]}`。不正なセット価格・残高付与する支援・範囲不正・旧v1はnull=「価格表なし」表示(誤った数字を出さない)。perkの`featureCode`はserverの`feature_code`と一致させ、表示ラベルはengine i18n | `pricingPresentation.test.ts` |
| S68-7 | **購入draftは1つの判定で決まる**。`PurchaseDraft`=`tickets{quantity 1〜30}` / `top_up{amountJpy}` / `support{amountJpy,cadence}`。`decidePurchaseDraft(draft, 投影の条件)`が`ready{totalJpy, creditSen|null, confirmation}` / `free_continue`(応援0円) / `invalid{reason}`を返す。料金画面の購入composerは「買うもの」の3択→枚数stepperまたは額入力(+1回/毎月)→合計と残高増分(応援は「残高は増えません」)→閾値以上は「お支払い画面で再確認」の注記。正式提供前は`購入は正式提供の開始後に`のdisabled buttonで、checkoutは開始しない(S38-9) | `purchaseDraft.test.ts`+`billingSurface.test.tsx`(S68-7) |
| S68-6 | **一定額以上の任意額(支援・チャージ)の二重確認は基盤側(kakigoriがホストするcheckout=MoR)の責務**(owner 2026-09-12訂正)。閾値はserverの商品設定が正で、投影v2の`support.highAmountDoubleConfirmationJpy` / `boost.topUp.highAmountDoubleConfirmationJpy`は**表示用**(未公開=null)。engineは`decideHighAmountConfirmation(amount, threshold)`で`confirm_again`のとき額を再表示する**任意のUX**を持てるが、最終承諾はcheckoutの1回にまとめ、engine画面の有無で基盤の保証は変わらない(engineが最終承諾を代替しない) | `flexiblePricing.test.ts`(S68-6) |
| S68-4 | **法的文面は「対価」で書く**。UIの遊び(「応援」「お布施」)は可だが、法定表示・最終確認・領収書では対価として書き、`寄付/贈与/預ける/預かり/保証金/デポジット/プレゼント/抽選/景品`を使わない。既存の課金文面・法定fixtureを`legalCopyViolations`で回帰検査 | `flexiblePricing.test.ts` |

購入・アカウントの表示(S68-7、DP-1/DP-3、CORE-7): Boost購入の主見出しは「Boostチケット」一つ。
通常購入シートに利用状況を重複掲載しない。回復中の残高・処理条件・再確認は維持する。
アカウントの主表示は残高と管理操作。料金説明は置かない。パワーアップ・投げ銭・チケットの行は扉C(S70-4 の冗長経路)として残すが、販促文は付けない。契約・利用状況はアカウントから開く別表示へまとめる。
用途別換算時間は同じ残高の「残高の詳細」に折りたたみ、独立した利用枠のカードにしない。

### S69. 言語ペアのルートとBoostの明記(2026-09-12 owner裁定)

前提(CORE-0b): Boostの構成はペアごとに「早い・安い・うまい」で決め(T141ベンチ)、端末内が十分なら端末内、劣るならBoost。
どのペアがBoostになるかはUIに一目で分かるよう明記する(表・脚注・provider名なし)。実測の被覆は
[LANGUAGE-COVERAGE](../../docs/audits/LANGUAGE-COVERAGE-2026-09-12.md)(Apple STT 9 ⊂ Apple MT 19 ⊂ Whisper=OpenAI 57)。
edition差は無い(PRINCIPLES CORE-1)。UI配線は[T142](briefs/T142-pair-route-ui.md)。

| ID | 仕様 | テスト |
|---|---|---|
| S69-1 | **ペアのルートは事実から一意に決まる**。現行8言語外はcatalogの旧statusに関係なくunavailable。`pairRoute({localCaptionsQualified, appleSpeechSupported, cloudQualified})`→`local`(全部端末内)/`boost_enhances_speech`(字幕・翻訳は端末内、聞き取りをBoostで強化)/`boost_required`(端末内翻訳なし、Boostで解禁)/`unavailable`。入力はcatalogのpair×path status(T141の判定を流し込む)と実機のApple speech支持。`pairRoutePresentation(route, uiLanguage)`が唯一の投影で、option接尾辞・一文・選択可否を返す。文はprovider名を出さず、法的禁止語を含まない | `pairRoute.test.ts`(zh-Hans・arを含む4状態×ja/en) |
| S69-2 | **Local/Boost共通のApple文字起こし**: 現行8言語では全レーンApple SpeechAnalyzer固定。Boostやrelay接続で将来対応4言語を解禁せず、Apple障害をWhisper/cloud STTで隠さない。Boostの通訳音声・翻訳・議事録の輸送は従来のedition契約を維持する。現行言語選択制約はclient実行境界で強制し、歴史的なCore 12 catalog identity/保存履歴を改変しない。 | `appleOnlyPolicy.test.ts` + `sttFailOpen.test.ts` + `prepareSpeechLanguages.test.ts` + `languagePreferencesRace.test.ts` |

### S70. 投げ銭と、おねだり(2026-09-12 owner構想。2026-09-14 に独立エンジン onedari へ切り出し)

**実装の所在(2026-09-14)**: 判定・台帳・カードの状態機械・文言 catalog・図鑑は独立ライブラリ **onedari**(`/Users/taku/onedari`、npm 依存 `onedari`、仕様 O1〜O6 は同 repo `docs/SPECS.md`)。engine が持つのは配線(`App.tsx` の `useOnedari`)、演出(`src/renderer/src/onedari/Visuals.tsx`)、台帳の置き場と支払い事実と旧記録の移行(`src/renderer/src/onedari/host.ts`)、製品設定の期待値(`tests/tipNudge.test.ts`)だけ。文言は onedari `src/catalog/patterns/<lang>.ts`(自動通訳くんの語彙を含む文は `scope:'jido-tsuyaku'`)、製品の採用・schedule・禁止語は同 `products/jido-tsuyaku.ts`。

前提(CORE-0b): 課金は「基本無料 + Boostチケット(1枚1,000円) + 投げ銭」の3つだけ(任意額チャージは1,000円チケットと矛盾するため出さない。
累計特典は隠しメニューなので書かない)。投げ銭は静かに置く。払っていない人には**初日から毎日1回**(owner 2026-09-12 rev2: 黙る月は無し)、会議を絶対に邪魔せず一段落した瞬間に、
偉人の名言クソコラ・猫・ミニゲームなど100本以上のパターンで投げ銭をおねだりする。楽しみにしてもらう。×で即閉じる。Boost利用者と最近払った人には来ない。払った人には設定「一般」に「おねだりを表示する」のチェックが現れる(S70-1 `optIn`)。owner rev3+PM設計: **300円以上を一度払うと半年黙り、そのあとまた来る(チェック未操作の場合)。毎月の支援者にはずっと来ない。払った人はチェックをオフにすれば恒久に止められる(「止めたくて払った人」が止められない設計にしない)。オンにすれば支払い後も読み続けられる。払っていない人にオフのスイッチは無い(×で都度閉じる)。最初の3回は「コーヒー一杯おごるつもりで」の爽やかな頼み方。**パターンには偉人の名言をもじった「投げ銭版」(没後70年超のパブリックドメイン人物のみ。出典を「〜（投げ銭版）」と明記し、本人の言葉と混同させない)を各言語2本以上含む。概念の正本=[TIP-NUDGE.md](TIP-NUDGE.md)。

| ID | 仕様 | テスト |
|---|---|---|
| S70-1 | **おねだりの判定は純関数(onedari O1 `decide`)**。engine は `HostFacts{busy=会議中, eligible=S71-5, paid=支払い事実}` を渡すだけ。owner 2026-09-14: **既払いの間隔は「週1回」から「3〜7日のどこか」へ**(`schedule.intervalDays.paid={min:3,max:7}`、表示時に乱数で次回を抽選し台帳へ。未払いは `{1,1}`=毎日)。以下は 2026-09-12 の裁定(不変): 距離感(owner rev5 2026-09-12夜)=最初の3回は真面目(`stage:0`)→3回目のあと**7日間の沈黙**(`cooling`。前触れは沈黙だけ)→戻ってきたら全プール(名言・猫・丁寧な経緯の3本・白状の1本は抽選の一員)→**10回目からゲームとギャルゲーが混ざる**(会議直後は遊び、起動時は挨拶を優先) / 会議中=出ない / 会議を2回終えるまで出ない(`stranger`) / **払った人(投げ銭・チケット・月額)には週1回、払っていない人には毎日1回**(owner rev6: 半年黙るのは寂しい)/ 「おねだりを表示しない」の箱は払った人にだけ在り、入れると二度と出ない。月額プランは最初から入っているが外せる(外すと週1回) / 「また今度」=14日黙る / 瞬間限定の文言はその瞬間だけ。瞬間=`app_opened` / `meeting_ended` / `minutes_opened`。edition差なし | onedari decide.test.ts(O1)+ engine `tipNudge.test.ts`(製品設定の期待値) |
| S70-2 | **文言は言語ごとの書き下ろし(翻訳しない)**。12のUI言語それぞれに12本以上、その文化圏の物語・道化・ミームへのオマージュ(落語の下げ/見世物口上、Oliver Twist/バスカー、天橋芸人「有钱的捧个钱场」/一键三连、각설이타령/돈쭐、ラ・フォンテーヌの蝉、ハーメルンの笛吹き、caixinha/Pix、मदारी-जमूरा、pengamen/saweran、hát xẩm/lì xì、الحكواتي/جحا)。1本1呼吸(ja/zh/ko 60字、他130字以内)、金額は¥300だけ(空の給与明細の¥0を除く)、provider名・法的禁止語なし、責めない。ポーズ(bow/hat/juggle/tired/jump/wave)を文言ごとに固定。UI文言カタログの機械検査は`t()`の文言に適用し、書き下ろし集は onedari catalog.test.ts(O5: id 全言語一意・長さ・製品の禁止語=engine `LEGAL_COPY_FORBIDDEN_TERMS` と一致・金額 300/0 のみ)が検査する | onedari catalog.test.ts(O5)+ engine `tipNudge.test.ts`(S70-2: 禁止語の一致) |
| S70-3 | **表示は小さなカード、非モーダル、右下**。会議中・課金シート表示中・設定表示中は出さない。×=閉じる(回数を記録)、「また今度」=14日snooze、「300円から応援する」=料金シートを投げ銭で開く(`initialPurchaseKind='support'`)。**記録(2026-09-14)**: onedari の台帳 `jido.onedari.v1`(表示履歴・収集・「表示しない」設定。金銭状態ではない)+ host の支払い事実 `jido.tipNudge.paid.v1`(lastPaidAt/lastTicketAt/monthlyActive/累計。serverの購入履歴からの供給は未接続)。S70 プロトタイプの `jido.tipNudge.v1` は各 key が無い間だけ一度読んで移行し、以後は読まない(履歴・図鑑は空から=「不明」であり「未見」ではない)。カードの状態機械は onedari O3(一表示一遷移、シート・設定表示中は評価しない=`suppressed`)。撮影用の強制表示は `jido.onedari.force` | `onedariHost.test.tsx`(S70-3 移行)+ onedari useOnedari.test.tsx(O3/O4)+ `pricingWalkthrough.e2e.ts`(旧記録だけからの移行・支払い事実・月額の3経路を実機で撮影) |
| S70-5 | **偉人の名言はクソコラで出す**。onedari catalog の `visual:{kind:'quote', figure, portrait}`(演出の語彙 `CatalogVisual` = mascot/quote/cat/game/galge/ascii)。engine の `Visuals.tsx` が `visual` を描き、game/galge/quote の本文を `body` で差し替える。`src/renderer/src/assets/portraits/`にパブリックドメインの肖像(没後70年超、Wikimedia CommonsのPD表示、`manifest.json`に出典・ライセンス・目の座標)があれば実写を雑に切り抜き、`KusoKoraOverlay`が目の位置に水色の波打つ涙と下がった眉をペイント風に描く。無い間は額縁カメオ(涙付き)。猫編は`pose:'cat'`(空の餌皿を鳴らす猫)。`pose:'game'`は右下の小さなファミコン風ミニゲーム5種(投げ銭キャッチ/つうやくテニス/会議ジャンプ/誤訳インベーダー/ノイズたたき。人を的にしない=最低限のポリコレ。勝つと「今日のところは、ここまで」と自ら閉じる。負けは無い)。日本語は110本(名言87・猫11・芸と口上7・ゲーム5)。他言語は日本語への判定を抽象化して更新する | `tipNudge.test.ts`(ja≥100・名言≥60・猫≥10・ゲームあり・「寄付」等なし)+`pricingWalkthrough.e2e.ts`(名言2種・口上・ゲームを撮影) |
| S70-6 | **累計5万円以上の特典は隠さず書く**(owner rev6): 投げ銭カードに「累計5万円以上で、開発者が1時間、何でも相談に乗ります。相談内容を書いて送ってください。後日ご連絡します。内容によっては乗れない・連絡しないこともあります」。解錠はserverの`owner_direct_contact` entitlementで判定し、解錠後はアカウント画面に相談内容の送信欄(既存のサポート窓口へ`[開発者相談]`として送る) | `billingSurface.test.tsx`+`tipNudge.test.ts`(S70-6: 料金文面の禁止語) |
| S70-4 | **β構成=無料+投げ銭+Boostチケット+月額パワーアップの3扉**(owner 2026-09-13: 「ごちゃごちゃより、無料とおねだり・投げ銭・Boostチケットだけがシンプル」→同日「月額500円は普通に実装」)。買う物ごとに画面を分け、1画面1目的・数字1つ・1行説明。**A** ヘッダーの「クラウド」スイッチ横にチケット残枚数チップ(`data-ticket-chip`。Personalは非表示=`SHOW_TICKET_CHIP`)→ 料金と利用状況シート(見出し「Boostチケット」。**1枚 ¥1,000 / 3枚セット ¥2,850(5%お得) / 5枚セット ¥4,500(10%お得)** を縦の行(radio)で選ぶ。大きな中央寄せの数字や横長レイアウトは置かない。合計と約N時間分、launch-gated購入、残高・利用時間の目安・料金と失効条件)。会議画面から1タップ、購入まで2タップ / **B** サイドバー下端(`data-sidebar-foot`)に「無料プラン β」と「パワーアップ」→ `PowerUpSheet`: **¥500/月(税込)**、3行=使用時間が無制限に / おねだりが出なくなる / 追加機能(近日追加予定)が使えるように、launch-gated「月額プランをはじめる」、「いつでもやめられます。日割りの返金はありません」、下段に「法人でのご利用は お問い合わせ」=受託開発のリード / **C** 設定→アカウントにパワーアップ(月額500円)・投げ銭(300円から)・「Boostチケットと利用状況→チケットを買う…」の3行(冗長経路) / **E** おねだりの「300円から応援する」と設定の「投げ銭はこちら」→ `TipJarSheet`(300/500/1,000のプリセット+任意額、ひとこと200字、launch-gated、5万円特典を明記)。価格の正本 `commercial-pricing-preview.json` owner-12(`boost.bundles`、`volumeDiscount:true`、`monthlyPlan.priceJpy=500`、`support.minJpy=300`、top-upなし)。セット割引の根拠=残高は rate card(provider原価×3)で消費するので、全消費時の貢献率は 1枚59% / 3枚セット57% / 5枚セット55%(税抜比、決済3.6%控除後)で50%フロアを保つ(DEC-39 追記) | `billingSurface.test.tsx`+`commercialHeaderUx.e2e.ts` |
| S70-7 | **分岐と図鑑(owner 2026-09-14)**: すべてのおねだりは「払った分岐」(`accept`)と「断った分岐」(`decline`)を持てる。断った分岐は「また今度」の直後に短く表示してから閉じる(ギャルゲーの「……そっか。また今度ね。」を一般化。現行 20 本に付与済み)。**払った分岐は支払い完了で初めて見られ、図鑑に収集される**(集める人は全部払う仕掛け)。engine は投げ銭完了時に `nudge.paid()` を呼ぶ契約だが、投げ銭は launch-gated で完了イベントが未接続のため **現時点では払った分岐は開かない**([OPEN] 正式提供時に `TipJarSheet` の完了へ接続)。台帳 `collected[id]={ask,decline,accept}` と `collection()` selector は onedari O2-4。利用者向け図鑑画面は未実装(次の主題)。既存 299 本の `accept` は 0 本=分岐込みの大量投入は別スレッド(onedari `docs/AUTHORING.md`) | `tipNudge.test.ts`(S70-7: 分岐の有無と図鑑 selector)+ onedari decide.test.ts(O2-4)・useOnedari.test.tsx(O3-3/O3-4) |

## H. 検証・E2E

### S9. E2Eセルフチェック境界
| ID | 仕様 | 検証 |
|---|---|---|
| S9-1 | `JIDO_E2E=1` のときだけ `127.0.0.1:8299` にHTTPデバッグAPIを開く。未設定時はサーバを作成せず、外部インターフェースにはバインドしない | `debugServer.test.ts` |
| S9-2(v2) | 状態/Listen開始・停止/Speakタップ・フェーズ強制遷移をHTTPから直接操作できる。HTTP直操作は実デバイスの会議ルーティングを行わない。**rendererの「● 開始」を押す実経路は別の実音声E2Eで守る**: `JIDO_E2E_UI_PARITY`だけはI/O 0、通常の`JIDO_E2E=1`はScreenCaptureKit tapを止めない。開始IPC完了前にtap readyを待つ。`test:e2e:start-real`は実ボタン→tap準備完了→local Whisper→画面final→Stop→`remote.wav`/`segments.jsonl`→履歴を通し、再生フレーズが画面に1行だけ現れることも検査する | `debugServer.test.ts` + `runtimeAudioGate.test.ts` + `systemTap.test.ts` + `npm run test:e2e` + `npm run test:e2e:start-real` |
| S9-3 | PCM16/16kHz monoのmeeting/mic注入は800サンプルごとに順次渡す。micはSpeakとListen(me)の両方へ渡し、`finalize=1` は末尾に1秒の無音を追加する | `debugServer.test.ts` + V1/V2 |
| S9-4 | `npm run test:e2e`(`scripts/e2e/run.ts`)は既知の音声を生成・注入し、V1/V2/V5/V8/V11を文字列と状態で判定する。cloudプロファイルは**Apple FM不在時のみ**翻訳検査をSKIP扱いとし、localプロファイル(`test:e2e:local`)は翻訳検査を必須にする(旧記述の「Ollama不在時」「T2実装前のV5は合否対象から除外」はどちらも現行と不一致のため撤回) | `npm run test:e2e` |
| S9-6 | `JIDO_DEBUG=1` は**読み取り専用・内容非保持**の観測モード: `GET /state` のみ許可し、注入・操作ルートは403(JIDO_E2E限定のまま)。`/state`はstate・流量カウンタ・segment数だけを返し、STT/翻訳/prompt/system/source/spoken本文とstatus messageは返さない。renderer/mainコンソールも文字数とerror classに限定する。JIDO_DEBUG専用のWAV/JSONL writerと`debug-vmic`は廃止し、録音はS47の会議単位opt-inだけを通る | `debugServer.test.ts`+`debugPrivacy.test.ts`+`recordingOptIn.test.ts` |
| S9-5 | `POST /speak/live {"on":true|false}` でライブ通訳セッション(S8-10)を直接開始/終了できる(実デバイス切替は行わない)。`GET /state` はSpeakフェーズと受信済み翻訳音声の累計バイト数(`rtAudioBytes`)を返し、V8はこれで送受信を判定する | `debugServer.test.ts`+V8 |
| S9-8 | **(V13)表示タイムライン監査**: `JIDO_E2E=1`時、mainは送達成功したTRANSCRIPT/TRANSLATION/REMOVE/STATUSを`sendToWindow`で全量ジャーナル化し、`GET /transcript-journal`で返す(undefined own-propertyはnullへ正規化=AP-33のクリア意味論をJSON化で失わない)。E2Eはrendererと同一reducer(`transcriptTimeline`)で画面の見えを再構成し、純関数`auditTranscriptJournal`で機械判定する: **違反**=原文不変のままの確定訳消失(AP-33類)・done後の逆行。**仕様内(notice/統計)**=partial差し替え(S3-6)・速報訳の置換(S44-1)・S1-13の原文訂正と訂正時の訳クリア(S42-1)・me確定行の送達補正(S4-6)・S19エコー抑制のremove。全ジャーナルと判定は`scripts/e2e/reports/transcript-audit.json`へ保存し人手検証可能にする | `transcriptAudit.test.ts` + `npm run test:e2e`(V13) |
| S9-7(v2) | (V9/V10: main所有の実マイク経路クローズドループ)`JIDO_E2E=1`かつ`JIDO_E2E_MIC`指定時だけ`MicSessionController`の取込デバイスを上書きする(製品動作では常に無効)。`audio-play`が既定出力を変えずWAVをfull-duplex loopbackへ再生し、`audio-feed` 48k→main 16k STT lane→local Whisper→me finalの実経路を通す。gain既定0.05≒-26dB。V9の測定器は製品の送出先解決と分離し、低chの`Microsoft Teams Audio`/BlackHoleを優先する。NinjaMic 16chのmono readbackはCoreAudio channel mixで約1/100へ減衰する実測があるためで、製品のNinjaMic優先順は変更しない。親shellのAPI keyに左右されずlocal Whisperへ固定する。**v3**: `JIDO_E2E_MIC=off`は取込を完全停止する(注入E2Eへ実マイクが混入するとSTT音声クロックが二重計上され実時間の約2倍に進む。2026-08-23実測) | `micE2eLoopback.test.ts` + `micResolve.test.ts`+`micSession.test.ts`+`npm run test:e2e:mic`+V10 |

---

## S71. 料金モデルの切替(DEC-43、2026-09-14 owner裁定)

前提: 価格は正本JSONの投影。現在tierはprofile.planの暫定写像で既定free、月次使用秒はT144までnull。edition差は設けない。

| ID | 原則(1行) | テスト |
|---|---|---|
| S71-1 | **モデルは正本のデータ**。`pricingModel.active ∈ {'doors','tiers'}` を `parsePricingPresentationV2` が読む。欠落=`'doors'`(現行維持。表示事実で fail-closed にしない=CORE-6)。不正値=`null`(価格表なし) | `pricingPresentation.test.ts` |
| S71-2 | **分岐は単一 selector** `pricingModelView(preview, facts)`(`src/shared/billing/pricingModel.ts`、純関数)。出力=`{ model, sidebarFoot, doorB, profileMeters, showBalanceBlock, tipNudgeEligible, localAllowance }`。renderer はこれを投影するだけ。`doors` の出力は現行画面と**同一**(回帰ゼロ) | `pricingModel.test.ts` |
| S71-3 | **扉B(`tiers`)=プランシート**。見出し1つ「プラン」、縦の行(radio)でフリー/ベーシック/プロ、各行=名前+価格+1行(フリー「端末内 月4.5時間まで」/ ベーシック「端末内 無制限・同時通訳 約N分/月」/ プロ「端末内 無制限・同時通訳 約N時間/月」。N は `includedBoostSenPerMonth / 100000 × tiers.typicalHoursPer1000Jpy`(投影JSONのsen→1,000円換算) から算出、手打ちしない)。主ボタン1つ(launch-gated)。DP-1..8 を満たす。法定文面はカードに書かない。`doors` のときは現行 `PowerUpSheet` | `billingSurface.test.tsx` + `designLint.e2e.ts`(surface `plan-sheet`) |
| S71-4 | **プロフィールカードのメーター2本(`tiers` のみ)**。設定→アカウントに「端末内 今月 X / 4.5 時間」(フリー。`localUsedSecondsThisMonth=null` なら「端末内 月4.5時間まで」だけ)/ 「クラウド 残高 ¥X(約N時間)」。残高はメーター行に集約し、既存の残高ブロックはselectorの出力で非表示にする。端末内の上限がある行だけ末尾に「（毎月1日に戻ります）」を付け、独立した更新行は置かない(前払い残高は月次リセットの対象ではない)。文字13px以上、数字は大きくしない(DP-3 はシートの規則だがカードでも巨大数字は置かない)。`doors` は現行のまま | `billingSurface.test.tsx` + `designLint.e2e.ts`(surface `profile-meters`) |
| S71-5 | **おねだりの資格**。`tiers` では `facts.tier==='free'` のときだけ onedari の `decide` が走る(engine は `HostFacts.eligible=tipNudgeEligible` を渡し、false は `ineligible`)(ベーシック/プロは `quiet`、理由 `paid_tier`)。`doors` は S70-1 のまま。「表示しない」箱の規則は不変 | `tipNudge.test.ts` |
| S71-6 | **フリーの端末内上限(`tiers`)**。`localAllowance` は `tiers` かつ `free` のとき `{kind:'monthly_hours', hours:4.5}`、それ以外は `unlimited`。`parseLocalAllowance` は正の有限小数を許す(4.5)。停止導線は T144 | `flexiblePricing.test.ts` |

---

## S72. ノート = 停止→再開を跨ぐ会議の単位(2026-09-15 owner裁定)

前提(CORE-0b): owner「一回止めて開始したら録音が再開される。セッション切替は明示的に新規ノートを作る操作」。
決定3点(owner 2026-09-15): 停止のたびに派生物を最終化し再開後の停止で同じノートを更新する / 再開はアプリ起動内だけ(再起動後の開始は新規) /
「リセット」を「新しいノート」に改名して開始ボタン横へ出す。旧規則 S43-3(停止→開始=完全リセット)・S43-5(listening false→true=新しい会議)は本節が置き換える。

| ID | 仕様 | テスト |
|---|---|---|
| S72-1 | **ノート=`sessions/<stamp>/`(meeting.json の meetingId)。開始は「開いているノート」があれば再開、無ければ新規採番**。停止はノートを閉じない(run=ノート内の1区間)。ノートを閉じるのは「新しいノート」(THREAD_RESET)と終了だけ。起動直後はノート無し(再起動を跨ぐ再開はしない) | `listenSessionBoundary.test.ts` |
| S72-2 | **再開は同じ時刻系・同じジャーナルへ追記する**。`startedWallMs`/`t0WallMs`(S19-3/S35-3)は維持し、segments.jsonl/audio.jsonl の writer は停止で**flushのみ**(close は新しいノート/終了)。seq/at は連続。境界は meta `run_stopped`/`run_resumed`(`at`, `runIndex`, 再開run の `myLang`/`meetingLang`/`initialSelection`)で残す。旧reader は未知meta を無視する(S35-6) | `listenSessionBoundary.test.ts` + `sessionLog.test.ts` |
| S72-3 | **停止のたびに派生物を累積セグメントで再生成(上書き)**: `transcripts/<stamp>.md`・`minutes/<stamp>.md`・フォルダ内 `transcript.md`/`minutes.md`。自動命名は S31-4 のまま(手動命名は触らない)。「新しいノート」を Listen 中に押したときも旧ノートの派生物を同じ経路で生成してから閉じる(旧: 議事録なしで閉じていた)。履歴一覧は開いているノートを除外し続ける(停止中も本体の「現在のノート」が正) | `listenSessionBoundary.test.ts` |
| S72-4 | **run単位に戻すもの / ノート単位で保つもの**。run: 録音opt-in(S47-3)・Boost/処理モード(S61 会議単位=run)・cloud強制縮退(S52-2)・assembler/provisional/翻訳キュー/音声クロック/リトライ状態。ノート: 確定セグメント・ContextStore・LiveMinutes・議事録cache・`threadGeneration`。`resetRunState()`(再開) ⊂ `resetConversationState()`(新しいノート) | `listenSessionBoundary.test.ts` |
| S72-5 | **renderer のノート境界は `AppStatus.note.stamp` の変化で判定する**(listening の立ち上がりではない)。本体・字幕レール・timeline監査が同じ規則(`transcriptAfterNoteChange`)。停止中はログを保持、再開で追記、新しいノート(stamp変化または null)で空にする | `experienceConnection.test.ts` + `listenSessionBoundary.test.ts` |
| S72-6 | **UI**: 開始ボタンは「開いているノートがあり停止中」なら「● 再開」、それ以外は「● 開始」。同条件でヘッダー開始ボタンの隣に「新しいノート」ボタンを出す(Listen中は…メニューとサイドバーのみ)。サイドバー compose・…メニュー・確認ダイアログの文言を「新しいノート」に統一し、サイドバーの現在行は「現在のノート」。確認ダイアログ(S13-1)は維持 | `headerPerformanceMode.test.tsx` + `uiCopyCoverage.test.ts` |
| S72-7 | **ノートを開くのは会議(開始)だけ**。逐次通訳(standalone speech)は開いているノートがあればそこへ追記し(発言ログを消さない)、無ければ従来どおり独立journalを開いてその発話の停止で閉じる(S60-9の「直前会議へ混ぜない」は維持。独立記録は再開の対象にならない) | `listenSessionBoundary.test.ts` + `translationRetryPipeline.test.ts` |

---

## 関連文書

- [PRINCIPLES.md](PRINCIPLES.md) — 不変条件 CORE-0〜CORE-8(実装前に必ず)
- [ANTIPATTERNS.md](ANTIPATTERNS.md) — 症状から引く事故ログ
- [REQUIREMENTS.md](REQUIREMENTS.md) — engine要求と受け入れ検証の唯一の正
- [archive/SPECS-retired.md](archive/SPECS-retired.md) — 廃止された仕様
