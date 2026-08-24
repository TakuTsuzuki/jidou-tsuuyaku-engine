# T50: AudioJournal+ChannelIngest+AsyncRecorder+復帰追い付き

対象仕様: **S1-12 / S6-10改 / S7-8v2** / 設計: docs/DESIGN-AUDIO-ENGINE-V4.md §5.1 / 前提: T48・T49完了

## 背景

現行はタップ→ `listen.pushAudio` → `this.session?.sendAudio(...)` の直結で、
(a) STTセッションがnull(再起動中・エラー後)の間のフレームは**無警告で全損**
(b) 復帰リトライは60秒に3回で打ち切られ、以後**相手chは永久死**
(c) `recorder.push` が `writeSync`(同期I/O)でSTT投入より前に走る。
「キャプチャ層は神聖」原則(AGENTS.md不変条件)に従い、キャプチャ〜STT間をロスレス化する。

## 実装内容

### 1. `src/shared/audioJournal.ts`(新設・純ロジック)

固定長リングのseq演算のみを持つ(Bufferを持たない計算部分を分離してテスト):

```ts
export interface JournalRange { firstSeq: number; nextSeq: number } // 保持範囲
export function appendSeq(range: JournalRange, capacityFrames: number):
  { range: JournalRange; evicted: boolean }
export function missingFrames(range: JournalRange, consumerSeq: number): number
  // consumerが遅すぎて追い付けない欠落数(0なら追い付き可能)
```

### 2. `src/main/audio/journal.ts`(新設)

```ts
export class AudioJournal {
  constructor(opts: { capacityMs: number; frameMs: number }) // 既定 120_000 / 50
  push(frame: Buffer): number            // 無条件で記録しseqを返す(検閲なし)
  read(fromSeq: number): { frames: Buffer[]; nextSeq: number; dropped: number }
  get range(): JournalRange
}
```

### 3. `src/main/audio/ingest.ts`(新設)

```ts
export class ChannelIngest {
  constructor(readonly channel: 'remote' | 'me', journal: AudioJournal)
  push(frame: Buffer): void   // journal.push + カウンタ + 購読者へ通知
  counters(): { ingestFrames: number; journalDropped: number }
  onFrame(cb: () => void): void  // consumer起床用(フレーム内容は渡さない)
}
```

- `src/main/index.ts` の配線変更: タップ受信 → `remoteIngest.push(pcm)`、
  マイクIPC → `meIngest.push(pcm)`(speak.pushAudioへの分岐は現行のまま維持)。
  recorder への受け渡しは ingest の後段(§5)へ移す

### 4. listen.ts のSTT投入をjournal consumer化

- 相手ch/自分chそれぞれに消費位置 `consumedSeq` を持ち、
  `onFrame` 起床ごとに `journal.read(consumedSeq)` → `session.sendAudio` へ順次投入
- **セッションがnullの間は投入せず、journalに溜まる**。セッション復帰時に
  `read(consumedSeq)` が溜まった分をまとめて返し追い付く(VADは因果的なのでそのまま流してよい)
- `read().dropped > 0`(journal溢れ=容量120s超の障害)のときは
  「約◯秒分の会議音声を取りこぼしました」を一度だけ通知し、consumedSeqを先頭へ進める
- **復帰リトライの無期限化(S7-8v2)**: `takeRetrySlot` の「3回/60sで打ち切り」を廃止し、
  指数バックオフ(1s→2s→…→上限30s)で無期限に再試行。60秒に3回を超える連続失敗が
  続いている間は現行の枯渇通知文を一度だけ出す(**試行は止めない**)。
  `notifyRetryExhausted` の「Listenを停止→再開してください」文言は削除

### 5. AsyncRecorder(S6-10改)

- `src/main/pipeline/capture/recorder.ts` の `writeSync` をメモリキュー+
  `fs/promises` の直列flushへ置換(新規 `src/main/audio/asyncRecorder.ts` に置き、
  recorder.tsの純関数 `shouldPatchHeader`/`selectPrunable` 等は流用)。
  书き込み失敗はカウントして一度だけ通知(現行踏襲)。close時はキューを必ずflush
- 配線: `remoteIngest` の後段で `asyncRecorder.push(frame)`(STT投入をブロックしない)

## 受け入れ条件

- **新規** `tests/audioJournal.test.ts`(describe: S1-12): リング演算(appendSeq/missingFrames/
  read境界)、溢れ時のdropped計上、consumer追い付き
- `tests/listenGate.test.ts` 改: リトライ無期限化(4回目以降も試行が続く/通知は一度だけ)
- `tests/recorder.test.ts` 改: 非同期flush後にヘッダ・データが正しい(既存アサーション維持)
- `npm test` / `npm run typecheck` 緑
- `npm run test:e2e` 緑(V1/V2/V5)— 特にV5(強制エラー後の復帰)がjournal追い付きの回帰ガード
- `npm run test:e2e:soak` 緑(V10)

## 制約

- **journalのpushに条件分岐を書かない**(フェーズ・セッション状態での破棄は禁止。
  AGENTS.md不変条件「キャプチャ層は神聖」)
- 容量・フレーム長は `config.journal = { capacityMs: 120_000 }` に集約
- mainスレッドで同期I/Oを行わない
