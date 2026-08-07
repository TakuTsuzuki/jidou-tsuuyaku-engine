# T51: remoteIngestPaused撤廃+TTSエコーガード+per-chマージ分離

対象仕様: **S4-2v3 / R21** / 設計: docs/DESIGN-AUDIO-ENGINE-V4.md §5.2 / 前提: T50完了

## 背景

`speaking` フェーズ中、相手ch音声は `remoteIngestPaused`(micRouting.ts)により
**バッファもされず完全破棄**される(最長30s+猶予5s)。この破棄の存在理由だった
「自TTSのスピーカーモニタ再生の再取込防止」は、S8-4改2でモニタ再生が廃止され
TTSがBH16直結になった時点で消滅している。R21(b)「AI音声送出中も相手の声は記録され続ける」
に真っ向から違反するため撤廃し、保険として意味層のエコーガードへ置き換える。

また `lastFinalSegment` が相手/meで1本共有されており、間にmeのfinalが挟まると
相手セグメントのマージ判定(R17)が汚染される。

## 実装内容

### 1. remoteIngestPaused撤廃

- `src/shared/micRouting.ts`: `remoteIngestPaused` を削除
- `src/main/listen.ts`: `pushAudio` のフェーズゲート(早期return)を削除。
  相手chの `forceResumeStalePause` / `remotePausedSinceMs` 系のうち
  **相手chにしか使われていない部分**を削除(自分ch側のS7-8v2ゲートは維持)
- `tests/micRouting.test.ts` / `tests/listenGate.test.ts` の S4-2 旧ケースを
  S4-2v3(「speaking中も相手chが流れ続ける」)に書き換え

### 2. TTSエコーガード(`src/shared/echoGuard.ts` 新設・純ロジック)

```ts
export interface SpokenRecord { text: string; atMs: number }
export class TtsEchoGuard {
  constructor(opts: { windowMs: number; similarity: number }) // 既定 30_000 / 0.8
  recordSpoken(text: string, atMs: number): void   // Speakが送出したAI訳文
  isEcho(finalText: string, atMs: number): boolean // 相手ch finalとの類似判定
}
```

- 類似判定は既存 `src/shared/segmentMerge.ts` の `isEchoOfRemote` が使う正規化・
  類似度関数を**共通化して流用**する(重複実装しない。必要ならsegmentMerge側から関数を輸出)
- `listen.ts` の相手ch final処理(意味層、`gateSttEvent` の後)に配線:
  `isEcho` ならfinalを破棄し、表示済みpartialがあれば `TRANSCRIPT_REMOVE`(S1-8の既存機構)
- Speak側の訳文は、`index.ts` が既に `speak` → `listen.addSpeakSegment` へ渡している
  spoken テキストを `recordSpoken` にも渡す(新チャンネル不要)

### 3. per-chマージ分離

- `listen.ts` の `lastFinalSegment` を `Map<'remote' | 'me', TranscriptSegment>` へ分離し、
  `shouldMerge` 判定を同一トラック内でのみ行う

## 受け入れ条件

- **新規** `tests/echoGuard.test.ts`(describe: S4-2v3): ①送出訳文と同文の相手finalを
  窓内で破棄 ②窓外(30s超)は破棄しない ③類似度未満の通常発話は素通り
- `tests/segmentMerge.test.ts` 拡張: per-chマージ(間にme finalが挟まっても相手の連続finalが結合される)
- `npm test` / `npm run typecheck` 緑
- `npm run test:e2e` 緑(V1/V2/V5)。V5の「speaking強制遷移→V1再実行」が
  撤廃後の回帰ガード(speaking中も相手finalが出ることはT52のV11で機械判定)

## 制約

- 破棄判定は意味層のみ(キャプチャ〜STT間に条件分岐を戻さない)
- 閾値は config へ(`config.listen.echoGuard = { windowMs, similarity }`)
