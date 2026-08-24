# T76 監査結果 — 仕様と実装の乖離(Codex, 2026-08-11)

> **役割**: [T76 指示書](../briefs/T76-spec-implementation-audit.md) に基づく全体監査の生の結果。
> **性質**: **未トリアージ**。Codex は「どちらが正かを断定しない」制約で報告しており、
> 各項目の採否はまだ決まっていない。**現行仕様の根拠として引用しないこと**
> (現行の正は [SPECS.md](../SPECS.md))。
> **扱い**: TASKS の T78 でトリアージする。処理済みの項目はそちらに記録する。

件数: **[高] 12 / [中] 24 / [低] 3**。

私(PM)が独立に裏取りした項目:

| 指摘 | 裏取り結果 |
|---|---|
| D: 逐次Speak の STT が CORE-1 表に無い | ✅ 事実。`serverPool.ts` のコメントが「自分ch/Speak共用」と明記、`consecutive.ts:120` が `channel:'my'` で起動。**表を修正済み** |
| E: S8-8 の指定テストが実質空 | ✅ 事実。`speakStreamRing.test.ts:277-278` は `import { } from …` とコメントのみで assertion ゼロ |
| E: S30-13 に機構テストが無い | ✅ 事実。`startDelayMs`/`intervalMs`/`refreshLiveMinutesNow` を検証するテストは tests 配下に存在しない |
| A: スタイルプロファイルが CORE-5 違反 | ✅ 事実。`profile/types.ts:3` が `stylePairs: Array<{ ja; en }>`、`distill.ts` のプロンプトが「ja→enのペア」 |

---

## A. 仕様行 ⇔ 実装

### [高] S30「追加ダウンロードゼロ」は必須Whisperモデルと矛盾する

- 文書: `docs/SPECS.md:340-344`, `docs/SPECS.md:364` は「追加ダウンロードゼロ」「すべてmacOS内蔵AI」と記載する一方、`docs/SPECS.md:362` はWhisperモデルを必須資産としている。
- 実装: `src/main/config.ts:81-93` は `data/models/ggml-large-v3-turbo.bin` とch別Whisperサーバを常用し、`scripts/e2e/run.ts:78-85` はモデル不在を起動前エラーにする。UIも `src/renderer/src/components/SettingsModal.tsx:149-157` で「追加ダウンロード不要」と表示する。
- どちらが正か: 判断できない。ただし実装・S30-16・E2E preflightは「Whisper必須」で一致している。
- 提案: 「Apple純正」はテキスト処理層の説明へ限定し、Whisper 1.5GBの取得・同梱方針とUI表示を一つの決定へ統合する。

### [高] S7-6/S4-5の「エコーキャンセル有効」は実装と逆

- 文書: `docs/SPECS.md:121`, `docs/SPECS.md:133` は自分マイクのEC有効を要求する。同じ文書の `docs/SPECS.md:140` はEC/NS/AGC全OFFと記載しており、文書内部でも矛盾する。
- 実装: `src/renderer/src/App.tsx:390-415` は `voiceProcessing:false`、`src/renderer/src/audio/capture.ts:46-69` はEC/NS/AGCをすべてfalseで開く。
- どちらが正か: 判断できない。ただしS7-19(v3)とコードコメントはraw経路を後発決定として扱っている。
- 提案: S7-6およびS4-5からEC記述を除くか、raw方針を覆すなら音声経路全体を再検証する。

### [高] R23/CORE-5に反してスタイルプロファイルがJA→EN固定

- 文書: `docs/REQUIREMENTS.md:131-135` と `docs/PRINCIPLES.md:234-247` は特定言語対のハードコードを禁止する。
- 実装: `src/main/pipeline/context/ContextStore.ts:4-10`、`src/main/pipeline/profile/types.ts:1-5` がスタイル対を `{ja,en}` 固定で保持し、`src/main/pipeline/profile/distill.ts:8-17` もJA→ENを直接プロンプトへ書く。`src/main/speak/consecutive.ts:285-292,334-350,415-420` は現在の言語対に関係なくsource/spokenをja/en欄へ格納・再注入する。
- どちらが正か: 判断できない。ただしR23は「唯一の正」の要求であり、現実装には非既定ペアの言語メタデータがない。
- 提案: スタイル対をsource/target言語付きへ一般化し、注入時に現在の言語対で絞る。zhを含む切替試験を追加する。

