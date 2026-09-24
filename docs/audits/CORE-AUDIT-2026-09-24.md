---
id: engine/core-audit-2026-09-24
type: review
status: active
tags: [audio, stt, translate, consecutive, simul, minutes]
updated: 2026-09-24
---
# コア機能の全体監査(2026-09-24)

役割: 音声経路とコア機能(聞く・逐次通訳・同時通訳・仮想マイク経路・言語・議事録)の全体監査の記録。
進め方は、要件の列挙→要件を証明するテストの設計→テストを1本ずつ書く→落ちたものを直す、の順。
更新条件: 本書の「残る項目」を閉じたとき、または実機 E2E を実施したとき。挙動の正は [SPECS](../SPECS.md) の各行の追補、
事故の型は [ANTIPATTERNS](../ANTIPATTERNS.md) AP-115/AP-116 を正とする(本書へ仕様を複製しない)。

## ① 結論

**単体テストの層では、音声経路のコア保証を通るところまで直した。実機 E2E は未実施(音声経路を触るため利用者の承認待ち)。**

- 監査は2系統で行った。Claude がコード監査・要件の対応表・修正を担い、Astra(Codex gpt-6-astra)が聞く経路・話す経路の独立監査と、修正後の敵対的検証を担った。
- 利用者に影響する欠陥は **P1 相当が8件、P2 相当が15件以上**だった。すべてテストを先に書き、変異注入で検出できることを確かめてから直した。
  - P1 相当の例: 言語切替で話していた発話を失う、既定入力の復元失敗を Local と偽る、同時通訳のマイク取り込みを失っても live が残る。
  - ほかに、長い発話の訳の途中を黙って捨てる、Boost 開始時に最大30秒相手の音声を取り込まない。
- 設計パターンの崩れも直した。
  - STT セッションの交換が5通り、通訳の終端が経路ごとに別、障害停止が OFF と別経路になっていた。いずれも1手順・1経路へ寄せた。
  - Whisper と cloud STT の残骸(型・IPC・UI・通知・状態の理由・テストの fixture)を撤去した。
- 文書の矛盾を一掃した(Whisper 撤去・8言語・DEC-45・経路調停器を全オーナーへ反映、SPECS の追補、AP-115/AP-116)。
- オーナーの裁定が要る事項が5件、先送りした項目が10件ほど残る(④)。

## ② 重要な所見と処置

### 聞く経路(L)

| ID | 重大度 | 所見 | 処置(commit) |
|---|---|---|---|
| L-A2 | P1 | 言語切替で、STT へ投入済みの未確定音声が消える(世代を flush より先に進め、再投入しない) | STT 交換を1手順に統合(`f5ecd31`)。S11-7 追補 |
| L-A1 | P2 | 会議中の「新しいノート」で旧セッションの遅着 final が新ノートへ入る | 同上 |
| L-A6 | P2 | provider 変更の再起動中に停止すると、停止後に remote STT が復活する | 同上(run 世代で採用を拒否) |
| L-A3 | P2 | 再開→再停止で、古い議事録生成が新しい結果を上書きする | ノート単位の生成世代(`997253c`) |
| L-A4 | P2 | 日英並走で、カタカナだけの真正発話が両言語から消える | 並走裁定の修正(`997253c`) |
| L-A5 | P2 | JSONL を保存できなくても停止結果が complete | 未保存行を終了結果へ(`997253c`) |
| L5 | P2 | journal 溢れの欠落通知が汎用の「マイク」通知へ畳まれ意味を失う(否定テストも空振り) | 専用 messageId(`077e923`) |
| L13 | P2 | 会議中の「新しいノート」で旧ノートを固定の complete で保存 | 停止と同じ事実から終了結果を決める(`e370101`) |
| L2 | P1 | Boost を選んで開始すると、settle(最大30秒)を待ってから tap を起動し、その間の相手ch音声を取り込まない(CORE-2) | settle を tap 起動後に待つ(`ea42e20`) |
| D-10 | P1 | listen 側の保険ウォッチドッグが30秒固定で、30秒を超える逐次通訳の訳を切る(2026-08-07 事故の再発) | speak の期限まで発火しない(前半 commit)。S7-8 追補 |

