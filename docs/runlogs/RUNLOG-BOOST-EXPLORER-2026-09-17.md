---
id: engine/runlog-boost-explorer-2026-09-17
type: review
status: active
tags: [billing, ipc]
updated: 2026-09-17
---

# Boost 状態機械の網羅探索(ハイブリッド検出器)— 初回運用記録

> **前提(owner 2026-09-17)**: AP-97(会議中の Boost ON が「利用できません・サポートへ」に固定)は AP-94 の網羅監査の
> 直後に残っていた。理由は、監査が **調停器の遷移**を fake port で覆っただけで、**実 port の非同期な結果集合**を
> モデルに含めなかったこと。owner の指示は「全ての判断機会・アクションに対して起こりうる分岐を全部機械的に追い、
> 機械で判定できない分岐は AI が読む」装置を作ること。

## 1. 装置(3 層)

| 層 | 何をするか | 実体 |
|---|---|---|
| A 網羅探索(機械) | 実物の `BoostReconciler` を**効果の完了を保留できる port**で駆動し、各状態から ①command 全種 ②外部の事実 全種(入場証拠 13・session ready/absent/failed 10 理由×2 再試行・同時通訳・lane 4 形・speak 境界・provider のずれ)③飛行中効果の全 outcome(+例外)を**全部**枝分かれさせる。状態は意図+事実+飛行中集合+port 実態で重複除去し BFS。各状態で O1〜O6 を検査し、経路つきで違反を出す | `scripts/lib/boostExplorer.ts`、CLI `scripts/boost-explore.ts`、回帰 `tests/boost/explore.test.ts`(depth 4、違反 0 を固定) |
| B 書き手カタログ(機械) | `src/main` を走査し、調停器へ事実・command を届ける呼び出し全部を file:line・リテラル・非同期文脈(timer/then/catch/購読/callback)で列挙。探索 catalog が実装の結果集合を覆っているかを照合(穴があれば exit 1)。終端(retry none)を報告する書き手を「snapshot で終端を決めていないか」の読解対象として抽出 | `scripts/boost-port-catalog.ts` → `test-results/boost-explorer/catalog.md` |
| C AI 読解(人+AI) | 機械で答えられない問い(誰がこの事実を届けるか・UI のボタンが本当にその command を呼ぶか・上限があるか)を `questions.md` として受け取り、実装を読んで答える。答えは本記録 §3 | 本記録 |

不変条件(機械): O1 busy なのに飛行中効果が無い(正当化=利用者確認待ち・speak 境界待ち・port 所有の非同期 session 待ち、以外は違反)/ O2 表示=実 provider(S20-1 の speak 境界は除外)/ O3 cloud 効果は intent=admitted だけ / O4 recovery=none は account_blocked だけ / O5 command+効果完了だけで local(飛行中なし)へ戻れる(探索の縁は楽観)/ O6 意図と状態の対応。

実行: `npm run explore:boost`(depth 6、上限 40,000 状態、約 4 分)。回帰は `npm test` に含まれる(depth 4、約 9 秒)。

## 2. 初回の結果(2026-09-17)

| 走行 | 状態 | 遷移 | 違反 | 備考 |
|---|---|---|---|---|
| depth 3(試走) | 1,046 | 9,206 | 1 → 0 | O5 の 1 件は深さ打ち切りの誤認。探索の縁を楽観化して解消 |
| depth 4(回帰テスト) | ≈ 5,000 | — | 1 → 0 | O2 `boost_ready` で provider=cloud: speak busy 中は切替不可(S20-1)なので正当。oracle を修正 |
| depth 6(CLI、初回。縁の楽観化前) | 40,024(上限到達) | 459,025 | 225 → 1 | O5 224 件は全部が深さ打ち切りの縁(`inflight` を持つ状態の後続が未展開)による誤認。残る 1 件は上記 O2 と同じ speak 境界 |
| depth 6(CLI、再実行。同時通訳を等価クラス 3 に圧縮) | 30,835(全展開 9,025) | 342,447 | **0** | 163 s。`boost_active` は 24 形、`boost_degraded` 3,658 形、`boost_leaving` 14,104 形 |

