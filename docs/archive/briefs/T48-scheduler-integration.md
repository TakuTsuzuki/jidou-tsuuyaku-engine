# T48: whisper-server ch別プール+推論スケジューラのセッション組込み

対象仕様: **S1-10**(+S1-11の「partial末尾窓限定」部分)/ 設計: docs/DESIGN-AUDIO-ENGINE-V4.md §5.1

## 背景

推論ビジー中にfinalが来ると `LocalWhisperSession` は `pendingFinal=true` で戻るだけで
発話バッファをクリアしない。その間に次の発話が始まると同じバッファへ連結され、
(a) 2発話が1つのfinalに潰れる (b) `utteranceStartMs` が後の発話で上書きされ
話者分離の時刻窓(S10-3)が壊れる。また partial は400msごとに**バッファ全体**を
再推論しており長発話でO(n²)。

PMが以下を**実装済み**(テスト緑。変更しないこと):

- `src/main/pipeline/stt/serverPool.ts` — ch別プロセスプール(S1-9)
- `src/main/pipeline/stt/whisperClient.ts` — HTTP推論+死活リトライ
- `src/main/pipeline/stt/scheduler.ts` — `InferenceScheduler`(S1-10)
- `tests/inferenceScheduler.test.ts` — スケジューラ単体の受け入れテスト
- `SttSessionOptions.channel` の追加と listen.ts / speak.ts の呼び出し側配線

## 実装内容

対象ファイル: `src/main/pipeline/stt/localWhisper.ts`、`src/main/config.ts`

1. `LocalWhisperSession` の `inferBusy / pendingPartial / pendingFinal` フラグ機構を廃止し、
   `InferenceScheduler` を使う:
   - コンストラクタで `new InferenceScheduler((job) => this.runJob(job), (err) => this.session.onError(err))`
   - `finalizeUtterance()`: 発話バッファを **`InferenceJob` へスワップして即クリア**。
     ジョブに `utteranceId`(現行の `u${segSeq}` 採番を維持)・`pcm`(concat済みスナップショット)・
     `voicedSamples`・`startMs`(そのジョブの `utteranceStartMs`)・`endMs`(現在の `clockMs`)を封入し
     `scheduler.submitFinal(job)`。`voicedSamples < minUtteranceSec` のジョブは投入せず破棄(S1-7維持)
   - partialタイマー: `inSpeech` 中、スナップショット(下記の窓限定)を `scheduler.offerPartial(job)`。
     `voicedSamples < minUtteranceSec` は投入しない(現行維持)
2. `runJob(job)`: `inferWav()` → trim → `isNoiseText` 破棄 → `onEvent` 発火。
   `startMs/endMs/utteranceId` は**必ずジョブの値**を使う(セッションの現在値を参照しない)。
   非noiseのfinalを発火したら `segSeq++`(現行のID再利用セマンティクスを維持)
3. **partial窓限定**: partialジョブのPCMは末尾 `partialWindowSec`(configへ新設、既定10)秒分のみ。
   finalジョブは全量。`config.localWhisper.partialWindowSec: 10` を追加
4. `close()` で `scheduler.close()` も呼ぶ

## 受け入れ条件

- `npm test` 全緑(`inferenceScheduler.test.ts` を含む。既存テストの改変は不要のはず)
- `npm run typecheck` 緑
- `npm run test:listen` 緑(結合: partial→finalが出る)
- **新規テスト**: `tests/localWhisperSession.test.ts` を追加し、fetchをモックした
  セッションレベルで「推論応答が遅延している間に2発話ぶんの音声を送る→finalが2本、
  各finalのstartMsが各発話の開始時刻」を検証する(発話連結バグの再現→根治の赤→緑)。
  describe名に S1-10 を書く

## 制約(不変条件)

- 音声はPCM16/16kHz mono。whisperリクエストは language 必ず明示('auto'含む)
- 閾値・秒数のハードコード禁止(config.localWhisper へ)
- レイテンシ最優先: finalの推論開始を partial の完了待ち以外で遅らせない