### 逐次通訳(C)・同時通訳(S)・仮想マイク経路(R)

| ID | 重大度 | 所見 | 処置 |
|---|---|---|---|
| S-A2 | P1 | Local 化の停止境界が既定入力の復元失敗を捨て、Local を偽る(R25-4) | 復元失敗を返す(`4da447c`/`25ecee4`) |
| S-A3 | P1 | 同時通訳のマイク取り込みの再起動が枯渇しても live が残る(相手に無音・生声も届かない) | 経路喪失と同じ共通停止へ(`4da447c`) |
| S-A4 | P1 | 再生の準備中(書き込み診断の待ち)の graceful end で、受け取り済みの訳音声を捨てる | 準備中を保つ(`4da447c`) |
| S-A5 | P2 | 古い開始の後始末の OFF が、新しい開始の ON を取り消す | 失効した継続は経路を触らない(`4da447c`) |
| S-A6 | P3 | Boost の逐次通訳(音声→音声)で拒否文も送話する | 送話しない(`aa8db02`) |
| C2/C9 | P1 | 保留上限30秒(リングと合わせて約60秒)で、長い発話の訳の途中を黙って捨て、記録は「完了」 | 上限を録音上限×1.5、背圧の事実を完了で上書きしない(`1ec2f74`) |
| C3 | P2 | Realtime の error で原文ごと記録0件。空応答は原文を訳の欄へ入れて記録 | 原文を再試行できる失敗として残す(`137efc1`) |
| C7 | P2 | 仮想マイク無し・WAV 解析不能・no-route でも本文に「未送出」の注記が付かない | 再生側の送出失敗を drained で上書きしない(`137efc1`) |
| S3 | P1 | 障害停止(経路喪失・入力喪失・再接続枯渇)が relay を同時通訳の lane(課金)に固定したまま残す | 利用者の OFF と同じ停止経路(`d358006`) |
| S3 | P2 | 言語切替の途中で OFF にしても、切替の完了で live を立て直しうる(`clearResumeAuthorization` が空関数) | 意図の世代で再開を守る(`d358006`) |
| G-2 | P3 | 長押しの押し方と経路異常の通知抑制が、発話・異常をまたいで残る | 1発話・1異常ごとに戻す(`1dde84e`) |
| D-9 | P2 | 同時通訳のマイク解決が、取り込み側の除外デバイスと通訳用実マイクを使わない | 同じ入力で解決(`b44f9cb`) |

### 議事録(M)・言語(G)・設計の一貫性(D/E)

| ID | 重大度 | 所見 | 処置 |
|---|---|---|---|
| M2 | P2 | cloud の停止後議事録に全体期限が無い(BYOK の SDK 既定は600秒×再試行2回) | 区切り数に比例する期限(`3b55740`) |
| D-6 | P1(方針違反) | 議事録の cloud model が edition で違う(CORE-1・料金 policy 違反) | 1つの値へ(`15df289`) |
| D-4 | P2 | 同時通訳の可否をヘッダーとメニューが別々に導く(CORE-7) | 同じ selector(`54f6a37`) |
| E-1/E-2 | P3 | Whisper・cloud STT の残骸が IPC・UI・型・listen に約200行 | 撤去(前半 commit、`4105af4`、`1f0f848`) |
| X-1 | P2(衛生) | tests/scripts/experimental が型検査の対象外で、fake が本番の型契約から外れていた(221件) | 対象へ入れて0件に(`7512d14`/`7463b8a`) |
| — | P2 | E2E の事前確認が製品経路外の Whisper モデルを必須にしていた(まっさらな端末で必ず止まる) | Apple Speech の言語資産の確認へ(`b543c16`) |

### 仕様と逆・空振り・撤去済みを検査していたテスト