### 2.1 depth 6 の違反と処置

再実行で違反 0。初回の O5 224 件は探索器側の誤認(縁の扱い)で、調停器の欠陥ではない。
探索器が機械で見つけた実装の問題は無く、実装の問題は §3 の AI 読解(C 層)で 2 件見つかった。

### 2.2 書き手カタログ

- 走査 55 呼び出し(調停器本体を除く)。実装が作る session 失敗理由 = `connection_failed / provider_unavailable / quota_exhausted / stt_forced_local`。
  探索の穴 = **なし**。過大近似 = `service_unavailable / consent_required / account_blocked / minutes_unavailable / cost_ceiling / reserve_failed`
  (engine に直接の書き手は無く、relay 契約 `boostDegradedReasonForRelay` 経由で来る。探索は全 10 理由を列挙しているので安全側)。
- 終端(retry none)を報告する書き手 8 件(Commercial の期限追加後。追加分は `armSessionDeadline` 自身)→ §3 で読解。

## 3. AI 読解の答え(questions.md 28 件 + 終端書き手 7 件)

| 問い | 答え(実装を読んだ結果) | 判定 |
|---|---|---|
| busy:boost_starting / session=starting | **Personal**: `watchPersonalSession` が `onCoreLanesChanged` を購読し、settle 20 s で必ず `ready` か `failed` を報告する(AP-97 修正)。**Commercial**: ready/failed は relay hook(`onRelayAttemptReady/Failed`)と `prepareFeatureStart` の結果だけが終端させ、relay 内部の operation deadline に依存していた。**調停器側の期限が無い** → `config.boost.sessionStartDeadlineMs`(60 s)の安全網を追加(`armSessionDeadline`) | **検出→修正** |
| busy:boost_starting / speakIdle=false | speak の phase 遷移フック(`AudioRuntime` の `setSpeakPhase` 連動)が idle で `applyPendingProcessingMode()`=`kick('idle-boundary')` を呼ぶ。`prepareMeeting` でも呼ぶ(S43-2)。上限は speak 側 `config.boost.speakIdleWaitMs` | OK |
| busy:boost_admitting / awaiting_confirmation | 本番の IPC は `boostPressed({confirmed:true})` しか呼ばない(確認ダイアログは renderer が先に出す)。`confirmed:false` は探索の過大近似で、UI に見えない待ちは生じない | OK(過大近似) |
| degraded:*:after_user_action(9 件) | ヘッダーの理由ボタンは `onBoostReasonAction(action)` で振り分け: `retry`→`enableBoost`(=`setMeetingProcessingMode('cloud')`→`boostPressed` が failed session を捨てて引き直す)、`add_time/contact_support`→課金面、それ以外→端末内へ。**修正前は全部 `onTogglePerformance` に直結し、押すと Boost OFF になっていた**(AP-97 ④) | **検出→修正** |
| degraded:consent_required:after_user_action | `retry` → 再要求 → entry が `accept_consent` → 入場拒否で `local`(blocked 表示)→ その「条件を確認」で同意面へ。2 クリックだが収束する | OK(改善余地) |
| degraded:*:automatic_bounded(7 件) | `connection_failed`: Personal は `reportPersonalCloudHealth` が回復で `session=absent` を報告し `boost_starting` へ戻す。Commercial は relay の `sessionRetryTimer/quotaRetryTimer`。`minutes_unavailable`: `scheduleMinutesRetry`(2/5/15 s)の **3 回で打ち切った後も recovery が `automatic_bounded` のまま**(表示「再確認しています」が続く)。監査の OPEN 項目と同じ | **未解決(follow-up)**: 打ち切り後は `after_user_action` へ落とす事実が必要 |
| degraded:account_blocked:none | `handleManagedLlmFailure('account_blocked')` / entry `contact_support`・`login` から。サポート導線で正しい | OK |
| degraded:stt_forced_local:next_meeting | `listen.setBoostDegraded('stt_forced_local')`(S52-2)。会議単位の縮退で正しい | OK |
| 終端書き手 `AudioRuntime:954`(同時通訳の準備失敗) | 明示失敗(例外経路)。after_user_action=再接続で引き直せる | OK |
| 終端書き手 `BoostRuntime` applyProvider catch | `applyProcessingMode` の例外(STT 再起動不能)。明示失敗 | OK |
| 終端書き手 `BoostRuntime` startSession(Commercial) `.then(!ok)` / `.catch` | `prepareFeatureStart` が false(言語能力なし・quota・relay 不可)。明示失敗。ただし ready を待つ `cloudReadyTransition` には期限が無かった → 上記の安全網で閉じる | **検出→修正** |
| 終端書き手 degraded sink(`stt_forced_local`) | retry none だが recovery は `next_meeting`(理由で決まる) | OK |
| 終端書き手 Personal settle 超過 | 20 s の settle の後。snapshot ではなく事実の流れを待った結果 | OK |
| 終端書き手 `handleManagedLlmFailure` | quota は automatic、account_blocked は none。理由どおり | OK |

