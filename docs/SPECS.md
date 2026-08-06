# 仕様定義とテスト対応表

テスト駆動の基準文書。仕様IDはテスト(`tests/*.test.ts`)から参照する。
変更時は必ず対応するテストを先に書く。

## S1. 認識(STT)

| ID | 仕様 | 検証 |
|---|---|---|
| S1-1 | 発話は言語自動判定され、原文は検出言語のまま書き起こす(ja→ja / en→en / zh→zh)。言語を強制しない | `npm run test:listen`(結合)+ S1-4 |
| S1-2 | 無音・Whisper定型ノイズ("[BLANK_AUDIO]"等)はセグメントとして出力しない | unit: noise regex |
| S1-3 | partialは推論完了ごと(~400ms)、無音700msまたはflushでfinal確定。finalは絶対に落とさない | `npm run test:listen`(結合) |
| S1-4 | whisper-serverのlanguage応答(コード/英語名)を言語コードへ正規化する。未知言語はundefined | `langs.test.ts` |
| S1-5 | whisper-serverの死活を監視し、落ちていたら自動再起動する。推論のfetch失敗は再起動後に1回リトライし、セッションを止めない | 結合(`test:listen`)+実機 |

## S2. 翻訳レーン

| ID | 仕様 | 検証 |
|---|---|---|
| S2-1 | final確定ごとに、原文言語**以外**の {ja, en} ∪ {自分の言語} をすべて生成する。<br>ja原文→en訳 / en原文→ja訳 / zh原文→ja+en訳 / 言語不明→ja+en訳 | `langs.test.ts` |
| S2-2 | 訳は `translations[lang]` に言語別格納し、ストリーミングで逐次更新する | 型+結合 |
| S2-3 | LLMは **OpenAIキー > ローカルOllama > 無効** の優先で自動選択。無効時はUIに明示する | `llm.test.ts`(モデル選択)+目視 |
| S2-4 | ローカルLLM(thinkingモデル)の `<think>` ブロックは出力から除去する | `llm.test.ts` |
| S2-5 | LLM応答のJSONは前後のノイズがあっても頑健にパースする | `llm.test.ts` |
| S2-6 | OpenAIキーは**1トークンの実呼び出しで検証**し、無効キー・クレジット切れならOllamaへ自動フォールバック+理由をUIに表示する。通訳のリアルタイムレーンも検証済みOpenAIのみで有効 | 実機(Zoom実地で発覚) |
| S2-7 | 相手ソースの解決はBlackHole優先。テストモード時代に保存された実マイクのラベルはBlackHole導入後は無視する | `micResolve.test.ts` |
| S2-8 | 同一セグメントの原文が伸長されたら結合後の全文を再翻訳し、同一IDの訳を差し替える。実行中の再翻訳は重ねず最新テキストを1回だけ後続実行する。subtitle出力は指定言語の訳文1つのみとする | `segmentMerge.test.ts`(R17)+結合 |

## S3. 発言ログ表示(4ビュー)

| ID | 仕様 | 検証 |
|---|---|---|
| S3-1 | 既定は日英併記: 各セグメントを **EN行→JA行** の順で表示。原文が日英以外(zh/不明)の場合のみ原文行を先頭に追加 | `transcriptView.test.ts` |
| S3-2 | **同一テキストを同一セグメント内で二重表示しない**。訳が未着のスロットは原文の複製ではなくプレースホルダ(text: null) | `transcriptView.test.ts` |
| S3-3 | 原文ビュー: 検出言語の原文1行のみ | `transcriptView.test.ts` |
| S3-4 | ENビュー: 英語のみ(en原文またはen訳)。未着はプレースホルダ | `transcriptView.test.ts` |
| S3-5 | JAビュー: 同上の日本語版 | `transcriptView.test.ts` |
| S3-6 | partial(未確定)はビューに関係なく原文1行のみ(グレー)。確定後に訳行が現れる | `transcriptView.test.ts` |
| S3-7 | 自分のAI発話(me)は「母語原文+実際に発話した訳」を通常セグメントと同じ規則で表示 | `transcriptView.test.ts` |
| S3-8 | 同一話者・同一言語の確定発話が2秒以内に続く場合は先行セグメントと同一IDで結合表示する。me確定文が直近30秒の相手確定文と類似する場合は二重記録として破棄する | `segmentMerge.test.ts`(R17)+結合 |

