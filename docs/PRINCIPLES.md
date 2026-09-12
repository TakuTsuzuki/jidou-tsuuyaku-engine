# PRINCIPLES — 不変条件の完全形

> **役割**: 「絶対に守る規則」の唯一のオーナー。CLAUDE.md の各不変条件はここへリンクする。
> **更新条件**: 原則を追加・変更・廃止するとき。個別仕様の変更では更新しない(それは SPECS.md)。
> **読み方**: 実装前に該当する CORE を読む。全部読む必要はない。

各項目は次の固定テンプレで書く。**「適用箇所」と「前提」を省略しない**——この2つの欠落が
過去の実地事故すべての原因だった。

```
規則   / なぜ / 適用箇所 / 破った事故 / 守っているテスト / 前提
```

> **「守っているテスト」に書けるのは、実際に守っていると確かめたものだけ。**
> テストファイル名を書いただけでは根拠にならない。実際に次が起きている:
> テスト列に**実装名**が書かれていて中身が無かった(S27-5)、
> `import { } from …` とコメントだけの**空テスト**が根拠だった(S8-8)。
>
> 安全機構(フェイルオープン・期限・縮退・ガード)のテストを書いたら、
> **一度は手で変異を入れて落ちることを確認する**。try/catch を外す、期限を無限にする、
> ガードを素通しにする。落ちなければ、そのテストは何も守っていない。
> (自動化はしない —— 全テストへ変異を回すと CI が遅くなり回されなくなる。
> レビュー観点として持つ。Mainスレッドの判断に同意 2026-08-11)