## 4. 所見(この装置で何が見え、何が見えないか)

- **見えた**: 調停器の状態空間そのもの(depth 6 で 30,835 状態・34 万遷移)は、乱数歩行(property 6,000 手)より桁違いに広く辿れ、O1〜O6 は全状態で成立した。**縮退・busy の全形**が questions.md に列挙されるので、読解の対象を「思い出す」必要がなくなる。読解で Commercial starting の期限欠落と、理由ボタンの直結(AP-97 ④)が確認できた。
- **見えない(限界)**: port の**内側**(listen の `cloudCoreReady()` が非同期に真になる、relay の deadline の有無)は探索器のモデル外。ここは B の書き手カタログで「終端を決める書き手」を絞り、C の読解で埋める。AP-97 そのものは、修正前のコードに対して B が `startSession` を「sync で retry none を返す書き手」として挙げ、C の問い「snapshot で終端を決めていないか」で拾える設計にした(事後の再現)。
- **次**: ① `minutes_unavailable` の打ち切り後を `after_user_action` に落とす事実(follow-up)。② 探索器の port モデルに listen の lane 遷移(sttReady の自動復帰・minutesLlm の遅延確立)を**時間つき**で入れ、settle 監視を機械で検査する。③ 同じ器を audio route(speak/live)と meeting lifecycle の状態機械へ移植する(reconciler 形にはなっていないので、まず command/fact/effect の境界を切る)。

## 5. 第 2 弾(同日): port の内側を機械の対象に入れる

owner の「一番効果が大きいものを全部」に対し、§4 の「次」①②を実施した。

| 追加 | 実体 | 結果 |
|---|---|---|
| 実行時の網羅探索 | `tests/boost/exploreRuntime.test.ts`。**本物の ListenPipeline + BoostRuntime + 調停器**、STT/LLM/翻訳だけ fake、仮想時計。command × 環境 × 時間の全分岐を BFS 列挙 | depth 4 で 169 状態・1,284 展開・11 s。**T3 違反を 1 件検出**(下記)→ 修正後は違反 0 |
| 表示 action ↔ renderer command の配線検査 | `scripts/design-check.mjs` の `wiring` 規則。`BoostAction` union の全値を App.tsx の case が扱い、HeaderBar が action を渡しているか | AP-97 ④ の再発を機械で塞ぐ。変異(case を 1 つ潰す)で ERROR になることを確認 |
| 検査の登録 | `npm run check:state-machines`(探索 depth 6 + design-check + 探索回帰 2 本)と、保存済み workflow `state-machine-check`(機械 → 分岐の AI 読解 → 反証 → 所見) | 状態機械に触れたら毎回これを呼ぶ |

**検出した不具合(AP-98)**: 経路 `会議開始 → クラウド → 稼働中の STT session 失敗` で `boost_active` のまま `cloudCoreReady()=false`。
原因は pull の事実(lane)の**変化を誰も通知していなかった**こと。調停は command・事実の更新・効果の完了でしか走らないので、lane だけが変わる事象では一度も走らない。
修正は ① lane snapshot の実変化でだけ `onCoreLanesChanged` を発火 ② boot がそれを `kick('lanes')` へ繋ぐ ③ `session=ready` のまま lane が戻らない `boost_starting` に 20 秒の終端(`armLaneCommitDeadline`)。