## S4. Speak

| ID | 仕様 | 検証 |
|---|---|---|
| S4-1 | 録音キー2回タップ(または長押し)で**通訳モード開始**、ワンタップで確定→翻訳→AI発話、翻訳中/発話中タップはbarge-in | 結合(実機) |
| S4-2 | 相手チャンネル(会議音声)の取込停止は**TTS発話中のみ**(自TTSモニタの再取込防止)。通訳モード録音中も相手の書き起こし・翻訳は止めない | `micRouting.test.ts` |
| S4-4 | 通訳モード録音中もシステムスピーカーはミュートしない(相手の声は常に自分の耳に届く) | 実機 |
| S4-5 | **通訳モードは自分の発話だけを拾う**。STTは言語自動判定とし、自分の言語以外と判定された区切りは破棄する(スピーカーから回り込む相手の声の混入対策)。マイクキャプチャはエコキャン有効(S7-6) | `micRouting.test.ts`+実機 |
| S4-3 | PTTマイクの解決: 明示選択はそのまま。「システム既定」選択時、会議ルーティング中(既定入力=仮想マイク)は実マイク(ルーティング前の既定入力)へ解決する。見つからなければ非仮想の先頭 | `micResolve.test.ts` |

## S5. 議事録

- S5-1 登録フォルダへ保存(初回選択→記憶)。Inkdown連携はオプトインで保存先が切替わる(§11)

## S6. 音声セットアップ(v3 タップ方式・既定デバイス無変更)

| ID | 仕様 | 検証 |
|---|---|---|
| S6-1 | 仮想マイクドライバ(BlackHole 16ch)はアプリに**同梱**し、初回起動時に自動インストールする(macOS管理者認証1回。用途は通訳AI音声の注入口のみ) | 実機+目視 |
| S6-5 | 復元時、保存していたデバイスが存在しない場合はスキップする(抜かれたヘッドセット等) | `audioPlan.test.ts` |
| S6-7 | AI音声経路の自己診断: テストトーンをBH16へ再生し入力側で受信検証。OKなのに届かない場合は会議アプリのマイク固定が原因と案内(推奨設定は「システムと同一」) | 実機 |
| S6-8 | **通訳モード区間のみ**既定入力→BH16へ一時切替(会議アプリへは無音、AI音声のみ届く)。idle復帰・barge-in・ウォッチドッグ・アプリ終了のいずれでも必ず実マイクへ復元。既定出力・音量には一切触れない | `audioPlan.test.ts`+実機 |
| S6-9 | 会議音声は**システム出力タップ**(Core Audioプロセスタップ, 自プロセス除外)で取得する。聞こえ方・音量操作はアプリなし時と完全同一(R15)。旧方式(BlackHole 2ch/リレー/複数出力装置)は全廃、旧装置は起動時に自動掃除 | `npm run test:tap`+実機 |

## S7. 自分の声(常時ロギング)

v3: 通常時の生声は**会議アプリが実マイクを直接使う**(アプリを経由しない)。
アプリは同じ実マイクを並行キャプチャしてme書き起こしに使う。

| ID | 仕様 | 検証 |
|---|---|---|
| S7-1 | Listen中は自分の実マイクを常時キャプチャし、話者「me」として言語自動判定で書き起こし・翻訳・議事録に含める | `micRouting.test.ts`+結合 |
| S7-4 | マイクフレームの振り分け: recording→Speak(通訳)/ idleかつListen中→me書き起こし / translating・speaking→破棄 | `micRouting.test.ts` |
| S7-5 | 通訳モードで話した内容は「me: 原文+実際に発話した訳」としてログ・議事録に記録する(S3-7) | `transcriptView.test.ts` |
| S7-6 | 自分のマイクキャプチャはエコーキャンセル有効で開く(スピーカーから出る相手音声の二重書き起こし抑制)。加えてme確定はS3-8の類似度ガードで相手発話の写り込みを破棄する | 実装+実機 |
| S7-7 | マイク解決は常に具体的な実マイクdeviceIdへ固定する('default'追従禁止。通訳モード区間の既定入力切替でBH16を拾わないため) | `micResolve.test.ts` |

## S8. リアルタイム通訳レーン(gpt-realtime-translate)

