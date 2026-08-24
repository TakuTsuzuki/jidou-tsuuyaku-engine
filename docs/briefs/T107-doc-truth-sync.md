# T107: engine文書と実装の乖離解消(T78 A残の完了)

**発行**: PM(Claude) 2026-08-24 / **実装**: Codex CLI(`gpt-5.6-sol`) / **前提**: worktree `claude/compassionate-bell-2f5f03`(`ccffa1d`)

## 0. なぜやるか(CORE-0b: 前提を書く)

[OSS文書品質ルーブリック](../../../docs/audits/OSS-DOC-QUALITY-RUBRIC-2026-08-24.md)の軸3「実装との一致」が
3/5で、総合69/100の主要減点の一つ。減点根拠は「現役文書が撤廃済み機構(Ollama / Inkdown / 旧サンプルレート /
Deepgram・AssemblyAI / macOS say)を**現行仕様として**記述していること」であり、[TASKS.md](../TASKS.md) T78の
「A残」がまさにそれ。本packetでA残を閉じる。

**この作業の前提(消えたら再検討)**: 下記§1〜§6の事実は2026-08-24にPMが独立監査で
`file:line` 単位で実測したもの。**Codexは事実の再調査から始めず、記載の`file:line`を1件ずつ確認して
差し替える**。確認して事実と異なる場合は、直さずPMへ報告すること(監査の誤りの可能性がある)。

**T78の教訓(必読)**: 「A=実装が正」は**実装が正しいという仮定**に立つ。2026-08-12にS6-1で
「古かったのは実装のほう」という逆転が実際に起きた。本packetの対象は
「撤廃が別途決定・実行済みで、文書だけが取り残された」型に限定してあるため逆転はないが、
**§1〜§6以外の行へ判断で手を広げないこと**。

## 1. 関連CORE / 関連AP