**この層の限界(引き続き)**: fake にしているのは STT/LLM/翻訳の 3 つ。audio-tap / audio-feed / audio-play / 仮想マイク / AEC と、relay の実挙動はまだモデル外。UI 自動操作の探索(`explore:ui`)と、音声経路・会議ライフサイクルを調停器形へ切る作業は別途進行中。

## 6. 第 3 弾(同日): コア機能(背骨)へ絞って深く掘る

owner:「適当に全部探索するな。コア機能(通訳できるか・クラウドへ移行できるか・移行後に文字が出るか・
逐次/同時通訳で音が出るか・ガチャガチャ切り替えても必ずクラウドへ行けるか)を掘れ。状態機械の実装を見て、
原理的に状態が変わらないところは掘るな」。

### 6.1 枝刈り(実装を読んで落とした枝)

| 記号 | 落とした枝 | 根拠 |
|---|---|---|
| P1 | 環境の**静的**つまみ(LLM の結果・STT 起動可否・言語 pair)を経路の途中で反転させる枝 | これらは provider を引き直す契機(会議開始・provider 切替・STT 再起動・議事録 retry)で初めて読まれる。途中で反転しても次の契機までどの事実も変えない → **構成(CONFIG)の次元**へ移し、6 構成でそれぞれ独立に探索する |
| P2 | `+1s/+5s` のような任意の時間刻み | 刻みの間にタイマーが無ければ状態は原理的に変わらない → **次のタイマー境界**へ進める(`advanceTimersToNextTimer`)+ settle(20s)/deadline(60s)を跨ぐ刻みだけ残す |
| P3 | `env:*SttDrop`(listening でない、または session が無いとき) | no-op |
| P4 | `cmd:checkEntry`(`boost_active` のとき) | derive D7 は entry=checking で active を変えない |
| P5 | 会議開始の言語 pair の枝 | S69-2 の lane 期待が同じ pair は区別しても状態が変わらない → 構成で固定 |

### 6.2 背骨(壊れてはいけない経路)と、その検査

**文字**(`tests/boost/exploreRuntime.test.ts`): B1 端末内で会議→文字が出る / B2 会議中にクラウドへ移行→文字が出る /
B3 待機中にクラウド→会議開始→文字が出る / B4 クラウド→端末内へ戻す→文字が出る / B5 停止→再開→文字が出る /
B6 クラウド中に相手 STT が落ちる→復帰後に文字が出る。**実際に STT の確定イベントを流し込み、発言ログに載るかと訳が付くか**を見る。

**音声**(`tests/boost/exploreSpeakCore.test.ts`): A1 端末内で PTT が受理される / A2 クラウドで逐次通訳の音が**仮想マイクへ出る** /
A3 同時通訳を開始でき停止で idle へ戻る / A4 クラウド↔端末内を 5 往復しても毎回移行できる / A5 同時通訳中にクラウドを解除しても
止まり、もう一度移行できる。音の証拠は再生プレイヤーへ書かれた PCM。

深掘りは背骨の終端を根に、6 構成 × command/事象/時間で BFS: **170 状態・1,528 展開・31 s・違反 0**。

### 6.3 この検査に歯があることの証明(変異)

`releaseProviderEffectsAfterProcessingCommit()` を空にする変異(= AP-94 B8 の再発)を入れると、
背骨 B2/B3/B6 が「訳が出ない」で落ちる。**状態機械は正しいまま、出力だけが壊れる**種類の退行を捕まえられる。

### 6.4 いったん「不具合か」と見えた 3 件は、全部こちらの試験台の問題だった

網羅探索が赤にしたが、実装を読むと**製品は正しく、試験の前提が実利用と違っていた**もの。潰した順に記録する。
探索器の価値は「赤が出たら実装を読む」ところまで含めて成立する(赤=不具合、と短絡しない)。