### [高] S8-6(v2)が同一IDで正反対のRealtime文脈仕様を持つ

- 文書: `docs/SPECS.md:163` はtranslations endpointへのinstructions/session更新を禁止するが、`docs/SPECS.md:168` は15秒ごとの `session.update` 再注入を要求する。既知のID衝突は `docs/SPECS.md:16-17` に記載されている。
- 実装: `src/main/pipeline/simul/RealtimeLaneAdapter.ts:49-50` はRealtimeの `updateContext` をno-opとする。周期処理自体は `src/main/speak/live.ts:329-343` にあるがRealtimeでは作用しない。`tests/contextInjection.test.ts:58-85` も追加更新しないことを検証する。
- どちらが正か: 判断できない。ただし実装・テストは前者と一致し、R12の定期文脈更新はRealtimeレーンでは成立しない。
- 提案: 2行を別IDへ分離し、後者をSimulEngine限定と明記する。R12をRealtimeでも必須とするなら対応endpoint/モデルを再選定する。

### [高] S8-7/S8-8/S15-3はR19による原声ミックス廃止後も現行仕様に残る

- 文書: `docs/SPECS.md:164-165` は原声ミックスと2系統のgain設定、`docs/SPECS.md:178` は原声の動的ダッキングを要求する。
- 実装: `src/renderer/src/App.tsx:507-508` は原声ミックス全廃を明記し、`src/renderer/src/audio/speakStream.ts:405-410` はAI gain=1固定、`src/renderer/src/audio/speakStream.ts:458-462` はactivityを統計にしか使わない。設定型にもgain項目がない（`src/shared/types.ts:79-96`）。
- どちらが正か: 判断できない。ただしR22-2は `docs/REQUIREMENTS.md:127-129` で撤廃済み。
- 提案: S8-7/S8-8/S15-3をretiredへ移し、activity統計だけを必要なら別仕様として残す。

### [中] S8-2の16k→24k経路は本番経路から外れている

- 文書: `docs/SPECS.md:157` はマイク16k PCMを24kへ線形補間して送ると記載する。
- 実装: `src/main/index.ts:387-399` はrendererの48k入力から16kと24kを直接生成し、`src/shared/pcm.ts:27-49` も48→24/16を現行経路と説明する。16→24関数は `src/shared/pcm.ts:68-80` に残るが本番入口では使われない。
- どちらが正か: 判断できない。ただしS7-19(v3)と現行配線は48k分岐で一致する。
- 提案: S8-2を48k→24k直接変換へ更新し、16→24関数の残置用途を明記する。

### [中] S20-4のlocal live強制simulはS30-6と実装に反する

- 文書: `docs/SPECS.md:328` はlocal liveをSimulEngineへ強制すると規定するが、`docs/SPECS.md:352` はlocal liveを拒否すると規定する。
- 実装: `src/main/speak.ts:335-345` はlocalなら開始前にreturnする。一方、下位純関数 `src/main/pipeline/simul/index.ts:33-42` はlocal→simulを返す。
- どちらが正か: 判断できない。ただしUI `src/renderer/src/components/HeaderBar.tsx:56-105` とE2E `scripts/e2e/run.ts:244-259` はS30-6に一致する。
- 提案: S20-4をretiredへ移し、到達不能になったlocal分岐を残す理由を明記するか整理対象にする。

### [中] S6-1のBlackHoleフォールバックと旧pkg維持は実装・S30-14と逆

