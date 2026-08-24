# T102: 会議中チャージによるクラウド復帰(quota_exhausted からの自動再試行)

**発行**: PM(Claude) 2026-08-20 / **engine実装**: 完了 / **製品受入**: blocked

> **2026-08-20 契約監査による訂正**: engineのS39-6機構は実装済みだが、当初前提だった
> 「pack購入で回復可能な全残高不足をserverが402 `insufficient_balance`で返す」は現行server v0.2と
> 一致しない。grantなし/全lot失効は403 `not_entitled`となり、engineがterminal停止する。
> root OpenAPI v0.3とserver T-68で意味を統一し、consumer contractを通すまで、本タスクを
> 製品完成として受け入れてはならない。

## 0. なぜやるか(CORE-0b)

ユーザー決定(2026-08-20): 会議中に残高が尽きても、その場でpackをチャージすれば
**同じ会議内で**クラウド処理へ復帰できるようにする。

- server設計(v4.1)では会議中チャージは前提のシナリオ: RB-4(残高低下→通知→ワンタップ購入)、
  D72(未収は次回チャージで相殺)。売るのは「途中リチャージできるプリペイド」であり、
  復帰しないのは設計意図に対する実装の欠落。
- 現状のengine実装は `quota_exhausted` を受けると RelayClient を止めて**再試行しない**
  (coordinator.ts の quota_exhausted 分岐。接続断系 `retry_session` だけが指数バックオフを持つ)。
  そのため会議中にチャージしても復帰は次セッションから。
- 一方、**復帰の受け皿は実装済み**: relay logical session の再接続 ready で Listen STT を
  relayへ会議中復帰させる経路(S39-4、listen.ts の onRelayRecovered 系)。
  本タスクは「枯渇を打ち止めにせず、この既存経路へ合流させる」だけの小改修。
- v1は `G=0`(graceなし=DEC-14)なので、v1での完成形は
  「枯渇で一度whisperへ落ちる → チャージ → 自動でクラウドへ戻る」。
  graceによる「落ちずに延長」はserver v2+(D71)に同期し、本タスクはgraceの有無に依存しない。

## 1. 対象ファイル

| 種別 | パス |
|---|---|
| 変更 | `src/main/commercial/relay/coordinator.ts`(quota_exhausted 分岐→枯渇用の遅い再試行へ) |
| 変更 | `src/main/commercial/relay/protocol.ts`(再試行裁定の純関数。既存 `decideRelaySessionEnded` / `reduceRelayAvailability` の意味は変えない) |
| 変更(最小) | `src/main/listen.ts`(既存 ready→復帰経路を再利用。復帰メッセージの文言分岐のみ許可) |
| テスト | `tests/relay.test.ts`(追加。既存ケースの書き換えは齟齬報告の上で) |
| 文書 | `docs/SPECS.md` に S39-6 行を追加(§4のドラフトをそのまま使う)、`docs/TASKS.md` 状態更新 |

## 2. 仕様ID / 関連要求

新規 **S39-6**(着手時に SPECS §S39 へ追加。ドラフト=§4が正)。
関連: S39-4(S32型フェイルオープン=復帰経路の正本)/ S39-1(1 meeting=1 logical session)/
R25(クラウド主経路+whisper縮退)/ HANDOVER §0.7 engine側要求2(v1枯渇体験)。

## 3. 関連CORE / 関連AP

- **CORE-6**: 会議体験優先。復帰は自動・無操作。通知は「縮退時1回+復帰時1回」のみで、
  バックオフ毎の失敗を画面に流さない。
- **CORE-1 / RB-10**: 再試行はタイマー+非同期HTTPのみ。whisper縮退レーン・音声転送ホットパスに
  同期処理を足さない。
- **CORE-2**: AudioJournal保持と復帰後の追い付きはS39-4のまま。capture層に触れない。
- **CORE-5(v2/T104追補)**: 復帰session producerはcontroller lock下のcurrent
  `cloudAttempt={activeEpoch,catalog:{catalogRevision,catalogManifestSha256},pair,mode,path,directionalCapabilityIds}`だけを不可分に取得する。nullならPOST 0。
  authorization barrier前はold attempt、後はnew attemptで、別stateからpairを再合成しない。非既定ペア(zh含む)を最低1件。
  HTTPへ送るのは`cloudAttempt.catalog.catalogRevision`だけで、SHAはlocal immutable artifact検証に使う。current profile/catalogから
  revisionを再合成しない。
- **AP(R10 戻れない経路)**: ①チャージせず会議終了→次会議は正常、②会議終了時に
  再試行タイマーを必ず停止(`clearSessionRetry` と同型)、③quota以外の理由(forbidden/frozen)を
  誤って再試行ループに入れない — の3経路を必ずテストで塞ぐ。