| 見えた症状 | 実際の原因 | 対処 |
|---|---|---|
| 端末内モードで逐次通訳の音が出ない | fake の TTS が WAV でないバイト列を返し、製品が「TTS音声の形式を解析できないため再生できません(相手に届きません)」と**正しく**弾いていた | fake TTS を実形式(16bit PCM/mono/24kHz)の最小 WAV にした。A1 が緑 |
| 2 発話目以降で音が出ない / barge-in 直後の 1 発話で音が出ない | `DONE_CHUNK_GUARD_MS`(500ms): 直前の再生完了から 500ms 以内に届いた chunk は「前の発話の残り」として破棄する(孤児プレイヤー防止、S8-4)。試験が数 ms 間隔で 2 発話目を始めていた。実利用では hold→発話→離すに必ず 500ms 以上かかる | probe の発話間隔を 550ms にした。A4/A5/A6 が緑 |
| 往復 2 回目からクラウドへ移行できない(`boost_starting` 固着) | 端末内 lane の発話が完了せず speak が idle に戻らない → provider 切替が S20-1 の idle 境界待ちで止まっていた(上の TTS が原因の連鎖) | 同上。加えて probe は必ず idle へ戻してから次へ進む |

### 6.5 現在の到達点(音声側)

A1 端末内で逐次通訳の音が仮想マイクへ出る / A2 クラウドでも出る / A3 同時通訳の開始と停止 /
A4 クラウド↔端末内 5 往復で毎回移行でき毎回両モードで音が出る / A5 同時通訳中に解除しても止まり、復帰後も音が出る /
A6 barge-in 直後の発話でも音が出る。**6 本すべて緑**。

**まだ見ていない**: 実機の CoreAudio(仮想マイク・タップ・AEC)、relay の実挙動、Apple の音声認識と合成そのもの。
これらは fake の向こう側で、単体試験では原理的に届かない。

## 7. 第 4 弾(同日): カタログが見つけた継ぎ目を 2 つ塞ぐ

| 直したもの | 症状(利用者から見て) | 修正 | 仕様 |
|---|---|---|---|
| CoreAudio ヘルパーの待ちに期限が無い | coreaudiod が固まると「既定入力の切替」「経路の照会」「仮想マイクの読み手数」が返らず、**通訳区間の開始・終了ごと止まる**。呼び出し側は失敗なら扱えるが、返らない相手は扱えない | `audioSetup.run()` の全 helper 実行へ既定 10 秒の期限と `SIGKILL`(compile のみ 180 秒)。カタログ X2 は 14 → **0**、期限を外すと 14 へ戻って落ちる | S6-15 |
| 議事録 lane の再試行が尽きても「再確認しています」のまま | クラウド議事録だけ立たないとき、2/5/15 秒の再試行を使い切った後も同じ表示が消えず、利用者は待つしかない | 枯渇を事実(`minutesRetry`)にし、derive D7b の recovery を事実から決める。表示は「クラウド議事録を利用できません」+「再接続」へ | S66-8 |

いずれも**探索器や静的カタログが先に指した場所**で、実装を読んで製品側の欠陥だと確認してから直した(§6.4 の逆のケース)。

再確認: 調停器の網羅探索 depth 6 で 30,835 状態・342,447 遷移・違反 0、書き手カタログの穴 0、
ユニットテスト 321 ファイル 3,047 件すべて緑。

## 8. 探索計画のレビューで出た誤り(owner 2026-09-17)

owner の指摘:「会議と自分の言語を 2 クラスに分けるのはおかしい。今は Apple SpeechAnalyzer 対応の 8 言語に絞っているはずだ」。
**指摘どおりで、文書は正しく、誤ったのは探索計画の側**だった。

- 事実: `SELECTABLE_LANGUAGE_IDS` = 8(en/ja/zh-Hans/ko/es/fr/de/pt-BR)⊂ `APPLE_SPEECH_LANGUAGES` = 9。
  つまり**選択できるどのペアでも STT は両レーンとも端末内**で、`boostSttLanes` の `cloud` 分岐は
  歴史的 Core 12 の ID からしか踏めない。SPECS S69-2 は最初からそう書いてある
  (「現行8言語では全レーンApple SpeechAnalyzer固定」)。