- 文書: `docs/SPECS.md:244` はNinjaMic優先、BlackHoleフォールバック、旧pkg維持を規定する。`docs/SPECS.md:360` はNinjaMicのみと規定する。
- 実装: `src/shared/virtualMic.ts:4-11` は候補をNinjaMicだけに固定する。`tests/virtualMic.test.ts:8-15` と `tests/audioPlan.test.ts:26-35` も他の仮想デバイスを拒否する。
- どちらが正か: 判断できない。ただし後発のS30-14、実装、テストは一致している。
- 提案: S6-1をNinjaMic単独方針へ更新し、旧ドライバの説明をretiredへ移す。

### [中] S2-6の無効OpenAIキーのフォールバック先が旧Ollamaのまま

- 文書: `docs/SPECS.md:91` は無効キー・クレジット切れ時にOllamaへフォールバックすると記載する。
- 実装: `src/main/pipeline/llm.ts:133-160` は実呼び出しで検証後、Apple Foundation Modelsへフォールバックする。S2-3(v2)は `docs/SPECS.md:88` で同じ新方針を記載する。
- どちらが正か: 判断できない。ただしS30-1/S30-2と実装はApple FMで一致する。
- 提案: S2-6のOllama表記をApple FMへ更新し、テスト列も実機だけでなく検証失敗マトリクスへ置換する。

### [中] S12-3のInkdownエクスポートは廃止済み

- 文書: `docs/SPECS.md:215-216` はInkdown廃止を宣言する一方、`docs/SPECS.md:224` は登録フォルダ/Inkdownへの手動エクスポートを残す。
- 実装: `src/main/minutesFile.ts:5-8` は登録フォルダのみと明記し、`src/shared/types.ts:79-96` にInkdown設定がない。
- どちらが正か: 判断できない。ただしS5-1(v2)と実装は廃止で一致する。
- 提案: S12-3からInkdownを除くか、行自体をretiredへ移す。

### [中] S13-1の「ヘッダー左上の更新ボタン」は現行UI配置と異なる

- 文書: `docs/SPECS.md:229` はヘッダー左上の🔄ボタンを規定する。
- 実装: リセット処理は `src/renderer/src/App.tsx:532-539` に残るが、ヘッダー操作はoverflow menu経由（`src/renderer/src/App.tsx:609-617`）、履歴サイドバーにも新規会議導線がある（`src/renderer/src/App.tsx:675-687`）。
- どちらが正か: 判断できない。ただし後発のS26-7は低頻度操作をoverflowへ収納すると規定する（`docs/SPECS.md:297`）。
- 提案: S13-1を現行アクセス経路へ更新し、初期化される状態だけを仕様本体として残す。

### [中] S20-9/S20-10/S9-4が削除済みローカルスタックと旧E2E合否を参照する

- 文書: `docs/SPECS.md:330-331` はllama-server/GGUF/loopback llamaを事前検査しlocal V8でsimulを要求する。`docs/SPECS.md:375` はOllama不在時の翻訳とV5を合否対象外にする。
- 実装: `scripts/e2e/run.ts:78-103` はWhisperモデルとApple FMを検査し、`scripts/e2e/run.ts:244-259` はlocal V8をlive拒否へ置換、`scripts/e2e/run.ts:394-406` はV5回復を必須合否へ含める。
- どちらが正か: 判断できない。ただしS30と現行E2EはAppleスタックで一致する。
- 提案: 3行を現行preflight・local live拒否・V5必須へ更新する。

### [中] S9-6v3のデバッグ成果物名が実装と異なる

- 文書: `docs/SPECS.md:377` は最終ミックスを `dbg-bh16` とする。
- 実装: `src/main/index.ts:335-377` は `dbg-vmic`、`dbg-tx-ai`、`dbg-speak-out`、`dbg-mic`、`dbg-texts` を生成し、`dbg-bh16` は生成しない。
- どちらが正か: 判断できない。ただしNinjaMic単独化後の実装はデバイス非依存名を採用している。
- 提案: S9-6v3のファイル名と「6点」の数え方を現行成果物に合わせる。

### [中] S16-6はCartesiaの再配線が必要とするがコードは環境変数で自動選択する