参考実装: [epistra/EpiAgent](https://github.com/epistra/EpiAgent)(実マイク→Realtime Translation→仮想マイクのMVP)。
通訳モードの多段パイプライン(whisper→LLM→TTS)を、キーがある場合は音声→音声の単一ストリームに置換する。

| ID | 仕様 | 検証 |
|---|---|---|
| S8-1 | OpenAIキー設定時、通訳モードは `gpt-realtime-translate`(WS `/v1/realtime/translations`)の音声→音声ストリーミングで動く。入力言語は自動判定、出力言語は会議言語。フレーズごとに順次AI音声が相手へ届く。キー未設定時は従来のローカル段階パイプラインへフォールバック | `realtimeSpeech.test.ts`(レーン選択) |
| S8-2 | マイク16kHz PCM16は24kHzへ線形補間リサンプルして送信。受信音声は24kHz PCM16 | `realtimeSpeech.test.ts` |
| S8-3 | サーバイベント(output_audio.delta / input_transcript.delta / output_transcript.delta / error)を頑健にパースする(未知タイプ・壊れたJSONはnull) | `realtimeSpeech.test.ts` |
| S8-4 | 受信音声はrendererでプリロール付きジッタバッファ(既定500ms)を介してBlackHole 16chへ連続再生する(EpiAgentの `--output-preroll-ms` 相当) | 実機 |
| S8-5 | 終了タップで入力送信を停止し、残出力のドレイン(イベント途絶800ms、最大5s)後にidleへ。入力/出力transcriptを「me: 原文+訳」としてログ・議事録に記録(S3-7/S7-5) | 実機+結合 |
| S8-6 | 会議ブリーフ、ローリング要約、直近の確定発言を優先順に600推定トークン以内へ圧縮し、Realtimeセッションのinstructionsへ開始時・更新時に注入する。translationsエンドポイントがinstructionsを拒否した場合は、instructionsなしの更新を1回だけ再送して文脈なしへ自動デグレードする | `contextInjection.test.ts`(R12/R14) |

## S9. E2Eセルフチェック境界

| ID | 仕様 | 検証 |
|---|---|---|
| S9-1 | `JIDO_E2E=1` のときだけ `127.0.0.1:8299` にHTTPデバッグAPIを開く。未設定時はサーバを作成せず、外部インターフェースにはバインドしない | `debugServer.test.ts` |
| S9-2 | 状態/Listen開始・停止/Speakタップ・フェーズ強制遷移をHTTPから直接操作できる。Listen開始では実デバイスの会議ルーティングを行わない | `debugServer.test.ts` + `npm run test:e2e` |
| S9-3 | PCM16/16kHz monoのmeeting/mic注入は800サンプルごとに順次渡す。micはSpeakとListen(me)の両方へ渡し、`finalize=1` は末尾に1秒の無音を追加する | `debugServer.test.ts` + V1/V2 |
| S9-4 | `npm run test:e2e` は既知の英日音声を生成・注入しV1/V2を文字列で判定する。Ollama不在時の翻訳検査とT2実装前のV5は合否対象から除外する | `npm run test:e2e` |

## S10. 話者分離 V1(R16)

| ID | 仕様 | 検証 |
|---|---|---|
| S10-1 | 相手音声のfinalは、同一Listenセッション内で最大2個の匿名クラスタへオンライン分類し、確信できる場合は安定した`S1`/`S2`、低信頼時は`S?`を付ける。`me`セッションは話者分離を通さない | `diarize.test.ts`(クラスタ純ロジック)+PM実機E2E(R16) |
| S10-2 | partialは話者埋め込みを待たず即時通過させる。finalは埋め込み処理時間によらず入力順を維持し、helperのtimeout/crash時も落とさず`S?`でSTT・翻訳を継続する。モデル不在・機能無効でwrapperを適用しない場合は既存`S1`互換とする | wrapper結合+PM実機E2E(R16) |
| S10-3 | 音声時刻は投入済みPCM16/16kHz monoのサンプル数で管理し、finalの時刻窓を固定長リングバッファから切り出す。短い・小音量・clipping過多の窓はcentroidを更新せず、クラスタ状態はListenのstart/stopごとに破棄する | `diarize.test.ts`(ring境界・EMA更新有無) |
| S10-4 | R17の確定後処理順は `STT final → speaker確定 → 同一話者集約 → 翻訳/ContextStore/議事録` とし、`S?`を既知話者へ推測結合しない | `segmentMerge.test.ts`+PM実機E2E(R16/R17) |