| ID | 見出し | 種別 |
|---|---|---|
| [CORE-0](#core-0) | 修正はインスタンスでなくクラスに適用する | 作業原則 |
| [CORE-0b](#core-0b) | 決定には前提を書く | 作業原則 |
| [CORE-1](#core-1) | レーンは互いをブロックしない | システム |
| [CORE-2](#core-2) | キャプチャ層は神聖 | システム |
| [CORE-3](#core-3) | 既定デバイスを変更しない | システム |
| [CORE-4](#core-4) | 音声形式とSTT要求の正規化 | システム |
| [CORE-5](#core-5) | 特定言語ペアをハードコードしない | システム |
| [CORE-6](#core-6) | 顧客体験と性能が最優先(お金は後からついてくる) | 価値判断 |
| [CORE-7](#core-7) | UIは利用者の仕事と状態空間を一つの正本から投影する | UI/UX |
| [CORE-8](#core-8) | 実音声の不具合を証拠0で完了しない | 作業原則 |

> **接頭辞の注意**: 全体原則は `CORE-n`。コード中の `INV-1`〜`INV-4` は
> **SimulEngine の逐語コミット不変条件**(`commitPolicy` / `guardAppend` / finalize完走)と
> ダッキング(S15-3)を指すローカルな採番で、本書の原則とは無関係。混同しないこと。

---

## CORE-0

### 修正はインスタンスでなくクラスに適用する

**規則**: 不具合を直したら、**「同じ性質を持つ他の箇所」を列挙**し、全部直すか、直さない理由を
書く。1箇所だけ直して終わりにしない。列挙結果は該当する CORE の「適用箇所」表と
[ANTIPATTERNS.md](ANTIPATTERNS.md) の「同性質の箇所」欄に残す。

**なぜ**: このリポジトリの実地事故は**5件すべてがこの様式**だった。症状の出たインスタンスだけを
直し、同じ性質を持つ他のインスタンスへ広げなかったために、同じ事故が形を変えて再発している。

| # | 直した対象 | 広げなかった対象 | 結果 |
|---|---|---|---|
| 1 | 相手chのSTT言語固定([AP-06](ANTIPATTERNS.md#ap-06)) | 自分chは `auto` のまま | 自分ch側の暴走リスクが残存したが、2026-09-02に[AP-60](ANTIPATTERNS.md#ap-60)でListenの全lifecycleへ自分選択値を適用 |
| 2 | whisper のch別プロセス化([AP-03](ANTIPATTERNS.md#ap-03)) | Apple FM は単一プロセスのまま | [AP-01](ANTIPATTERNS.md#ap-01) 翻訳 0.6s→**19.4s** |
| 3 | 逐次翻訳をFMから退避(S30-9) | 議事録・LiveMinutes のFM共有は残置 | 構造的保証が無いまま → S30-15 で解消 |
| 4 | 議事録を5分に1回へ低頻度化(S30-13) | プロセス分離という構造対処はせず | 症状の緩和のみ → S30-15 で解消 |
| 5 | 有声長ゲート・適応VADをwhisperへ実装(S1-7/S1-11) | S27でApple STTを足したとき広げず | [AP-20](ANTIPATTERNS.md#ap-20) 相手chの幻覚(未対処) |

3と4は 2026-08-11 に **S30-15 でクラス全体へ適用**された(`getLlm(lane)` を必須化し、
FM を全レーンで分離)。**インスタンス修正がクラス修正へ昇格した最初の事例**。
決め手は文書ではなく、**既定値を消して相乗りを型で不可能にしたこと**
([AP-16](ANTIPATTERNS.md#ap-16))。

**適用箇所**: すべての修正。特に「同じ性質」の判定に迷ったら、次を自問する。
*この不具合の原因を一般化した文で言うと何か。その文が当てはまる箇所は他にどこか。*

**列挙の結果が「適用漏れなし」でも価値がある。** 2026-08-11 の T81(経路ヘルスの重複抑制)では、
「周期的に検査してユーザーへ通知する」箇所を全部当たった結果、他2箇所
(`flowMonitor.observe()` の `fired` セット / `audioRoute` のドリフト警告の `stopDriftWatch()`)は
**既に抑制済み**だった。つまり**抑制はコードベースの通例で、経路ヘルスだけが例外**だった。
列挙して初めて「これは新しい作法ではなく、1箇所が通例から漏れていた」と分かる。
**漏れが無いことを確認した記録も残す**(次に同じ問いを立てる人の時間を節約する)。

**守っているテスト**: なし(人間・AIのレビュー観点)。**指示書テンプレの「関連CORE/関連AP」欄が代替**。

**前提**: この原則は「1回の修正を大きくする」ことを要求する。スコープが膨らみすぎる場合は
**列挙だけ行い、残りをタスク化して明記**すればよい。列挙しないことだけが禁止。

---

## CORE-0b

### 決定には前提を書く。前提が消えたら決定を再検討する

**規則**: 「Xにする」ではなく「**Yだから、Xにする**」と書く。Y は後から検証できる事実として書く。
実装が乗り換わったとき、Y が生きているかを確認してから X を触る。

**なぜ**: 決定だけが記録され前提が失われると、**前提が消えた後も決定だけが生き残る**か、逆に
**生きている決定が「古い残骸」に見えて壊される**。両方が実際に起きた。

- 「自分chのSTTは `auto`」は、ユーザーが相手言語でも直接話すという前提で選ばれた。
  しかし議事録用途ではselectorの値が後続STTの契約であり、その前提は消滅した。
  2026-09-02以降、汎用Listenは自分選択値をexact hintとし、音声混入を判定する逐次/同時通訳の
  source-isolation経路だけが、別の明示前提で`auto`を維持する([AP-60](ANTIPATTERNS.md#ap-60))。
- 「whisper-server はch別プロセス」は前提(=推論が単一 mutex で直列化する)が本文に
  埋もれていたため、同じ性質を持つ Apple FM へ一般化されなかった([AP-01](ANTIPATTERNS.md#ap-01))

**適用箇所**: SPECS.md の各行、PRINCIPLES.md の各 CORE、config.ts のコメント、
ANTIPATTERNS.md の各エントリ。**「前提」欄が空のエントリを作らない**。

**守っているテスト**: なし(文書規約)。

**前提**: 前提を書くコストは1行。前提を書かないコストは、上記のとおり設計の破壊または事故。

---

## CORE-1

### レーンは互いをブロックしない

**規則**: 下表の各レーンは独立に動く。**ローカルモード=別ヘルパープロセス / クラウドモード=別
セッション**。「1つを共有して速い方を待つ」は禁止。
**新しい処理系を足す・エンジンを乗り換えるときは、必ずこの表に行を足す/セルを書き換える。**

**なぜ**: 共有すると推論が直列化し、リアルタイム性が壊れる。ローカルの推論は端末上で
直列化されるため、1プロセス内の多重化では守れない(実測で確認済み)。

**Personal/Commercial同一の規則(2026-09-12 owner裁定、再質問禁止)**: レーンの規則(どの処理系を、どの言語で、どのモードで使うか)は
PersonalとCommercialで**完全に同一**とし、両editionの違いは**輸送だけ**(BYOK直結 / relay経由)。
言語×処理系×モードの対応は**単一のデータ**(`src/shared/generated/languageCapabilities.ts` の言語catalog)で管理し、
code・文書・UIはそれを投影する。edition別の分岐を表やコードに足すことは禁止。理由: 両者の状態が
リンクしていないと実装の整合が取れない(owner)。表の「Personal/BYOK=… / Commercial=…」の書き分けは
輸送の違いだけを意味し、処理系の選択規則を分けるものではない。

#### モード × レーン表(この表がオーナー。他所へコピーしない)

| レーン | ローカルモード | クラウドモード | 分離 |
|---|---|---|---|
| 聞く・相手ch | `stt-apple` session=`remote`(導入済みexact locale、内部の速報/精度優先Analyzerは独立) / 不成立時`whisper-server:8178` | 相手言語がApple対応なら同左の端末内選択。非対応/autoのみPersonal/BYOK=OpenAI Realtime STT(専用WS)、Commercial=relay `lane=remote`。不能時は端末内(S62/S69-2) | ✅ 専用helper session / cloud provider lane |
| 聞く・自分ch | `stt-apple` session=`my`(保存済み`selfLanguage`のexact locale、内部構成は相手chと同じ) / 不成立時`whisper-server:8179` | selfLanguageがApple対応なら同左の端末内選択。非対応のみPersonal/BYOK=OpenAI Realtime STT(専用WS)、Commercial=relay `lane=my`。不能時は端末内(S62/S69-2) | ✅ 専用helper session / cloud provider lane |
| 逐次通訳・STT | `whisper-server:8179`(**自分chと同一プロセス**。`speak/consecutive.ts`は`language:'auto'`で起動するためS62-1によりApple経路は使わない。exact locale化は未着手) | Personal/BYOK=OpenAI Realtime STT(Speak専用WS) / Commercial=relay mode=`consecutive`, `lane=my` / 非活性はローカル欄と同じ | ⚠️ Whisper縮退時のみ**共用**。下記の前提つき |
| 字幕翻訳 | `translate-apple` lane=`listen` | 端末内Apple MT(相手/自分別lane)。非対応言語のCommercial relay STTは付随`translation_result`を使う(S69-2) | ✅ S30-3 / S30-9 / S39 |
| 逐次通訳・翻訳 | `translate-apple` lane=`speak` | Personal/BYOK=OpenAI Rewriter / Commercial=relay mode=`consecutive`, `translation_result(my)` | ✅ S30-9 / S39 |
| 逐次通訳・音声合成 | `tts-apple`(AVSpeech) | Personal/BYOK=OpenAI TTS(キー無し→Apple) / Commercial=relay `audio_out(my)` | ✅ 別ヘルパー / relay response |
| 通訳音声の再生(S33-4b) | `audio-play --stream` session=`speak-tts`(逐次TTS) | 同左+session=`speak-stream`(realtime/live音声) | ✅ 別プロセス(main所有。旧rendererのHTMLAudio/AudioWorkletはS33-4bで撤去) |
| 同時通訳 | `llm-apple` lane=`live`(※localは同時通訳を提供しない) | Personal/BYOK=`gpt-realtime-translate` / SimulEngine、Commercial=relay mode=`simul`, `audio_out(my)` | ✅ S30-15 / S39 |
| LiveMinutes / 会議状態抽出 | `llm-apple` lane=`live-minutes`(同じ背景tick・同じLLM) | OpenAI LLM(同左) | ✅ S30-15 / S36-2 |
| 議事録(確定) | `llm-apple` lane=`minutes` | OpenAI LLM | ✅ S30-15 |
| 議事録の生成本文の言語修復 | `translate-apple` lane=`minutes`（必要時だけ。sourceと最終編集は共有し、字幕とは分離） | ローカル修復を使わない | ✅ S49 / 字幕・逐次通訳と別helper |
| プロファイル蒸留 | `llm-apple` lane=`distill` | OpenAI LLM | ✅ S30-15 |

**機構による強制(S30-15)**: `getLlm(lane)` は **lane が必須で既定値を持たない**
(`src/main/pipeline/llm.ts`)。新しい消費者が無意識に他レーンへ相乗りすることを
**型で不可能にしている**。レーン別プロセスは `getAppleFmClient(lane, opts)` の登録簿が持ち、
生成は遅延なので使わないレーンは無コスト。無操作 `config.appleFm.idleShutdownMs`(既定90秒)で
畳み、`will-quit` で全レーンを停止する。

**許容している共有と、その前提(T76監査で表の欠落として指摘され追記)**:
逐次通訳の STT は自分ch と `whisper-server:8179` を**共用**している
(`serverPool.ts` の `WhisperChannel = 'remote' | 'my'` に Speak 用のチャンネルが無く、
`speak/consecutive.ts` が `channel:'my'` で起動する)。
S32/S62以後この共有が残るのは**Whisper縮退経路だけ**で、
クラウド活性時は各レーンが独立したWSセッションを張るため該当しない。

- **前提**: `src/shared/micRouting.ts` の純関数が **recording と idle-me を排他に振り分ける**
  ため、両者が同時に推論することが現状は無い。だから共用でも直列化事故が起きない
- **この前提が消えたら分離が必要**。たとえば「逐次通訳中も自分chの常時ログを続ける」よう
  仕様を変えたら、その瞬間に [AP-03](ANTIPATTERNS.md#ap-03) と同じ事故が起きる。
  相手ch(8178)は無関係なので影響は自分側に閉じる

**残っている構造リスク(T71)**: 外部プロセスの起動が散在している——は**段階2(S33-2)で解消済み**
(2026-08-15)。取得は `src/main/helperProcesses.ts` の単一マネージャに一元化し、宣言表
(`HELPER_PROCESS_DECLARATIONS`)が `node:child_process` のimport元全ファイルを所有権5分類で
登録する。完全性(import元との突合)と迂回直接生成の不在は `tests/helperProcesses.test.ts` が
機械検証するため、新しいヘルパー種別が増えても同じ強制(lane/channel/session必須+既定値なし)が
働く。**集約は共用ではない**: lane/ch別のプロセスは別のまま、所有者だけを一元化した。
段階3(デバイス操作=`audioSetup.ts` の管轄化、S33-3)も完了(2026-08-15)。
段階4a(マイク取込のネイティブ化)・4b(再生とsink選択のネイティブ化=`audio-play --stream`
session別プロセス。逐次TTSとlive音声は別セッション)も完了(2026-08-15)。
rendererに音声資産は残っておらず、段階4c(残渣掃除・CSP `blob:`撤去)も2026-08-15に完了した(S33-4c)。

外部プロセス起動の完全な棚卸し(2026-08-11 実測。「8ファイル」は**処理レーンだけの数**だった。
現在の正は上記宣言表=機械検証つき。本表は歴史的経緯と分類の背景として残す):

| 種別 | 箇所 |
|---|---|
| **長命 `spawn()`(12)** | `hotkeys.ts`(PTT監視)/ `capture/systemTap.ts`(audio-tap)/ `audio/micFeed.ts`(通常マイク)/ `audio/acousticEcho.ts`(WebRTC AEC3)/ `audio/pcmPlayer.ts`(音声再生)/ `appleFm.ts`(llm-apple)/ `translate/appleMt.ts`(translate-apple)/ `tts/appleTts.ts`(tts-apple)/ `stt/appleSpeech.ts`(stt-apple)/ `stt/serverPool.ts`(whisper-server)/ `diarize/embedClient.ts`(node子プロセス)/ `speak/voiceAgent.ts`(live audio-feed) |
| **`audioSetup.ts`** | `promisify(execFile)` で `run()` を7回。`set-default-input` を含む **[CORE-3](#core-3) の実行系**。`execFile(` の grep では**1件も引っかからない** |
| 短命 `execFile`(ビルド) | swiftc 自動リビルド 5箇所(`appleFm` / `appleMt` / `appleTts` / `appleSpeech` / `hotkeys`) |
| 短命 `execFile`(probe) | 可用性判定 4箇所(`appleFm` / `appleMt` / `appleTts` / `appleSpeech`) |
| その他 | `serverPool.ts` の `lsof`(ポート所有者検出)/ `minutesFile.ts` の `open -R` / S55 Commercial・Personal credential隔離workerと各worker内`lsof`親identity probe(短命instance) |

> **数え方の注意**: `audioSetup.ts` は `const run = promisify(execFile)` でラップしているため、
> **`spawn(` / `execFile(` の grep では検出できない**。「N箇所」を数えるときは
> import 元(`node:child_process` を import しているファイル)から入ること。
> S33-2以降、この数え方は `tests/helperProcesses.test.ts` がsrc走査で自動化しており、
> 宣言表との不一致(未申告の新規import元・宣言の残骸)はテストが落とす。

**破った事故**: [AP-01](ANTIPATTERNS.md#ap-01)(FM共有で翻訳19.4秒)/
[AP-03](ANTIPATTERNS.md#ap-03)(whisper単一プロセスで相手の書き起こしが落ちる)/
[AP-16](ANTIPATTERNS.md#ap-16)(共有資源へのアクセスに既定値があった)

**守っているテスト**: `tests/appleFm.test.ts` の「S30-15 レーン別クライアント」5本
(レーンが違えば別インスタンス / 同一レーンは使い回し / 未使用レーンは非起動 /
アイドル停止 / 停止後の再起動)。**このテストが CORE-1 の本体**であり、
文書ではなくこれが再発を止める。
`tests/appleMt.test.ts`(S30-17: translate側のlane別・アイドル停止)と
`tests/helperProcesses.test.ts`(S33-2: 宣言表の完全性・迂回直接生成の不在・
マネージャ経由でもレーンは別インスタンス)が同じ性質を残りのヘルパーへ広げている。

**前提**:
- ローカルの推論は端末リソース(CPU/メモリ/ANE)を共有する。**プロセスを増やすほど端末が重くなる**
  ([AP-02](ANTIPATTERNS.md#ap-02) 議事録が会議中ずっと走って端末が重くなった件)。
  したがってレーン分離は**アイドル時のプロセス停止とセットで設計する**(S30-15はこれを満たす)
- Personal/BYOKのcloud側は各リクエストが独立し、STT Realtime WSも相手ch・自分ch・Speakで
  別セッションを張る(S32-1)。Commercialは課金modeを持つ**1 meeting=1 relay logical session**へ
  remote/myを多重化する(S39)。この例外を許す前提は、relay契約がprovider operationをlane別に
  正規化し、engine側が共有queueで推論を直列化しないこと。mode/language変更では同じmeeting_idの
  新sessionへ交換し、relay断は全cloud laneをローカルへフェイルオープンして会議を止めない。

---

## CORE-2

### キャプチャ層は神聖

**規則**: キャプチャ(システム出力タップ / マイク)から STT 投入までの間に、**音声フレームを破棄
するコードを置かない**。フェーズ・セッション状態・過負荷を理由にした破棄は全て禁止。
AEC等の信号変換を置く場合も、入力1フレームにつき処理済みまたはraw縮退をexact 1回返す。
「出す/出さない」の採否判定は**テキスト意味層の純関数だけ**で行う。

**なぜ**: 「自分が話すと相手の書き起こしが落ちる」「通訳AI音声の送出中に相手の声が記録されない」
という実地報告の根治として、Audio Engine v4(2026-08-07)で全面再設計した。音声を捨てる判断を
音声層に置くと、状態機械のどの分岐からでも損失が発生し、原因の特定が不可能になる。

**適用箇所**:
- 取込口は `src/main/audio/ingest.ts`(ChannelIngest)。タップ/マイクは無条件で
  AudioJournal(120s リング, S1-12)へ入る
- 通常Listen/meの手前だけ、`src/main/audio/acousticEcho.ts`がsystem tapをfar-end、実マイクを
  near-endとして処理する(S64)。200ms deadline・helper crash・不正protocolの全経路でrawをexact 1回返し、
  capture ownerを停止しない。録音と音響証拠はAEC上流のrawを保持する
- 破棄判定は `src/shared/langs.ts` の `gateSttEvent`(純関数)に一元化。
  partial・final の**全経路**がここを通る。final 破棄時は孤児 partial を `TRANSCRIPT_REMOVE` で消す
- 二重レーンの同一音声だけは、STT後の純関数 `src/shared/crossLaneEcho.ts` が
  **音声タイムラインの重なり+remote原文との本文一致+in-memory PCM相関**で判定する。
  同時刻・同文だけでは音響的同一性を証明できない。音量比でPCMをゼロ化・破棄しない
- productが取得済みのsystem audioをfar-end参照にするAECは、マイクsampleから回り込み成分だけを除く
  **capture conditioning**として許可する。ただしraw診断録音はAECより上流に置き、frame cadence /
  audio timeline / Journal投入量を間引かない。音声frameそのものをdropするVADやratio gateとは区別する
- 送出音声を堰き止め得る部品(SilenceGate 等)は**フェイルオープン必須**
  (適応閾値+一定時間無転送で自動バイパス+警告)

**破った事故**: [AP-05](ANTIPATTERNS.md#ap-05)(SilenceGate 固定閾値で全フレーム破棄=完全無音)/
[AP-03](ANTIPATTERNS.md#ap-03)

**守っているテスト**: `tests/audioJournal.test.ts` / `tests/acousticEcho.test.ts` /
`tests/frameTimeline.test.ts` / `tests/listenGate.test.ts` /
`tests/langs.test.ts` / `tests/crossLaneEcho.test.ts` / `tests/crossLanePcm.test.ts` /
`tests/listenThread.test.ts` /
`tests/flowMonitor.test.ts`(流量の自己監視, S14)

**前提**: 意味層で捨てるということは、**無駄な推論コストを払う**ということ。これは意図的な
トレードオフであり、「重いから音声層で間引く」という最適化を持ち込んではいけない。
負荷対策は推論スケジューラ(S1-10)側で行う。

---

## CORE-3

### 既定デバイスを変更しない

**規則**: 「● 開始」でシステム既定出力・既定入力を**一切変更しない**。会議音声は Core Audio
プロセスタップ(`vendor/bin/audio-tap`)で取得する。自分の生声は会議アプリが実マイクを直接使う。
**通訳区間(逐次PTT / 同時live)のみ**既定入力→仮想マイク16chへ一時切替し、
**idle 復帰で必ず復元する**。既定出力・音量に触れるコードを追加しない。

**なぜ**: 既定出力を仮想デバイスへ切り替えるリレー方式は「音量制御が効かない・音が小さい・
声が届かない」を招いた(Zoom実地 2026-08-06)。→ [AP-10](ANTIPATTERNS.md#ap-10)

**適用箇所**:
- 計画は純関数 `src/main/audioPlan.ts`、実行系は `src/main/audioSetup.ts`
- **実行権は `src/main/helperProcesses.ts` の単一宣言**(`acquireDeviceOps`、S33-3)。既定入力を
  操作できるのはアプリ内で同時に1系統だけで、`audioSetup.ts` の直接importは走査テストが禁止する
- ルート遷移は `src/main/speak/audioRoute.ts`(AudioRouteManager)。**desired-state 直列キュー**で
  exit→enter を合流させ、既定入力の固着レースを構造的に排除する
- 仮想マイクへ流すのは **逐次=AI音声のみ**(確定タップ後。録音中は main でバッファ)/
  **同時=翻訳AI音声のみ**(原声ミックスは廃止)

**破った事故**: [AP-10](ANTIPATTERNS.md#ap-10)(リレー方式)/
[AP-04](ANTIPATTERNS.md#ap-04)(CSP欠落でAI音声が鳴らず経路だけ切り替わる)

**守っているテスト**: `tests/audioPlan.test.ts` / `tests/audioRoute.test.ts` /
`tests/micRouting.test.ts` / `tests/virtualMic.test.ts`。経路の実測は E2E V3/V8/V9。

**前提**: 会議アプリのマイク設定が「システムと同一(Same as System)」であること。
特定デバイス固定だと通訳AI音声が相手に届かない。Meet はブラウザ内のため OS 側から
書き換える公式手段が無く、**自動化を試みない**(検知+ワンクリックガイドが技術的上限)。

---

## CORE-4

### 音声形式とSTT要求の正規化

**規則**:
1. 音声は **PCM16 / 16kHz / mono** に正規化してからパイプラインへ渡す
   (Realtime通訳のみ内部で24kHzへ変換)
2. **STT への要求は `language` を必ず明示する**('auto' を含む)
3. process tapの変換元sample rateは**tap ASBDだけ**を正とし、物理出力のnominal rateを混ぜない

**なぜ**: (2) を省略すると whisper-server は **en 固定**になり、日本語音声に対して
英語の幻覚訳が出る。無音のまま気づかないのではなく、**もっともらしい誤りが出る**ため
最も発見が遅れる種類のバグになる。

**適用箇所**: `src/main/pipeline/stt/whisperClient.ts`(`form.append('language', language)`)/
`src/main/pipeline/stt/openaiSpeech.ts`(`buildTranscriptionSessionUpdate`。'auto' だけを
フィールド省略=Realtimeの多言語自動判定へマップし、**省略を書けるのはこの関数の中だけ**)/
`src/shared/wav.ts` / `src/main/pipeline/capture/` / `scripts/audio-tap.swift`。
E2E注入経路も同じ形式に揃える。

**破った事故**: 英語幻覚訳(S1系。language 省略時) / Bluetooth HFPの16k物理clockを
48k process tapへ誤適用し、remote PCMがwall時間の約3割だけ届いた(S57-1)

**守っているテスト**: `tests/wav.test.ts` / `tests/streamingSession.test.ts` /
`tests/openaiSpeech.test.ts`(S32-1: 'auto'の省略マップと具体言語の明示) /
`tests/listenThread.test.ts`(自分選択値を初回・ライブ切替・provider切替・障害復帰の全経路で維持) /
`tests/audioTapSource.test.ts` / `tests/systemTap.test.ts`

**前提**: whisper は `language` 引数で auto を受け付け、**判定結果を応答に含めて返す**
(`json.language`)。この1パス特性が [AP-06](ANTIPATTERNS.md#ap-06) の設計を成立させている。
OpenAI Realtime transcription は language **省略が多言語自動判定**(en固定ではない)だが、
省略と'auto'の対応を1関数に閉じ込めて「うっかり省略=en固定」の類型を構造的に防ぐ。
(Apple `SpeechTranscriber` は locale 必須でauto不可のため、S62でexact localeの端末内sessionにだけ使う)

---

## CORE-5

### 特定言語ペアをハードコードしない

**規則**: 機能・プロンプト・閾値は「**自分の言語 / 相手の言語**」のパラメータで書く。
既定値 ja / en は**必ず設定値経由で参照**する。言語のライブ切替(S11)後も壊れないこと。
新機能の受け入れテストは、既定ペアに加えて**非既定ペア(zh を含む組合せ)を最低1件**含める。

**なぜ**: 要求 R23。言語切替で特定機能が壊れる実地バグが多発した。
言語名を直接書いたコードは、切替時にどこが壊れるか静的に追えない。

**適用箇所**: 言語表は `src/shared/langs.ts` と `config.appleMt.languages` /
`config.appleTts.locales` / `config.appleStt.locales` に集約する。クラウドSTTはISO-639-1、
Apple STTはexact BCP-47を用いるため、変換はこの表以外に重複させない。
**コード側に言語分岐を書かない**(言語を増やすときは表だけを編集して済む状態を保つ)。
プロンプトは「自分の言語」「相手の言語」を変数で埋める。

**破った事故**: 言語切替後に翻訳先が旧言語のまま残る(S11-2/S11-3 で訳バックフィルと
RT出力言語のライブ追従を追加)/ Apple FM の `unsupportedLanguageOrLocale`(S16-5)

**守っているテスト**: `tests/langs.test.ts` / `tests/appleMt.test.ts`(zh→ja のケースを含む)/
E2E V3(ja→en / en→ja / zh→ja)

**前提**: UI/session producerが扱う言語はstatic catalogの具体IDである。
相手側`auto`は`otherLanguage=null`のListen文字起こしだけに写し、通訳先へ使わない。
汎用Listenの自分chは`selfLanguage`をexact hintにし、初回・切替・障害復帰で別のヒント状態を持たない。

---

## CORE-6

### 顧客体験と性能が最優先(お金は後からついてくる)

**規則**: 設計・実装の優先順位は **①顧客体験・性能(会議品質=レイテンシ・継続性・使いやすさ)
②金銭損失の回避** の順。両者が衝突したら**性能側に倒す**。金銭損失は**上界が数式で書ける
有界のもの**に限り受容し、値付けで回収する。fail-closed(サービス側を止めて損失を防ぐ)に
してよいのは**上界の書けない流出**(ハッキング・改造クライアントによる青天井のAPI消費、
無限の現金流出経路)だけ。「課金の厳密さのためにリアルタイム経路へ同期I/O・ブロック・
停止を入れる」設計は、この原則への違反として扱う。

**なぜ**: Taku決定(2026-08-17)。「圧倒的に性能がいいものを提供することが一番大事。
そうすれば後からお金はついてくる。いかに素晴らしいユーザー体験を提供するかだけを考える。
ただしハッキングされて破滅するのは望まない」。課金安全を優先するあまり会議品質を落とす
設計は、商品価値の源泉を守るために商品価値を毀損する本末転倒。

**適用箇所**: server(kakigori-server)課金設計の全域(リレー・メータリング・ゲート類。正本=
`../../server/docs/billing/`、優先順位の設計反映=
R10提案=[server HISTORY](../../server/docs/HISTORY.md)(`git show 869d10a856:docs/billing/research/reviews/queue-perf-first-from-engine.md`))/ engine側のクラウド縮退・
ゲート設計 / 今後リアルタイム経路に機構を足すすべての判断。判断手順:
「この機構が止め得るものは何か」→ 会議品質なら非同期化・先行予約・有界受容で置換できないか
を先に検討し、できない理由を書いてからfail-closedを選ぶ。

**破った事故**: 実地事故は未発生。契機=01 §11.1 の同期 `reserve_units`(毎tickのDB往復が
音声転送に先行し、DBブリップがそのまま転送停止に転写される設計。2026-08-17指摘、
R10で改訂中)。

**守っているテスト**: latency SLO(+100ms p95)は[BILLING.md](BILLING.md) E-bのharnessで測る。同条件n≥50の再測定はDEC-31後の料金前提で再定義してから行う(数値化はまだ)。

**前提**: ①有界の損失を値付けで回収できる粗利構造であること(P0実測=価格決定の入力)
②「有界」の主張には上界の数式と監視([D44様式](../../server/docs/v1/billing/00-BASIC-DESIGN.md))が
伴うこと。上界が書けなくなった経路には本原則の「受容」を適用しない ③CORE-1
(レーンは互いをブロックしない)の課金版という位置づけ——課金レーンもまた
通訳レーンをブロックしてはならない。

---

## CORE-7

### UIは利用者の仕事と状態空間を一つの正本から投影する

**規則**: コンポーネントを書く前に、利用者がその場で終えたい仕事、現在の料金と権限、
プライバシー上の意味、起こり得る状態を確認する。
既存仕様は入力であり、正しさの証明ではない。
現行の商品と利用者の仕事に合わなければ、仕様と受入条件を先に直す。

画面は次の一方向だけで構成する。

```text
domain owner → typed state → pure presentation selector → component
```

状態は正常時だけでなく、入場前、待機中、処理中、成功、縮退、確認不能、終了処理中、
再試行待ちを列挙し、同時に成立しない組合せを判別共用体で表せないようにする。
Header、設定、アカウント、料金、確認画面は同じ状態snapshotとselectorを使う。
各画面が認証、残高、provider、処理状態を独自に再解釈してはならない。
外部効果が完了する前に、成功、停止、ローカル復帰を表示しない。

一つの画面には一つの主要な仕事と一つの主actionを置く。
表示順は「現在どうなっているか」「次に何をすればよいか」「必要なら理由」とし、状態と次のactionを一目で把握できるようにする。
判断に使わない説明、重複した状態、装飾、選択肢は削る。
詳細、内部診断、法的補足は必要な時に開ける場所へ退避し、主要面へ常時並べない。
内部command、provider名、stack traceを利用者向けエラーとして露出せず、主要面は一文と一actionで示す。
トーンは落ち着き、率直さ、精密さを保ち、誇張した訴求や遊びの装飾で重要度を作らない。
色とmotionは状態または操作結果を伝える場合だけ使う。

情報が収まらないときは、文言と構造を減らす。
文字を小さくする、途中で切る、低コントラストにする方法で解決しない。
狭幅、200% zoom、長い翻訳文でも主要状態とactionが隠れず、スクロール後も現在地を失わない構造にする。

controlは意味に合わせる。
その場の実行はbutton、選択中かどうかの反転はpressed toggle、永続設定はswitch、有限の選択はselectかradioを使う。
ログイン、購入、再確認など次の一手がある操作を行き止まりのdisabledにしない。
反復する有界リスクの操作へ確認を置く場合は、利用者が以後の確認を省略できるようにする。

課金導線は、価値が必要になった瞬間にだけ提示する。
未ログインや残高不足でもローカル作業を失わせず、何が解禁され、何を消費し、データが端末外へ出るか、
どの市場通貨で支払うかを同じ導線で明示する。

**なぜ**: 2026-09-03から09-04のUI改訂では、旧仕様の「クラウド正式版／ローカルbeta」が
商品実態と逆転し、Boost操作が設定や料金画面の行き止まりへ分岐していた。
さらに、同じ処理状態を各画面が別々に解釈したため、クラウド停止後も利用枠使用中と表示する、
終了処理前にローカル復帰を表示する、未ログイン操作が反応しないという矛盾が生じた。
説明を足しても、状態と表示の所有者が分かれたままでは矛盾を防げない。

**適用箇所**:

- Header、発言ログ、字幕、議事録、設定、初回導線、アカウント、料金、確認、障害回復の全画面。
- 処理状態の正本は[rootの処理モード状態モデル](../../docs/product/PROCESSING-MODE-STATE-MODEL.md)とし、renderer固有の状態projectionを増やさない。
- 視覚言語と操作配置は[コクピット設計](DESIGN-UI-COCKPIT-V2.md)を具体値の正本とし、本原則へ寸法や文言を複製しない。
- edition差は明示されたcapability、料金、権限から導き、PersonalとCommercialで共通の仕事を別componentにしない。
- 文言変更は日本語だけで閉じず、全対応言語、長文化、右から左へ書く言語、same-language pairを同じ状態fixtureで確認する。

**破った事故**: [設定と言語と発言ログの最終統合記録](runlogs/RUNLOG-SETTINGS-LANGUAGE-TRANSCRIPT-INTEGRATION-2026-09-04.md)に、
古い商品表現、raw error、Boostと同時通訳の不整合、認証と残高の二重解釈、小さい文字と過剰説明、
日本語だけでは発見できなかった英語表示の欠落を記録している。

**守っているテスト**: `tests/processingState.test.ts`と`tests/processingStateOwner.test.ts`が状態とowner、
`tests/headerPerformanceMode.test.tsx`と`tests/settingsCloudTransition.test.tsx`が主要操作、
`tests/billingSurface.test.tsx`と`tests/authEntrySheet.test.tsx`が課金と認証の回復導線を検査する。
`tests/boostAvailability.test.ts`と`tests/translationRetry.test.ts`(S66)がBoost不可理由と失敗訳の閉じた理由集合を、
全variantが一文+一actionを持つことまで検査する。
`tests/e2e/sharedUiParity.e2e.ts`、`tests/e2e/commercialHeaderUx.e2e.ts`、
`tests/e2e/uiLanguage.e2e.ts`、`tests/e2e/transcriptDisplay.e2e.ts`は実Electronでedition、幅、zoom、theme、
keyboard、accessibility tree、言語、active、empty、loadingを検査する。
安全条件とpresentation fenceは、guardまたはselectorを意図的に外した変異でテストが落ちることまで確認する。

**前提**: 本原則は全画面を同じ見た目にする要求ではない。
仕事、状態、actionの意味を共通にし、文脈に応じた情報密度と表現の差はdesign tokenとcomponent variantで持つ。
正確な料金、法務文面、provider能力、対応言語は各正本から受け取り、UI側で推測しない。

---

## CORE-8

### 実音声の不具合を証拠0で完了しない

**規則**: 音声品質、欠落、STT、lane裁定、翻訳の実地不具合を修正する場合は、同じ入力音声と同じ期待結果を再実行できる回帰証拠を残す。
OWNERが明示的に記録と回帰利用を許可したローカル音声がある場合は、R27/S63の実経路gateを通す。
実コーパス、実AEC、実Whisper、実native translation helper、または期待digestの不在をreleaseの成功にしない。

**なぜ**: 収録を使わず、ログ断片から原因を推測して修正すると、実機の同じ音声条件で再発しても検知できない。
合成fixtureは判定機構の配線を守れるが、capture後の実波形と実モデルの挙動は証明できない。

**適用箇所**: `scripts/local-corpus-replay.ts`、配布buildの入口、artifact factoryの実build経路、capture/STT/lane裁定/translationの実音声不具合修正。
rawのauthority、保持、削除、外部送信の正は[root Security & Privacy §4.4](../../docs/security/SECURITY-PRIVACY.md#44-owner明示同意済みの恒久ローカル回帰コーパス)とする。

**破った事故**: 録音を回帰証拠にせず、推測修正と実機再発を繰り返した([AP-67](ANTIPATTERNS.md#ap-67))。

**守っているテスト**: `tests/localCorpusReplay.test.ts`がmanifestの閉じた形、20ms/50msのbyte-exact復元、speaker bleed除外と真正me保持、digest未設定のrelease `RED`を検査する。
`tests/localCorpusReleaseGate.test.ts`が全実build入口への接続を検査する。
OWNER端末の必須環境変数7件つき`npm run gate:local-corpus`が実コーパスの終端oracleである。

**前提**: 実コーパスに入れられるのは、OWNERが対象と回帰利用を明示し、その利用権限を持つ音声だけである。
顧客または第三者の音声を無断で保存する理由に本原則を使わない。

---

## コード規約

原則ではないが、破ると保守性が落ちるもの(違反しても実地事故にはならない)。
CLAUDE.md にも1行で載せている。

| 規約 | 場所 |
|---|---|
| IPCチャンネルは定数のみ。文字列直書き禁止 | `src/shared/ipc.ts` |
| APIキーは main プロセスのみ。renderer へ渡さない | `src/main/config.ts` / SafeSettings |
| プロバイダは interface 越し。ベンダーSDK型を `pipeline/*/` の外へ出さない | `SttProvider` / `TtsProvider` / `Llm` |
| モデルID・プロバイダ選択・閾値は1箇所に集約。ハードコード禁止 | `src/main/config.ts` |

---

## 関連文書

- [AGENTS.md](../AGENTS.md)(= CLAUDE.md) — 各 CORE の1行要約とトリガー(毎ターン読まれる索引)
- [ANTIPATTERNS.md](ANTIPATTERNS.md) — 原則を破って起きた事故の記録(症状から引く)
- [SPECS.md](SPECS.md) — 現行仕様⇔テスト対応表
- [REQUIREMENTS.md](REQUIREMENTS.md) — engine要求と受け入れ検証の唯一の正