- 文書: `docs/SPECS.md:193` はCartesia実装は残置するが、手動環境変数では使えず再配線が必要と記載する。
- 実装: `src/main/pipeline/simul/index.ts:45-57` は `CARTESIA_API_KEY` があれば `auto` 設定でも `CartesiaStreamTts` を直接選択する。
- どちらが正か: 判断できない。
- 提案: Cartesiaを完全に非配線とするか、環境変数による隠れた有効化を現行仕様・セキュリティ境界として記載する。

### [中] ARCHITECTUREのRealtime音声数値とLiveMinutes周期が旧値

- 文書: `docs/ARCHITECTURE.md:122-125` は16k→24k、プリロール1500ms/再プリロール1200ms、`docs/ARCHITECTURE.md:136-149` は発言ごとの約4秒デバウンスを記載する。
- 実装: 音声入口は48→24k直接変換（`src/main/index.ts:387-399`）、プリロールは300ms固定（`src/shared/micRouting.ts:7-15`）、LiveMinutesは開始5分後・5分間隔・quiet 4秒（`src/main/config.ts:181-193`, `src/main/listen.ts:761-795`）。
- どちらが正か: 判断できない。ただしS8-14(v4)とS30-13は実装値に一致する。
- 提案: ARCHITECTUREのレイテンシ図と議事録パイプラインをS8-14/S30-13へ同期する。

### [中] ARCHITECTUREのUI・モデル構成が現行実装より古い

- 文書: `docs/ARCHITECTURE.md:43-47,58-60` はEN/JA固定ペイン、`docs/ARCHITECTURE.md:100-118` はドラフト確認・編集・破棄、`docs/ARCHITECTURE.md:173-178` は発話STTをApple優先、TTSをCartesia採用とする。
- 実装: 表示は「併記/原文/相手/自分」の言語可変UI（`src/renderer/src/components/TranscriptPane.tsx:10-50`）。逐次通訳は確定後に自動送出し、編集UIはidle時の直接発話だけ（`src/renderer/src/components/SpeakBar.tsx:58-113`）。逐次fallback STTは常にWhisper（`src/main/speak/consecutive.ts:96-120`）、通常TTSはOpenAIまたはApple（`src/main/pipeline/tts/index.ts:12-18`）。
- どちらが正か: 判断できない。現行SPECSと実装は概ね後者で一致する。
- 提案: ARCHITECTUREのListen/Speak図とモデル選定表を現行トポロジから再生成する。

### [低] 現行仕様がarchive済み設計文書を「正」として参照する

- 文書: `docs/SPECS.md:197-198` は `docs/DESIGN-THREE-AGENTS-V9.md`、`docs/SPECS.md:273-274` は `docs/DESIGN-LOG-ARBITER-S19.md` を正とする。
- 実装/実体: 両文書は `docs/archive/DESIGN-THREE-AGENTS-V9.md` と `docs/archive/DESIGN-LOG-ARBITER-S19.md` にしか存在しない。また `docs/SPECS.md:385` は原則範囲を `CORE-0〜INV-5` と誤記している。
- どちらが正か: 判断できない。README上はSPECS/PRINCIPLESが現行オーナーで、archiveは廃止資料である。
- 提案: 参照先を現行文書へ変更するか、archive文書を「参考」に格下げする。COREとSimulEngineローカルINVを混在させない。

## B. 実装にあるが仕様に無い

### [高] STTレーン専用の固定6倍デジタルゲインが仕様・configにない

- 文書: S7-19はraw取込と48→16/24変換を規定する（`docs/SPECS.md:140`）が、6倍増幅やクリップ条件は記載しない。
- 実装: `src/shared/pcm.ts:52-65` が `STT_LANE_GAIN = 6` を固定し、`src/main/index.ts:393-399` が全Listen-me/逐次Whisper入力へ適用する。`tests/sendside.test.ts:73-77` は6倍を検証する。
- どちらが正か: 判断できない。静音マイク救済の意図はコードコメントにのみ存在する。
- 提案: 製品挙動としてS7-19へ追加し、値を `src/main/config.ts` に集約するか、固定値である理由と前提を明記する。

### [中] S29-1のユーザー向けLLM区分仕様がSPECSに独立行として存在しない