直したもの(いずれも修正を戻すと落ちることを確かめた):
- **仕様と逆**:
  - Boost の導出・property テストが「STT も cloud なら ready」を注入していた(A1、`5a36c41`)
  - STT モックが言語を検査せず `'auto'`・選べない言語を期待値にしていた(A3、`eaae4ac`)
  - 保留上限を固定するテストがあった(C2 で改訂)
- **空振り**:
  - audioRoute ghost の T37(既定出力を変えない)と T29(再適用の予算=実は0)(`63c29f8`)
  - listenGate の半角括弧、自前 `<button>`、`join('')`、テスト名の前半未検査(`4c87db2`)
  - relay を Listen へ戻すと名乗るテスト(`843e840`)
- **撤去済みの経路**:
  - `stt_forced_local` の表示とそれを作る死んだ結線
  - シナリオの FakeListen の旧 STT 再起動モデル
  - Whisper への退避判断
  - Whisper 固有の SPECS 行への印の付け漏れ
  - 存在しないモジュールの mock(`1f0f848`)

## ③ 検証

- 要件: 39件(L1–L17 / C1–C10 / S1–S5 / R1–R4 / G1 / M1–M2)。一覧と対応表の全文は [付録](CORE-AUDIT-2026-09-24-REQUIREMENTS.md)(監査開始時点のスナップショット)。
  - 正本(REQUIREMENTS/PRINCIPLES/SPECS)を検証用に言い換えた。
  - 要件ごとに「理想のテスト→既存テスト→判定→追加テスト案→優先度」を対応表に落とした。
  - 監査開始時点の判定: カバー済み6、一部カバー31、カバーなし2。
- 本監査で追加・改訂した主なテスト:
  - 新規ファイル: `listenSttSwap`、`speakTermination`、`boost/authorityLossEntry`
  - 追加・改訂したケース: `listenGate`(D-10/L5)、`speakPlayback`(C2)、`speakDelivery`(C7/C9)、`speakRecovery`(C7)、`recordingOptIn`(L13)、`listenThread`(L13)、`minutesDeadline`(M2)、`speakLanguageSwitch`(S3)、`meetingProcessingMode`(S3)、`startWithoutTranslation`(L2)、`publicStatusNotice`(L5)、`audioRouteGhost`(T29/T37)
- 変異注入: 各修正を戻す・弱めると対応テストが落ちることを確かめた。
  - C2/C9 は3箇所、C3/C7 は3箇所、L13 は2箇所、M2 は2箇所、S3 は3箇所、L2 は1箇所。
  - 冗長な検査は1つに絞った(S3 の swap 時点の検査)。
- 全体: 結果は [RUNLOG-TYPECHECK-TESTS-2026-09-24](../runlogs/RUNLOG-TYPECHECK-TESTS-2026-09-24.md) の完了節を正とする。
  - `npm test`: 全件通過(負荷下の既知の時間依存 flake は個別再実行で通過)。
  - `npm run typecheck`(tests/scripts/experimental を含む): 0件。
  - `npm run check:docs`: OK。
  - `npm run check:state-machines`: 13件通過、design-check はエラー0件。
  - `npm run build`(Personal)と Commercial の electron-vite build: どちらも成功。
- コードで確かめたこと: Boost の調停は provider の切替(議事録 LLM の張り直しを含む)を待ってから session を開始する(`reconciler.ts` の `apply_provider`→`start_session`)。Commercial でも session ready の時点で議事録 lane は cloud で、開始直後に議事録だけの縮退表示が出ることはない(A1 の fixture 修正で浮かんだ疑い)。
- 実機で確かめたこと:
  - E2E 事前確認の Apple Speech 資産(en/zh/ja)が、この端末で installed であること(`requireAppleSpeech`)。
  - 音声経路の E2E は未実施。

## ④ 残る項目と不明点

