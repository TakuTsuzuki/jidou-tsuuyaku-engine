# V1 初回 remote final 消失の限定診断

2026-09-10、meeting-idle-stop。合成 E2E のログだけを読み、私有音声・外部 API・全体 E2E 再実行は使用していない。

## 証拠

- `/tmp/idle-native-audio.log`: V1 の en final のみ不達。後続の同じ en (V5)、同時発話、speaking 中、zh は成功。
- `/tmp/idle-native-audio-dev.log`: V1 は remote Whisper 推論まで到達 (1,078 ms、120,540 bytes)。対応する Listen final の行はない。
- `scripts/e2e/reports/transcript-audit.json`: 最初の journal から +295 ms で listening=true、+6,866 ms でモデル ready、+17,171 ms で STT ready、その 9 ms 後に再び ready=false、+18,185 ms で再 ready。後続で採用された remote final は generation 3。
- `scripts/e2e/run.ts` は listen-start 応答後に直ちに V1 を投入する。`debugServer.ts` の finalize=1 は flush API ではなく、末尾に 1 秒の無音を追加する。STT ready 前の PCM は Listen の journal に保持される。

## 原因と再現

`bootWhisperModel.onReady` は listening && !sttReady で `retrySttManually(true)` を呼ぶ。初回サーバー起動が未完了だと、初回 remote generation 1 と retry generation 2 が重なる。generation 2 が ready となり journal の V1 を受け取った後、generation 1 の起動は旧世代として close/throw する。旧 `startInitialRemoteSession.catch` は世代を確認せず ready=false と 1 秒後の retry を公開する。generation 3 の開始が V1 推論完了より先なら、generation 2 の final は正しく機能しているイベント世代 guard によって棄却される。

`tests/startWithoutTranslation.test.ts` の新しい remote テストは初回 provider.start のみを保留し、手動 retry 成功後に解放する。未修正では ready=false、不要な 3 回目 start、現 session の final 消失をすべて観測した。これは native trace と整合する。native ログには全 start generation の直接計測がないため、個々の世代への割当はこの反例と時系列からの推論である。

my レーンにも同型の初回 catch がある。初回起動を保留したまま言語変更で後続 session を作り、初回起動を解放すると、その catch が新しい mySession を null にして次 PCM が届かないことを再現した。

初回開始/catch とモデル ready の接続は今回の停止変更より前の HEAD にも存在する。今回の停止処理は V1 前に実行されず、E2E の開始口は Coordinator を経由しない Listen.start である。

## 最小修正

`startInitialRemoteSession` / `startInitialMySession` で、開始関数が同期的に採番した generation を await 前に捕捉する。旧世代の catch は現 session/ready/retry を変更しない。remote の成功公開も同じ条件で保護する。停止処理、VAD/flush、閾値、E2E 待機条件は変更しない。

2 テスト RED → 関連 5 ファイル 77 テスト PASS。typecheck / scoped diff --check PASS。
ログ: `/tmp/idle-stale-start-red.log`, `/tmp/idle-stale-start-green.log`, `/tmp/idle-stale-start-typecheck.log`。
実 native V1 の修正後確認は root の統合 E2E が担当する。