- 文書: `docs/SPECS.md:349` がS29-1を付随参照するだけで、S29章・S29-1行は存在しない。
- 実装: `src/main/listen.ts:163-165` が実プロバイダから `llmLocal` を導出し、`tests/llmTier.test.ts:4-37` はS29-1(v2)として表示文言・区分を詳細に検証する。
- どちらが正か: 判断できない。コードとテストには安定したユーザー可視挙動として存在する。
- 提案: S29-1を現行SPECSへ正式追加するか、後継のS30-2へテストIDを移す。

## C. 仕様にあるが実装に無い（死んだ仕様）

### [高] R11-1/R11-3/R11-4の会議アプリ検知・自動切替が確認できない

- 文書: `docs/REQUIREMENTS.md:61-66` はMeet/Zoom/Teamsの起動検知、Zoom/Teamsのアプリ内デバイス自動切替、Meetのワンクリックガイドを要求する。
- 実装: `src/main/audioSetup.ts:43-54` は仮想マイクを「誰かが読んでいるか」だけを検査し、`src/main/speak.ts:695-711` も開始1.5秒後の一度だけ確認する。UIは自動切替ではなく手動で「Same as System」にするよう案内する（`src/renderer/src/components/SetupGuideModal.tsx:92-103`）。
- どちらが正か: 判断できない。R11の要求が後発設計で撤廃された記録は現行SPECSに見つからない。
- 提案: 未実装要求として明示するか、現在の「既定入力切替+手動ガイド」を正式な要求変更としてREQUIREMENTSへ反映する。

### [高] R24の資料添付・蒸留・注入が実装されていない

- 文書: `docs/REQUIREMENTS.md:137-145` は自社/相手資料の添付、蒸留、通訳・翻訳への注入を要求する。
- 実装: `src/shared/types.ts:70-75,79-96` のMeetingBrief/UserSettingsに添付情報がなく、設定UIも議題・参加者・用語集だけである（`src/renderer/src/components/SettingsModal.tsx:178-216`）。SPECSにもR24対応行がない。
- どちらが正か: 判断できない。要求側には「ユーザー指示」と実装ノートまであるが、実装済みを示す根拠がない。
- 提案: 未実装ロードマップへ明示するか、現行要求ならSPECS行・保存型・蒸留境界・受け入れテストを定義する。

### [高] R12のローリング要約が未実装

- 文書: `docs/REQUIREMENTS.md:72,78-81` と `docs/ARCHITECTURE.md:250-255` は古い発言を圧縮したrolling summaryを通訳文脈へ入れる。
- 実装: `src/main/pipeline/context/ContextStore.ts:17-27` は `rollingSummary` を空文字で保持し、圧縮処理はTODOだけである。
- どちらが正か: 判断できない。直近発言のトークン上限付き注入は存在するが、「議事録相当を圧縮したコンテキスト」とは同一ではない。
- 提案: ローリング要約を実装するか、現在保証できる「直近確定発言のみ」に要求を限定する。

### [高] S8-7/S8-8/S15-3の原声ミックス系は完全に死んでいる

- 文書: `docs/SPECS.md:164-165,178`。
- 実装: `src/renderer/src/App.tsx:507-508` と `src/renderer/src/audio/speakStream.ts:405-410,458-462` は原声ミックス・gain・duck適用を撤廃済み。
- どちらが正か: 判断できない。ただしR19v4/R22-2撤廃が実装側を支持する。
- 提案: 3行を `docs/archive/SPECS-retired.md` へ移す。

### [中] ARCHITECTUREの逐次通訳ドラフト確認・編集学習フローが存在しない

- 文書: `docs/ARCHITECTURE.md:100-118` は翻訳後にEnter送出、E編集、Esc破棄、自動送出切替、編集後文を学習するとする。
- 実装: `src/renderer/src/components/SpeakBar.tsx:58-84` の編集欄はidle時の直接発話用であり、`src/renderer/src/components/SpeakBar.tsx:85-113` のrecording→translating→speakingには確認段階がない。
- どちらが正か: 判断できない。S4-1はワンタップ確定後の自動翻訳・発話を規定する。
- 提案: ARCHITECTUREから旧確認フローを削るか、将来機能として現行仕様から分離する。

