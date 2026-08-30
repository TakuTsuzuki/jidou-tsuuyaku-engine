# T131 — STT再試行予算の恒久枯渇とtap再起動嵐後の恒久沈黙の解消(J-1, J-2)

## 背景(監査所見)

**J-1**: `src/main/listen.ts` の remote STT 再試行予算(`STT_RETRY_DELAYS_MS`、5枠)が
「連続失敗」でなく**会議累計**で消費される。`attemptScheduledRemoteRetry` の成功パス
(listen.ts:1349-1367)は `remoteRetryExhausted=false` にするが `remoteRetryAttempts` を
0に戻さない(リセットは初回起動成功 :1297 と言語切替 :1276 のみ)。長時間会議×断続障害が
累計6回で相手ch書き起こしが**会議を止めるまで恒久停止**する。`retrySttManually` は
whisperモデルDL完了フック(index.ts:451)からしか呼ばれず、ユーザー導線が無い。

**J-2**: `src/main/pipeline/capture/systemTap.ts:148-158` は1分間に
`TAP_MAX_RESTARTS_PER_MINUTE`(6)回を超えるexitで `reportError` 1回→**以後再起動を永久放棄**。
既定出力デバイス変更の exit 3(BTフラッピングで頻発)も同カウント。死んだタップはフレームを
送らないため、無音窓修復(listen.ts:1102-1122)はフレーム到着駆動で発火せず、UIは健全表示のまま
相手chが全滅する。

## 対象ファイル(これ以外の変更禁止)

- `src/main/listen.ts`
- `src/main/pipeline/capture/systemTap.ts`
- `src/main/config.ts`(閾値・間隔の定数を置く場合)
- `tests/listenGate.test.ts` ほか既存テストの拡張、必要なら新規テスト

## 関連CORE / AP / 仕様

- CORE-2(キャプチャ層は神聖: タップ復活は取込口の生存に直結)
- R10(戻れない経路の禁止)、R25(STT縮退)
- S6-9改2(タップ自動再起動)、LF-14(再試行打ち切りの原意=「初回起動失敗の無限連打防止」)
- AP-33系の教訓: 状態リセット表の片側だけ直さない(CORE-0)

## 実装要求(最小形。UI追加はしない)

1. **J-1**: STTセッション確立成功(scheduled retryの成功+通常の `startRemoteSession` 成功)で
   `remoteRetryAttempts=0` に戻す=予算を「連続失敗5回」の意味に正す。
2. **J-1**: 予算枯渇後も dead-end にしない。低頻度の背景再試行(60秒間隔、上限なし・有界負荷)へ
   移行し、成功したら通常状態へ復帰する。既存の枯渇メッセージは「自動で再試行を続けます」旨に
   合わせて更新してよい(文言は既存トーンに合わせる)。
3. **J-2**: 嵐打ち切りを「永久停止」から「低頻度再起動」へ変える。1分6回超過後は
   30秒間隔のbackoff再起動へ移行し、安定稼働(例: 60秒生存)で通常カウントへ復帰する。
   通知は状態遷移時のみ(嵐突入時1回、復帰時1回)でスパムしない。
4. exit 3(デバイス変更追従)を嵐カウントから分離するかは実装判断に委ねるが、
   分離しない場合はbackoff移行だけで沈黙死が防げることをテストで示すこと。

## 受け入れ条件(TDD: テストを先に書く)

1. unit: セッション成功→失敗を交互に6回以上繰り返しても再試行が継続し、書き起こしが復帰する
   (現行コードでは失敗するテストを先に書き、修正で緑にする)
2. unit: 枯渇後60秒cadenceの再試行がスケジュールされ、成功で通常状態へ戻る
3. unit: tap exitを1分間に7回発生させても、その後の再起動が(backoff間隔で)継続する
4. 既存の `tests/listenGate.test.ts` 等が全緑のまま
5. `npm run typecheck` / `npm test` 全緑(worktree既知環境失敗3件を除く)
6. 非既定言語ペア(zh含む)のテストを最低1件含める(CORE-5)
7. コミットは対象ファイルのみ明示add。push禁止。docs変更禁止