- **なぜ誤ったか**: 分岐空間を**純関数の形**(`boostSttLanes` に cloud 分岐が在る)から推定し、
  **到達可能な入力領域**(選択可能 ID の集合)から推定しなかった。探索器の枝刈りは「実装を読む」だけでは足りず、
  「その入力が製品で起こりうるか」まで確かめる必要がある。
- **塞ぎ方**(散文でなく機械で): `tests/appleOnlyPolicy.test.ts`(S69-2 の検証ファイル)に
  「選択可能 8 言語 × 全 64 ペア = `{local, local}`、cloud 分岐は選択不能 ID 専用」を追加。
  実装 `boostSttPolicy.ts` にも同じ不変条件と検査名を書いた。将来 Apple 非対応の言語を選択可能にするなら、
  この検査が落ちて「cloud 分岐をどう扱うか」を必ず決め直すことになる。
- 探索器 3 箇所(UI 探索の代表値・実行時探索の P5・調停器探索の lane catalog)の枝刈り根拠も、
  この不変条件を参照する形へ直した。調停器探索の cloud lane は**安全側の過大近似**として残す。

## 9. UI 自動操作の網羅探索(`npm run explore:ui`)

実アプリを Playwright で起動し、押せるものを BFS で全部押す。状態キーはヘッダーのアクセシビリティ情報
+ `processingState` + 開いているモーダル。各状態で busy 超過・未捕捉例外・出口・無反応ボタン・
アクセシブル名の欠落を検査する。

| 走行 | 状態 | 遷移 | 違反 |
|---|---|---|---|
| 通常(API キーなし) | 274 | 789 | 0 |
| `--boost`(到達性 probe を stub、BYOK key を env) | 100 | 207 | 0 |

### 9.1 探索器が見つけた製品側の穴(修正済み)

**アプリの外を開く導線が E2E でも素通しだった**(S37-8)。探索が「押せるものを全部押す」ので、
Personal の法務文書ボタンが**利用者の既定ブラウザで実際に開いた**。既定ブラウザ・Finder・システム設定を
開く 4 経路を `src/main/externalOpen.ts` に集約し、`JIDO_E2E=1` では開かず行き先を記録する。
`design-check` の `external-open` 規則が直接呼び出しを禁じる(変異で ERROR になることを確認)。

### 9.2 探索器側の欠陥(直した。赤 = 不具合ではない)

| 見えた症状 | 実際の原因 | 対処 |
|---|---|---|
| 設定の「一般」「アカウント」が無反応 | 選択中のタブを押し直しただけ。選択中の表現が 2 通り(`aria-current` / `aria-pressed`)あった | 両方を免除。状態キーへ `aria-current` を追加 |
| 閉じた `<details>` の中身を「不可視なのに操作可能」と誤報 | Chromium は閉じた details 内でも `getClientRects()` が箱を返す | `checkVisibility()` を正とする |
| 開閉セクションの中へ一度も入れていなかった | `<summary>` が操作対象に入っていなかった(被覆の欠落) | `summary` を action に追加 |
| `boost_starting` の busy が 15 秒を超えた(3 件) | **製品が宣言している上限より短いしきい値**で測っていた(lane settle は 20 秒 = S66-6) | しきい値を製品の上限 + 余裕(既定 25 秒)にし、根拠をコメントに書いた。Commercial は 70 秒以上へ上げる |
| 経路 replay が別状態に着いた | soft reset で設定を書き戻しても renderer の cache が古いまま(確認ダイアログの有無は状態キーに出ない) | 設定を書き戻したら必ず再読込・再起動へ escalate する |

### 9.3 まだ届いていない範囲

ネイティブメニュー(「…」・ペインメニュー)は Playwright で操作できない。OS ダイアログ、グローバル
ホットキーの捕捉、購入・決済導線、秘密入力、別ウィンドウ、Commercial edition、キーボードのみの到達、
ウィンドウ幅・ズームの変更は対象外。`--boost` でも `boost_active` には届かない(stub は到達性 probe だけで、
議事録 lane の LLM を持たないため縮退で止まる)。