### [中] S20-4のlocal live実行経路は上位ガードにより死んでいる

- 文書: `docs/SPECS.md:328`。
- 実装: `src/main/pipeline/simul/index.ts:33-42` と `tests/localStack.test.ts:17-22` はlocal→simulを維持するが、`src/main/speak.ts:335-345` がその前に開始を拒否する。
- どちらが正か: 判断できない。S30-6とE2Eは拒否を現行仕様として扱う。
- 提案: S20-4をretiredへ移し、到達不能な純関数分岐とテストも後続整理対象として記録する。

### [中] S12-3のInkdown経路は死んでいる

- 文書: `docs/SPECS.md:224`。
- 実装: `src/main/minutesFile.ts:5-8` はInkdown廃止を明示し、保存先は通常フォルダのみ。
- どちらが正か: 判断できない。S5-1(v2)は廃止で一致する。
- 提案: S12-3を現行の手動フォルダ書き出しだけに修正するかretiredへ移す。

## D. モード×レーン表の照合

### [中] 逐次Speak STTがCORE-1表に無く、meレーンとのプロセス共有が隠れている

- 文書: `docs/PRINCIPLES.md:100-112` は聞く・自分chをWhisper 8179とするが、逐次SpeakのSTT行を持たない。規則自体は各レーンの独立を要求する（`docs/PRINCIPLES.md:91-98`）。
- 実装: `src/main/pipeline/stt/serverPool.ts:3-20` は自分ch/Speakを共用と明記し、`src/main/speak/consecutive.ts:112-120` は逐次STTをchannel=`my`で開始する。`src/shared/micRouting.ts:96-107` がrecordingとidle-meを排他的に振り分けるため、現状は同時推論しない。
- どちらが正か: 判断できない。現構成では排他前提により安全だが、その前提がモード×レーン表にない。
- 提案: 「逐次通訳・STT」行を追加し、8179共有の前提を明記する。将来同時化する場合は専用プロセスへ分離する。

### [低] 「spawnは8ファイル」の範囲が全spawn検索と一致しない

- 文書: `docs/PRINCIPLES.md:120-123` はspawnが8ファイルに散在すると記載する。
- 実装: 処理ヘルパー8ファイルに加え、グローバルPTT監視が `src/main/hotkeys.ts:22-39` でspawnされるため、literalな `spawn()` は9ファイルある。
- どちらが正か: 判断できない。「推論・音声処理ヘルパーだけで8」の意味なら文書は実質正しいが、範囲が明記されていない。
- 提案: 「処理レーンのspawnは8ファイル。別途PTT監視1ファイル」と記載する。

### [中] 全spawn箇所から再構成した実プロセス共有

- 文書: モード×レーン表は `docs/PRINCIPLES.md:100-118`。
- 実装:
  - `src/main/pipeline/capture/systemTap.ts:35-50`: Listen相手chのシステム出力タップ。単一プロセス。
  - `src/main/pipeline/stt/appleSpeech.ts:261-276`: 言語明示時のApple STT。STTセッションごとに専用process。
  - `src/main/pipeline/stt/serverPool.ts:31-56`: remote=8178、my=8179。逐次Speakはmy=8179を共有。
  - `src/main/pipeline/translate/appleMt.ts:101-140`: Apple Translationはインスタンスごとにprocess。Listenはlane=`listen`（`src/main/listen.ts:129-143`）、逐次はlane=`speak`（`src/main/speak/consecutive.ts:372-385`）。
  - `src/main/pipeline/appleFm.ts:202-210,362-380`: local LLMはlane登録簿で同一laneのみ再利用し、異なるlaneは別process。lane集合は `src/main/pipeline/llm.ts:20-32`。
  - `src/main/pipeline/tts/appleTts.ts:93-140`: Apple TTSはprovider instanceごと。逐次とSimulの生成経路は別instanceになりうる（`src/main/pipeline/tts/index.ts:12-18`, `src/main/pipeline/simul/index.ts:45-57`）。
  - `src/main/speak/voiceAgent.ts:88-96`: liveセッションのnativeマイク取込。セッション単位。
  - `src/main/pipeline/diarize/embedClient.ts:97-105`: 相手ch diarization helper。wrapper単位。
  - `src/main/hotkeys.ts:26-39`: アプリ全体のPTT監視。処理レーンとは共有しない。