### 実機 E2E(利用者の承認後に実施)
次は既定入力の切替と音声再生を伴うので未実施。単体テストでは「直った」と主張しない(AGENTS 完了の定義2):
- `npm run test:e2e`(V1/V2/V5/V8/V11)
- `test:e2e:consecutive`
- `test:e2e:mic`
- 同時通訳ガード
- 確かめるべき点:
  - 30秒超の逐次通訳の訳が最後まで相手に届く(C2/C9/D-10)
  - 言語切替・新しいノートの境界の発話が欠けない(L-A1/L-A2/L13)
  - Boost 開始直後の相手音声が journal に入る(L2)
  - 同時通訳の障害停止で既定入力が戻り relay が Listen へ戻る(S3/S-A3)

### オーナーの裁定が要る事項
1. **S-A1**: 逐次通訳は経路の ON に失敗しても録音を続け(生声が会議へ届く、通知あり)、同時通訳は同条件で開始しない。R6「生声は届かない」との関係と、通知文「通訳を開始できません」が実挙動(続行)と逆である点(C1)。
2. **D-6 の Personal 側**: 議事録の cloud model を Personal でも Terra(料金 policy の baseline)へ揃えた。Personal の品質・費用の受け止め。
3. **R28-3 と S73-6**: カレンダー連携の既定値の食い違い。
4. **S70-1**: 「3〜7日」と `payersWeekly` の食い違い。
5. **transcriptTimeline:51 と S1-13(v2)①**: 後から確定した行が既存の確定行の上に入ることの可否(L8)。listenThread:947(bleed の途中状態、L12)も同様。

### 先送りした項目(理由)
- **E-3 旧購入フロー**: 金銭に隣接し、CI と SPECS S38-4/S38-5/S38-9/S39-7/S11-13 が参照する。撤去は課金の文脈で別途。
- **relay の sttProvider と `boostSttLanes` の cloud 分岐(A2)**: 8言語では到達しない。ただし relay 契約・課金に隣接する。
  - 撤去すれば `boostSttPolicy.test`・`appleOnlyPolicy.test` の cloud 期待値も消せる。
- **`ListenLang` の `'auto'`**: 型が `'auto'` を受け付け、`listen.ts` に分岐が残る。
  - 認識の入口で拒否されるので無害。ただし `'auto'` は保存済みの履歴の発話言語(`segment.lang`)にも現れうるため、型から外すと古い会議記録の読込が壊れる。撤去は履歴の移行(読込時に正規化)と組で行う(`ListenLang` の利用10ファイル)。
- **S-A7**: 入力を選び直した後のクラッシュ復元が旧マイクへ戻る。Swift helper の変更が要る(P3)。
- **L-A7**: 停止後の tap stdout 残渣が次 run へ入る(停止→即再開、パイプ容量以下、P3)。
- **設計の重複**: D-1/D-2/D-3/D-5/D-7/D-8/D-11/D-12。
  - 例: 言語表の5系統、処理モードの正本が2つ、言語名での分岐。
- **god object の抽出(G-1〜G-5)とパターン統一(P-*)**: 例として、speak の `setState` 42箇所を遷移表にする、自由文の `announceMessage` を型付き通知にする。
- **L-1(main→renderer の課金型 import 3件)**: 型の移設は課金に隣接するので先送り。`tests/layerBoundaries.test.ts` が3件を許可一覧に固定し、増えたら落とす(L-2 の shared→main は解消、`3396f59`)。
- **L-5(IPC の直接送信)**: 静的ガードをすり抜ける直接送信3件は、いずれも安全と確認した(`withUsableWindow` の内側、UI 検証実行だけの IPC ハンドラ内の同期応答)。ガードは広げていない。
- **E-4/L-7(Cartesia TTS)**: 開発者が環境変数 `CARTESIA_API_KEY` を置いたときだけ、同時通訳の simul 経路で使われる。キーを credentials を迂回して読んでいる。撤去は外部送信先の選択という製品判断を伴うので、オーナー判断へ回す。
- **vmic-bench**: 出力の外部観測に whisper.cpp を測定器として使うため、Whisper を取得しない端末では動かない。
- **旧 E2E 記録スクリプト**: `language-v2-le2e05-16`・`recorded-meeting-performance` などが Whisper モデルを参照したまま。