## 4. 仕様ドラフト(S39-6)

> **会議中チャージ復帰**: `quota_exhausted`(WSイベント/`session_ended(quota_exhausted)`/
> セッション作成時の`insufficient_balance`)で縮退した後も、meetingが生きている限り
> logical sessionの再作成を**遅いバックオフ(初回30秒→上限120秒・無期限)**で試行し続ける。
> サーバが残高復活(pack購入=RB-4)後にセッション作成を受理したら、既存のready→復帰経路
> (S39-4)でListen STTをrelayへ**会議中復帰**し、逐次通訳も次の発話からクラウドへ戻る。
> **同時通訳は自動再開しない**(S39-4の「停止してidle」を維持。再開はユーザーの明示トグル)。
> 通知は縮退時(既存文言)と復帰時(「クラウド処理に復帰しました。次の発話からクラウドで処理します。」)の
> 各1回のみ。`forbidden`/`frozen`/契約上retry不可の4403は従来どおり停止(再試行対象にしない)。
> availability reducerの意味は不変(`available=false, reason='quota_exhausted'`のまま試行し、
> readyで回復)。

実装ノート:

- 既存 `scheduleSessionRetry`(1s→30s上限)をそのまま流用せず、**枯渇専用のcadence
  (30s→120s上限)**にする理由(CORE-0b): 接続断は「すぐ直る」想定が正だが、枯渇の律速は
  人間の購入操作(数十秒〜数分)。1秒起点は課金APIへの無意味な402連打になる。
- 再試行の失敗は `insufficient_balance` が続くだけなので静かに継続。`httpReason` の
  既存写像(`quota_exhausted`/`insufficient_balance`→'quota_exhausted')を変えない。
- server側の変更は**必要**。前提監査で、grantなし/全lot失効が403 `not_entitled`となる齟齬を
  確認した。正本はroot OpenAPI v0.3: pack購入で回復可能なv1残高状態(未購入、全失効、0、
  正残高だが最小確保未満)はすべて402 `insufficient_balance`、403 `not_entitled`は購入で回復
  しない資格不備だけに予約する。server T-68完了まではengine側のreason写像を緩めて回避しない。

## 5. 受け入れ条件

1. `npm test` / `npm run typecheck` 緑。新規テストは**先に**書く(TDD):
   - quota_exhausted後、タイマー経過で`replaceSession`が再試行される
   - 再試行成功→ready→availability回復→Listen STT復帰フックが発火する(復帰通知1回)
   - 402が続く間、通知が増えない(縮退通知は最初の1回のみ)
   - meeting終了で再試行タイマーが止まる(リーク・次会議への持ち越しなし)
   - forbidden/frozen/4403(retry不可reason)は再試行しない
   - 非既定ペア(zh含む)の`cloudAttempt`全tupleを維持し、null/barrier前old/barrier後newを取り違えない。attempt catalog=A中に
     profile/current catalog=Bへ更新しても初回/通常/credited wake/30〜120秒retry POSTはA revisionを送り、barrier後だけBへ切り替える
2. 音声経路に触れるため、ユニットだけで「直った」と主張しない:
   PM受入=WS断/402注入E2E(S39-4のPM受入枠を拡張)。staging実測=pack購入→
   30〜150秒以内にクラウド復帰(バックオフ上限120秒+セッション確立)。
3. `docs/SPECS.md` S39-6行の追加、`docs/TASKS.md` の状態更新、`npm run check:docs` 緑。
   実装中に事故を踏んだら ANTIPATTERNS に1件足す。
4. **provider/consumer contract gate**: server T-68で、未購入・全lot失効・残高0・最小確保未満が
   すべて402 `insufficient_balance`、凍結/購入で回復不能な資格不備だけが403であることを固定し、
   engine consumer contractを通す。これが緑になるまでPM受入へ進めない。
5. **ready barrier**: 購入status=`credited`や`POST /api/sessions` 201だけでクラウド復帰を表示しない。
   current generationのWS `ready`後だけS39-4へ合流する(S39-7/T103)。

## 6. スコープ外(将来・他リポジトリ)

- **grace(D71)による「落ちない延長」**: server v2+。T-68はv1残高reasonと購入attempt契約だけを
  扱い、graceは変更しない。grace導入後も本タスクの
  再試行機構はそのまま「grace内にチャージが間に合わなかった場合」の回復役として残る。
- 自動チャージ(P4オプション)。購入フローUIの完成はT103の責務とし、T98のURL-only導線を
  完成形として扱わない。