- どちらが正か: 上記の逐次STT欠落を除き、Apple MT、Apple FM、LiveMinutes、確定議事録、蒸留の分離は表と一致する。cloud LLMは `src/main/pipeline/llm.ts:60-72` の説明どおりネットワーククライアントを使うためローカルprocess共有問題はない。
- 提案: 表へ逐次STTを追加し、Apple TTSのinstance所有者とPTT監視を表外プロセスとして補足する。

## E. 仕様IDとテストの対応

### [高] S8-8の指定テストは実質空で、gain仕様を検証していない

- 文書: `docs/SPECS.md:165` は `speakStreamRing.test.ts (T24)` を指定する。
- 実装/テスト: `tests/speakStreamRing.test.ts:277-279` はコメントと空importだけで、assertionがない。対応するgain実装自体も撤廃済みである。
- どちらが正か: 判断できない。テスト名だけが残った状態である。
- 提案: S8-8をretiredへ移す。仕様を復活させる場合はクランプ・即時反映を実際にassertする。

### [高] S15-3の指定テストはactivityしか検証せず、duckGainを検証していない

- 文書: `docs/SPECS.md:178` は `speakStreamRing.test.ts` のactivityミラーを検証根拠とする。
- 実装/テスト: `tests/speakStreamRing.test.ts:321-367` はplaying/activityTransitionsのみを検証し、`duckGain`、0.4倍、attack 60ms、release 300ms、`setTargetAtTime`を検証しない。
- どちらが正か: 判断できない。実装からダッキングが撤去されたため、現在のテスト内容は再生統計には有効だがS15-3には不足する。
- 提案: S15-3をretiredへ移し、activity統計を別IDへ分離する。

### [中] S8-2テストは未使用ユーティリティだけを検証し、本番音声経路を守らない

- 文書: `docs/SPECS.md:157` は `realtimeSpeech.test.ts` を指定する。
- 実装/テスト: `tests/realtimeSpeech.test.ts:55-71` は `resample16to24` 単体だけを検証する。本番入口は `src/main/index.ts:387-399` の48→24変換である。
- どちらが正か: 判断できない。テストは関数には正しいが現行製品経路への回帰検知になっていない。
- 提案: 48k入力から16k/24kへ分岐する本番入口をテストし、旧16→24テストは用途に応じて改名する。

### [中] S20-4テストは到達不能なhelper仕様だけを検証する

- 文書: `docs/SPECS.md:328` はlocal liveをSimulEngineへ強制し、`localStack.test.ts` を指定する。
- 実装/テスト: `tests/localStack.test.ts:17-22` は `resolveLiveEngine` のlocal→simulだけを検証するが、製品入口 `src/main/speak.ts:335-345` はlocal liveを開始しない。
- どちらが正か: 判断できない。E2EはS30-6の拒否を検証する（`scripts/e2e/run.ts:244-259`）。
- 提案: unit testを現行入口の拒否仕様へ合わせ、古いhelperテストを削除または内部互換試験と明記する。

### [中] S8-6のテストが重複仕様の一方を明示的に否定する

- 文書: `docs/SPECS.md:168` は周期的な `session.update` 注入を要求する。
- 実装/テスト: `tests/contextInjection.test.ts:73-85` は `updateContext` 後も追加 `session.update` を送らないことを明示的にassertする。
- どちらが正か: 判断できない。これはテスト不足ではなく、同一IDの別仕様をテストが否定している。
- 提案: Realtime禁止とSimul周期更新を別ID・別テストへ分離する。