| ID | この作業での意味 |
|---|---|
| [CORE-0](../PRINCIPLES.md#core-0) | 修正はインスタンスでなくクラスに適用する。Inkdown・Ollamaは**文書と死にコードの両方**に残骸があり、§6まで含めて1クラスとして閉じる |
| [CORE-0b](../PRINCIPLES.md#core-0b) | 差し替えた行は「なぜ旧記述が誤りか」が読者に伝わる形にする(履歴記述として正しい行は**触らない**。§7参照) |
| [CORE-4](../PRINCIPLES.md#core-4) | **S8-2の差し替えで16kHzを否定しないこと**。16kHzはSTTレーンの正規形(`PCM_SAMPLE_RATE`=`src/shared/pcm.ts:8`)のまま。48k取込→24k直送は**Realtime送信レーンだけ**の話。CORE-4本文は変更対象外 |
| [CORE-5](../PRINCIPLES.md#core-5) | 差し替え文へ特定言語ペアを新たに書き込まない |
| [AP-20](../ANTIPATTERNS.md#ap-20) | §5で本文中の「6点観測(S9-6 v3)」をv4へ追随させる。AP本文の主張自体は変えない |

## 2. 対象ファイルと作業(A: SPECS.md)

対象=`docs/SPECS.md`。**行番号は目安。仕様IDで特定して差し替える**。テスト列は指示がある行以外は変えない。

### A-1. S2-6(:117付近)— OllamaフォールバックはApple FMへ

実装事実: 検証は`max_completion_tokens: 32`+8秒timeoutの実呼び出し(`src/main/pipeline/llm.ts:136-146`)。
失敗時は`detectAppleFm(lane)`へ(`src/main/pipeline/llm.ts:163`、実体`:104-120`)。Ollamaレーンは削除済み
(`src/main/pipeline/llm.ts:10`、`src/main/config.ts:82`)。理由分類は3種(`src/main/pipeline/llm.ts:150-159`)で、
`max_tokens|output limit|could not finish`は**認証・課金が通っている扱いでOpenAI継続**。UI表示は
`openAiUnavailableReason()`を`AppStatus.message`へ載せる(`src/main/listen.ts:268-283`、
表示先`src/renderer/src/components/HeaderBar.tsx:163`)。後半「通訳のリアルタイムレーンも検証済み
OpenAIのみで有効」は現行どおり正しい(`src/main/speak.ts:469-487`)。

差し替え後の仕様セル:

> OpenAIキーは**小さな実呼び出し**(`max_completion_tokens=32` / 8秒timeout)で検証し、無効キー(401)・
> クレジット切れならApple Foundation Modelsへ自動フォールバックし、理由をUIへ表示する
> (「OpenAIが利用できないためApple Intelligenceで続行中: <理由>」)。出力上限系のエラーは認証・課金が
> 通っている証拠としてOpenAIを継続する。通訳のリアルタイムレーンも検証済みOpenAIのみで有効
> (旧Ollamaフォールバックは2026-08-11に削除済み=S2-3(v2))

### A-2. S12-3(:287付近)— Inkdown廃止・📝ボタン不在

実装事実: 書き出し先は登録フォルダのみ(`src/main/minutesFile.ts:5-8`、`saveMinutesToFolder`は`:32-36`、
`src/main/listen.ts:1610`)。**📝ボタンは存在しない**(UI v2は絵文字アイコン禁止=
`src/renderer/src/components/HeaderBar.tsx:15-16`)。現行導線は3つ:
議事録パネルの「書き出す」(`src/renderer/src/components/MinutesPanel.tsx:88-97`)/
ヘッダー「…」メニュー(`HeaderBar.tsx:165-171`→`src/main/headerMenu.ts:136-140`)/
ペインメニュー(`src/main/headerMenu.ts:92-96`)。いずれも`MINUTES_EXPORT`(`src/shared/ipc.ts:25`)→
`listen.exportMinutes()`(`src/main/listen.ts:1612`)。純関数共用は現行どおり正しい
(`renderTranscriptMarkdown`を手動`:1636`と自動`:1887`が共用)。

差し替え後の仕様セル:

> 手動エクスポート(議事録パネルの「書き出す」/ヘッダー「…」メニューの「議事録を書き出す…」/ペインメニュー)は
> **登録フォルダ保存のみ**とし(S5-1(v2)でInkdown連携は廃止)、自動保存(S12-1)と同じtranscript純関数
> `renderTranscriptMarkdown`を共用する

### A-3. S13-1(:292付近)— 🔄ボタンは存在しない

実装事実: ソース全体で`🔄`はヒット0。現行導線は、サイドバー先頭のComposeIconボタン
(`src/renderer/src/components/HistorySidebar.tsx:129-136`、意図は`:50-51`)/ ヘッダー「…」メニュー
(`HeaderBar.tsx:165-171`+`src/main/headerMenu.ts:132-135`)/ ペインメニュー(`headerMenu.ts:98-101`)。
確認ダイアログ(`src/renderer/src/App.tsx:506`)・renderer初期化(`:507-511`)・main側stamp新規採番
(`src/main/index.ts:875-876`、`src/main/listen.ts:513`)は現行どおり正しい。

差し替えは**冒頭の導線部分だけ**:

> サイドバー左上の「新しい会議」ボタン(SVG=ComposeIcon)、またはヘッダー「…」メニューの
> 「スレッド更新」で現在のスレッドを初期化する:

以降(rendererの発言ログ〜確認ダイアログを挟む)は現行のまま残す。

### A-4. S9-4(:596付近)— SKIP判定はApple FM、V5は合否対象

実装事実: SKIP条件は`hasAppleFm()`(`scripts/e2e/run.ts:97-98`、detail=`'Apple FM unavailable'`(`:183`,`:218`))。
localプロファイルは`translationRequired: true`でSKIP不可(`scripts/e2e/profile.ts:20-21`)。
**V5は現在ふつうに合否判定される**(`scripts/e2e/run.ts:222-240`)。判定対象は
V1/V2/V5/V8/V11(+`llmEngine`、`V8 live拒否(S30-6)`、`V11 zh(R23)`)。

差し替え後の仕様セル:

> `npm run test:e2e`(`scripts/e2e/run.ts`)は既知の音声を生成・注入し、V1/V2/V5/V8/V11を文字列と状態で
> 判定する。cloudプロファイルは**Apple FM不在時のみ**翻訳検査をSKIP扱いとし、localプロファイル
> (`test:e2e:local`)は翻訳検査を必須にする(旧記述の「Ollama不在時」「T2実装前のV5は合否対象から除外」は
> どちらも現行と不一致のため撤回)

### A-5. S9-6(v4)(:598付近)— 成果物の粒度だけ訂正

実装事実: `dbg-mic-<stamp>`(16k)/`dbg-speak-out-<stamp>`(24k)/`dbg-vmic-<stamp>`(16k)/
`dbg-texts-<stamp>.jsonl`の4種は文書と**一致**(`src/main/index.ts:928-986`)。唯一の不一致は、
文書が③④を別成果物のように書くが実装は**1ファイル**へ`{t, kind, text}`で併記する点(`:980-981`)。

該当箇所のみ差し替え:

> ③④`dbg-texts-<stamp>.jsonl`=live中の入力書き起こし(source)と送出訳(spoken)を**1ファイルへ**
> `{t, kind, text}`のJSONLで併記(deltaを絶対時刻つきで保存)

### A-6. S8-2 → S8-2(v2)(:199付近)— 48k取込→24k直送

実装事実: マイク取込は**48kHz/50ms(2400サンプル)**(`src/main/config.ts:242-244`、
`src/main/audio/micFeed.ts:22-25`)。main入口で整数比ダウンサンプルし16k(STT、`STT_LANE_GAIN`適用)と
24k(realtime直送、gainなし)へ分配(`src/main/index.ts:1020-1030`、変換は`src/shared/pcm.ts:36-52`)。
Realtimeへは24kを**そのまま**送り20ms=480サンプルで再チャンク(`src/main/speak.ts:450-461`、
`src/main/pipeline/translate/realtimeSpeech.ts:174-196`)。liveはVoiceAgentが24k/480で直取込
(`src/main/speak/voiceAgent.ts:5,28-32,111`)。受信音声は24kHz PCM16のまま(`src/main/speak/playback.ts:23-24`)。
`resample16to24`は**E2E注入(`src/main/debugServer.ts:193-201`)とクラウドSTT(`src/main/pipeline/stt/openaiSpeech.ts:76-85`)の
互換経路としてのみ**残存。

**IDは`S8-2(v2)`へ改版**(番号は再利用せず、v表記で更新するのが本repoの作法)。差し替え後:

> マイクは**48kHz取込**(`audio-feed` 48k/50ms=S7-19)を**main入口で整数比ダウンサンプル**し、
> 24k(`downsample48to24`)をそのままRealtimeへ直送する(20ms=480サンプル単位に再チャンク。gain補償は
> 16k STTレーンのみ=`STT_LANE_GAIN`)。旧v1の「16kHz取込→24kHzへ線形補間アップサンプル」は
> 帯域8kHz+補間歪みを翻訳モデルへ食わせる品質劣化源のため全廃した(S7-19)。`resample16to24`は
> E2E注入(16k固定資産)とクラウドSTT(S32-1)の互換経路としてのみ残る。受信音声は24kHz PCM16

テスト列は`realtimeSpeech.test.ts`に`micFeed.test.ts`(48k/2400引数)を追加する。
**`micFeed.test.ts`に該当検証が無ければテスト列へ書かず、PMへ報告する**(S27-5型=テスト列が実装名になる
アンチパターンを増やさないため。[T79](../runlogs/T79-test-column-audit.md)参照)。

### A-7. S20-9 → S20-9(v2)(:440付近)— llama-server検査は存在しない

実装事実: local preflightは**Apple FMの可用性のみ**検査(`scripts/e2e/run.ts:80,89-94`、`:493-498`)。
llama-server/GGUFへの参照はリポジトリ全体で0件(S30で削除済み)。またlocalのV8は
「**live開始が拒否されidleに留まる**」検証へ置換済み(`scripts/e2e/run.ts:251-265`)で、
`liveEngine === 'simul'`判定(`:270`)はcloud分岐にのみ残る(`localLiveEnginePassed`は
localでは初期値`true`のまま=`:247`)。

差し替え後(IDは`S20-9(v2)`):

> **E2E localプロファイル**: `JIDO_E2E_PROFILE=local`はdev-appへ`JIDO_PROCESSING_MODE=local`を伝搬し、
> **Apple Foundation Modelsの可用性(helperビルド+probe)**を事前検査して不可なら即failする
> (旧v1の「llama-server本体・GGUFモデルの事前検査」はS30のローカルスタック削除で対象ごと消滅)。
> V1/V2翻訳はSKIPを禁止し(cloud側のSKIP判定もApple FM可用性)、`AppStatus.llmEngine=config.appleFm.label`
> (S30-1)を追加判定する。**V8はS30-6に合わせて「live開始が拒否されidleに留まる」検証**とし、
> `DebugState.liveEngine=simul`の判定はcloud分岐にのみ残す。localの全チェック名は`[local]`を付ける。
> 未指定時のcloud分岐・チェック集合・合否条件は従来どおり

### A-8. S20-10(:441付近)— llama言及の除去のみ

「loopback上のWhisper/**llama**/debug API到達性」の`llama`が撤廃済み。該当句を
「loopback上のWhisper/Apple FMヘルパー/debug APIの到達性」へ直す。seatbelt・
`[offline] external egress blocked`の記述は現行どおり正しいので触らない。

## 3. 対象ファイルと作業(B: ARCHITECTURE.md)

対象=`docs/ARCHITECTURE.md`。**§11「アプリ連携(オプトイン)」(:311-320)は節ごと削除**する
(Inkdown連携は廃止済み=`src/main/minutesFile.ts:7`、`src/main/listen.ts:1610`、
[DESIGN-UI-COCKPIT-V2 §9.4](../DESIGN-UI-COCKPIT-V2.md))。節番号の繰り上げは行わず、
削除跡に1行だけ「§11 アプリ連携(Inkdown)はS5-1(v2)で廃止。保存先は登録フォルダ一本」と残す。

数値・記述の差し替え(左=行の目安、右=正しい値と根拠):

| 行 | 誤 | 正(根拠) |
|---|---|---|
| :21 | audio-feedは`native raw/24k/480 samples` | 48kHz / 2400サンプル(50ms)(`src/main/config.ts:243-244`) |
| :73 | ローリング文脈 ~2000トークン | `promptMaxTokens=1200`(+`verbatimRecentSegments:12`/`digestMaxTokens:400`)(`src/main/config.ts:213-218`) |
| :127 | リングバッファ プリロール1500ms/フレーズ間1200ms、かつ「**renderer**のAudioWorklet」 | `SPEAK_REALTIME_PREROLL_MS=300`/`SPEAK_REALTIME_REPREROLL_MS=300`(`src/shared/micRouting.ts:16-17`)。再生所有はmain(`src/main/audio/pcmPlayer.ts`、S33-4b)。同文書`:36-40`との自己矛盾も解消する |
| :140 / :151 / :258 | 議事録は発話確定ごとにデバウンス3〜4s | `liveMinutes={startDelayMs:5分, intervalMs:5分, quietMs:4_000}`(`src/main/config.ts:311-316`、S30-13)。イベント毎デバウンス方式そのものが廃止 |
| :171 | TTS代替に`OpenAI gpt-realtime-2` | 該当モデルIDは実在しない。OpenAI TTSは`gpt-4o-mini-tts`(`src/main/config.ts:329`) |
| :230 / :236 / :269 | Deepgram Flux / AssemblyAI を現行の選択肢・コスト前提・リスク対策として記述 | `src/`に参照ゼロ。現行STTはOpenAI Realtime transcription+whisper.cpp(同文書§5と自己矛盾)。閾値の実体は`config.localWhisper.vad`/`config.listen.stt.stabilization` |
| :285 | TTSは「OpenAI / **macOS say**」 | `createTts()`はOpenAIかApple AVSpeechの二択(`src/main/pipeline/tts/index.ts:6-20`)。sayレーンはS30-4で削除済み |
| :297-299 | 保存先が`userData/recordings|transcripts|minutes/`の3階層 | 会議1フォルダ`userData/sessions/<stamp>/`(`audio/*.wav`・`segments.jsonl`・`transcript.md`・`minutes.md`)=S35-1/S6-10(v2)(`src/main/config.ts:185-186`)。旧`transcripts/*.md`は閲覧互換で併存するだけ(`src/main/history.ts:66`) |

UI構成(§7周辺)の差し替え:

| 行 | 誤 | 正 |
|---|---|---|
| :257 | コンテンツ列は全幅、上段Listen/下段Live Minutes。Speakバーとヘッダーは全幅固定 | 3カラム(左=履歴サイドバー上下貫通 / 中央=発言ログ / 右=リアルタイム議事録)。発話ドックは**発言ログ列下端**の固定ドック、ヘッダーはサイドバー右側領域のみ([DESIGN-UI-COCKPIT-V2](../DESIGN-UI-COCKPIT-V2.md) §2) |
| :254-262 | 履歴サイドバー・ライブ⇔閲覧・カラムリサイズへの言及なし | 1行+リンクで補う(**詳細を書き写さない**。UIの正はDESIGN-UI-COCKPIT-V2) |
| :63 | ビュー切替が「日英併記/原文/EN/JA」、`TranscriptView`はコンポーネント名 | ラベルは「併記/原文/相手/自分」(S18-3)。実装は`src/renderer/src/components/TranscriptPane.tsx:45-53`、`TranscriptView`は型名 |
| :105 / :262 | 「Speakバー」 | 現行呼称は「発話ドック」 |
| :289 | 設定は「APIキー・TTSエンジン・Fnキー有効化」 | 設定は7節構成(アカウント/APIキー/通訳操作/会議ブリーフ/音声デバイス/保存/言語)。「TTSエンジン」設定は現存しない(CartesiaキーUIはS16-6で削除、local TTSはApple一本) |

## 4. 対象ファイルと作業(C: engine README.md)

対象=`README.md`(engineルート)。**この文書はリポジトリの顔**であり、現在の記述は実装と大きく乖離している。
以下を実装現況へ同期する。**宣伝文句を足さない。事実だけ直す。**

1. 冒頭「**日本語・英語・中国語**に対応(会議言語と自分の言語をUIで選択。自動判定も可)」→
   現検証buildは**英・日・簡体中・韓**(Core上限12言語)。相手`auto`は移行互換のみで新規選択には出さない
   ([AGENTS.md](../../AGENTS.md)冒頭、[LANGUAGE-SETTINGS-V2](../../../docs/product/LANGUAGE-SETTINGS-V2.md))
2. 機能表の**Copilot行**と本文の「Copilot」言及 → T65で撤去済みかを
   `src/renderer/`・`src/main/`で確認し、実装が無ければ表から削除する(残っていれば現状維持しPMへ報告)
3. 議事録行の「📝で手動エクスポート」「⚙で**Inkdown連携**をONにするとVaultへ」→ §2 A-2の現況へ
4. 「ヘッダー左上の🔄ボタンで**スレッド更新**」→ §2 A-3の現況へ
5. モデル構成表: 字幕翻訳のフォールバック「ローカルOllama(hermes3:8b / qwen3.6:35b)」→
   Apple Foundation Models(`config.appleFm.label`)。TTS行の「macOS `say`」→ Apple AVSpeech
6. セットアップ手順4「LLMは…なければ**ローカルOllamaへ自動フォールバック**」→ Apple FM
7. 「### LLM(任意)」節の「未設定でも Ollama が動いていればローカルLLMで全機能が動く」→ Apple FM前提へ
8. whisperモデルの記述が矛盾している。「製品アプリはWhisperモデルを`.app`へ同梱せず、初回起動で
   `userData/models`へバックグラウン自動取得する」は**T74で同梱に決定済み**([TASKS.md](../TASKS.md) T74、S30-16)。
   同梱前提へ直し、誤字「バックグラウン」も消える形にする
9. 「## 使い方(想定フロー)」の4「Copilotの想定応答をクリック」も2の結果に合わせる

## 5. 対象ファイルと作業(D/E: 参照の健全化)

- **D. archive文書を「正」と宣言している参照**(存在しないパスを指しているものを含む):
  - `docs/SPECS.md:239` 「`docs/DESIGN-THREE-AGENTS-V9.md` の S-V を正とし」→ 実体は`archive/DESIGN-THREE-AGENTS-V9.md`
  - `docs/SPECS.md:383` 「設計は docs/DESIGN-LOG-ARBITER-S19.md が正」→ 実体は`archive/DESIGN-LOG-ARBITER-S19.md`
  - `docs/REQUIREMENTS.md:139` 「設計: docs/DESIGN-AUDIO-ENGINE-V4.md」→ 実体は`archive/DESIGN-AUDIO-ENGINE-V4.md`
  - `docs/TASKS.md:41` 「設計: docs/DESIGN-AUDIO-ENGINE-V4.md」→ 同上

  **3件とも「archiveを現行の正とする」宣言は撤回**し、`docs/README.md`の
  「`docs/archive/`は役割を終えた文書。現行の振る舞いの根拠にしない」と整合させる。
  書き換えの型: 「設計の経緯は`archive/….md`(役割終了)。現行の正は本書/SPECS.md」。
  相対リンクとして解決可能な形にすること(`npm run check:docs`がリンク切れをfailさせる)。
  SPECS.mdの`archive/SPECS-retired.md`参照4箇所(:13/:19/:73/:609)は**規約上正しいので触らない**。
- **E.** `docs/ANTIPATTERNS.md:471` の「6点観測(S9-6 v3)」→ 現行のv4(成果物4種)と整合する表記へ。
  AP-20本文の主張は変えない。

## 6. 対象ファイルと作業(F/G: 死んだ参照と台帳)

- **F(CORE-0のクラス適用)**: 撤廃済み機構への死んだコード参照を消す。
  - `src/renderer/src/App.tsx:79` のレイアウト説明コメントが「ヘッダー(言語/同時通訳/🛡/📝/⚙/●開始)」のまま
  - `tests/listenThread.test.ts:10` / `tests/listenGate.test.ts:8` / `tests/translationStateResend.test.ts:11` /
    `tests/listenSessionBoundary.test.ts:23` が**存在しない**`src/main/inkdown`を`vi.mock`している
  - `scripts/test-translate-local.ts` が「ローカルLLM(Ollama)翻訳のスモークテスト(S2-3)」を称する死んだ
    スクリプト。`package.json`のscriptsから参照されていないことを確認したうえで削除する。
    **参照されていれば削除せずPMへ報告**
- **G**: `docs/TASKS.md` T78の「A残」列挙を本packetの結果で更新し、残りゼロなら状態を`✅ 完了`にする。
  T79は本packetの対象外(未着手のまま)。

## 7. 変更してはいけないもの(監査で「現行として正しい」と確認済み)

以下は**履歴記述として正しい**ため触らない: `SPECS.md` :114(S2-3v2 旧Ollama削除)/ :115(S2-4v2)/
:178(S7-10v5 原声ミックス撤廃)/ :315(S6-9 旧BlackHole方式全廃)/ :456(S30節見出し)/ :467(S30-2)、
`ARCHITECTURE.md` :204-205 / :222 / :159-160,:209,:291 / :98 / :373-375。

以下は**現行仕様として正しい**ため触らない: `SPECS.md` S6-1(:307 NinjaMic先頭+BlackHole非常口)、
S20-4(v2)(:438)、S9-6v4の成果物名4種、S10-3/S39-3/S9-3の16kHz記述、`ARCHITECTURE.md` §12c(:377-422)。

`docs/PRINCIPLES.md`(CORE本文)、`docs/DESIGN-UI-COCKPIT-V2.md`、`docs/HANDOVER.md`、
`docs/REQUIREMENTS.md`(§5 D-3の1行以外)は本packetの対象外。

## 8. 受け入れ条件

1. `npm test` と `npm run typecheck` が green(§6 Fでテストを触るため必須)
2. `npm run check:docs` 相当が green。**worktreeでは`npm run check:docs`が壊れている**ため、
   PMが合成ルートで実行する。Codexは実行不要だが、**相対リンクが解決する形で書くこと**
3. 次のgrepが「現行仕様としての言及」ゼロを返す(履歴記述・§7の除外分を除く):
   `grep -rn "Ollama\|Inkdown\|AssemblyAI\|Deepgram\|macOS say\|llama-server" docs/*.md README.md`
4. `grep -rn "🔄\|📝" docs/SPECS.md docs/ARCHITECTURE.md README.md src/renderer/src/App.tsx` が
   現行UIに存在しないボタンを指す箇所を返さない
5. 変更したSPECS行の**仕様IDが変わっていない**(S8-2→S8-2(v2)、S20-9→S20-9(v2)のv改版のみ許可。
   番号の再利用・改番は禁止)
6. 差分に**src/main配下の挙動変更が含まれない**(§6 Fのコメント・テストのモック・死にスクリプト削除のみ)

## 9. 作業規律(共有ツリー)

- このツリーは**共有worktree**。`git add -A` を使わない。**git commit / push はしない**(PMが行う)
- `test-results/` `vendor/` `data/` には触らない
- 判断に迷ったら**直さずPMへ報告**する。特に§4-2(Copilot)、§6 F(死にスクリプト)、
  A-6のテスト列は「確認して該当しなければ報告」と明記した分岐がある
- 完了時に報告すること: 変更ファイル一覧 / §8の受入条件ごとの充足 / `npm test`・`npm run typecheck`の結果 /
  PMへ差し戻した判断項目

## 10. PM再裁定(2026-08-24。第1回実行の差し戻し3件へ回答)

第1回実行でCodexが**編集せず差し戻した3件**への裁定。**差し戻しは3件とも妥当**で、うち1件は
PM(指示書§4-8)の誤りだった。T78の教訓「Aへ分類する前に実装がユーザーの意図と合っているかを1度疑う」が
そのまま効いた形なので、記録として残す。

### 10-1. ARCHITECTUREの設定構成(§3の表 :289)— 列挙をやめる

差し戻し内容: 指示書は「7節構成」としたが、実装には「処理モード」「料金と利用状況」もある。

**裁定**: 節を数え直すのではなく、**列挙自体をやめる**。設定UIの構成は
[DESIGN-UI-COCKPIT-V2](../DESIGN-UI-COCKPIT-V2.md)が唯一のオーナーであり、ARCHITECTUREが
節を書き写すと**必ず二重管理で腐る**(現に腐った)。DOC-STANDARDS §2「1事実1オーナー」に従い、
該当行は「すべての設定は⚙設定モーダルで完結する。節構成の正は[コクピットUI v2設計](../DESIGN-UI-COCKPIT-V2.md)」の
形へ直す。**節名を1つも書かない**。

### 10-2. whisperモデル同梱(§4-8)— 指示書が誤り。READMEは正しい

差し戻し内容: `package.json`は話者モデルのみ同梱し、`tests/packaging.test.ts:213,271`が
「whisperモデルは初回自動DLのため`.app`へ同梱しない」を検証している。

**裁定: 差し戻しが正しく、指示書§4-8が誤り。** 根拠=**owner裁定OD-4**
(「whisperモデルは初回起動時にバックグラウンドで自動ダウンロードする」=
[LANGUAGE-SETTINGS-V2 §331](../../../docs/product/LANGUAGE-SETTINGS-V2.md)、
[LANGUAGE-V2-DELIVERY-RUN](../../../docs/briefs/LANGUAGE-V2-DELIVERY-RUN.md) OD-4、
[plan.md](../../plan.md) LE2E-19 / P10-10)。OD-4は**T74(同梱)を上書きした後発の裁定**である。

したがって:

1. `README.md`の当該記述(初回起動でバックグラウンド自動取得)は**正しいので内容を変えない**。
   **誤字「バックグラウン」→「バックグラウンド」だけ**直す
2. 代わりに`docs/TASKS.md` **T74がstale**。「同梱設定・検証まで完了(S30-16)」は現行と逆。
   T74を**OD-4で上書きされた旨**へ書き換える(決定は削除せず、覆した新決定と双方向に分かる形にする=
   DOC-STANDARDS §7)。OD-4の正本はroot側なので、engineからは相対リンクで指すだけにし、
   **裁定内容をengineへ複製しない**
3. `docs/SPECS.md`・`docs/ARCHITECTURE.md`にも「モデル同梱」を前提にした記述がないか
   `grep -n "同梱" docs/SPECS.md docs/ARCHITECTURE.md README.md` で確認する。
   S30-16が同梱を仕様として書いているなら、それも同じ理由でstale。**見つけたら直さずPMへ報告**
   (S番号の扱いは仕様の正であり、PMが裁定する)

### 10-3. `scripts/test-translate-local.ts`(§6 F)— 中身で判断する

差し戻し内容: `package.json`の`test:translate`から参照されているため削除しなかった。

**裁定: 参照の有無ではなく、中身が生きているかで判断する。** 手順:

1. スクリプト本体を読み、**何を呼んでいるか**を確認する
2. Ollama(HTTPエンドポイント`localhost:11434`等)を叩いているなら、S2-3(v2)の
   Ollama全削除により**このスクリプトは実行しても必ず失敗する**=死んでいる。
   スクリプト本体と`package.json`の`test:translate`エントリを**両方**削除する
   (片方だけ消すとAP-06型の「存在しない参照」が残る)
3. すでにApple FM経路へ移行済みなら**削除せず現状維持**し、その旨を報告する
4. どちらとも言い切れなければ削除せず報告する

## 11. 第1回実行の`npm test`結果についてのPM判定

`npm test`のexit 1は**T107由来ではない**とPMは判定した。根拠:

- T107の差分に`src/main`配下が1行も無い(受入条件§8-6で確認済み)
- 失敗4クラスはいずれも既知の環境要因: (a) worktree配置からroot言語catalogを解決できないload失敗、
  (b) `billingSecurity`のroot/serverパス解決、(c) `serverPool`のlocalhost制約
  ([HANDOVER](../HANDOVER.md)が「sandbox内でserverPoolのlocalhost 3件を除く1316/1316」と既に記録)、
  (d) 古いSwiftヘルパーの自動リビルド([AGENTS.md](../../AGENTS.md)「この環境の罠」に既出)
- 変更したテスト5 files / 38 testsはgreen、`npm run typecheck`もgreen

(a)(b)は**worktree特有のパス解決問題**であり、`npm run check:docs`が同じ理由で壊れているのと同じクラス
([check-docsのworktree対応]と同型)。**本packetの範囲では直さない**。PMが別途クラスとして扱う。