### [中] S6-1の指定テストが仕様行と反対のS30-14を検証する

- 文書: `docs/SPECS.md:244` はBlackHoleフォールバックを要求し、`virtualMic.test.ts`/`audioPlan.test.ts`を指定する。
- 実装/テスト: `tests/virtualMic.test.ts:8-15` と `tests/audioPlan.test.ts:26-35` は候補外仮想デバイスを拒否する。
- どちらが正か: 判断できない。ただしテストは後発S30-14に一致する。
- 提案: S6-1を更新し、同じテストが相反する2仕様の根拠にならないよう整理する。

### [中] S30-13は「npm test」とあるが対象ロジックの機構テストがない

- 文書: `docs/SPECS.md:359` は5分猶予・5分間隔・再入抑制・force更新の検証を `npm test` とする。
- 実装/テスト: 実ロジックは `src/main/listen.ts:761-795`、設定値は `src/main/config.ts:181-193` にあるが、tests配下にS30-13、`startDelayMs`、`intervalMs`、`refreshLiveMinutesNow`を対象とするテストは見つからない。
- どちらが正か: 判断できない。汎用 `npm test` の記載だけでは対象仕様を守れない。
- 提案: fake timerで猶予・間隔・busy時非積上げ・forceを検証する専用テストを追加する。

### [中] テスト側のS29-1がSPECSに存在しない

- 文書: S29-1は独立仕様行として存在せず、`docs/SPECS.md:349` に参照だけがある。
- 実装/テスト: `tests/llmTier.test.ts:4-37` のdescribeが `S29-1(v2)` を名乗る。
- どちらが正か: 判断できない。
- 提案: S29-1をSPECSへ復元するか、テストIDを正式な後継IDへ変更する。

### [中] 機構テストがなく実機・目視・typecheck等だけに依存する仕様行

- 文書: 空のテスト列は見つからなかった。ただし次は挙動を守る名前付き自動テストがなく、実機/目視、typecheck、実装確認、対象不明の`unit`だけである。
  - `docs/SPECS.md:57,63-64`: S27-1/S27-7/S27-9（実機スモーク中心）
  - `docs/SPECS.md:77`: S11-1
  - `docs/SPECS.md:91`: S2-6
  - `docs/SPECS.md:118,120`: S4-1/S4-4
  - `docs/SPECS.md:133,137,148`: S7-6/S7-12/S7-9
  - `docs/SPECS.md:164`: S8-7
  - `docs/SPECS.md:193`: S16-6
  - `docs/SPECS.md:223-224,229`: S12-4/S12-3/S13-1
  - `docs/SPECS.md:246,248`: S6-7/S6-12
  - `docs/SPECS.md:270`: S18-3
  - `docs/SPECS.md:292,295-299`: S26-4/S21-1/S22-2/S26-7/S26-8/S25-1
  - `docs/SPECS.md:314-316`: S31-2/S31-3/S31-5
  - `docs/SPECS.md:331-332`: S20-10/S20-15
  - `docs/SPECS.md:357`: S30-11
- 実装/テスト: 上記行の検証欄自体が根拠。特に音声事故・終了事故に直結するS7-6/S7-12/S12-4/S22-2/S30-11も機構テストのみでは完結しない。
- どちらが正か: 判断できない。OS/TCC/CoreAudio/UI固有で実機が必要な行もあるが、状態遷移・IPC・表示条件など純ロジックへ分離可能な部分を含む。
- 提案: 実機専用部分と自動化可能部分を分割し、後者には具体的なテストファイル名を割り当てる。

### [低] 指定された`.test.ts`ファイルの実在性

- 文書: `docs/SPECS.md` のテスト列。
- 実装/テスト: 静的照合では、バッククォートで具体名が記載された `.test.ts` ファイルについてファイル欠落は見つからなかった。問題は上記のとおり「ファイルはあるが対象仕様を検証していない」「別仕様を検証している」ケースである。
- どちらが正か: 該当なし。
- 提案: ファイル実在チェックに加えて、describeの仕様IDとassert対象を機械的に照合する監査をCIへ追加する。
