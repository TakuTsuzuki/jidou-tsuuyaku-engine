# T49: 適応VAD+プリロール+相手ch無音検知

対象仕様: **S1-11 / S7-17** / 設計: docs/DESIGN-AUDIO-ENGINE-V4.md §5.1 / 前提: T48完了

## 背景

現行VADは固定閾値(`speechRmsThreshold: 500`)で、閾値未満のフレームは
**発話バッファに一切積まれない**。タップ音声は無増幅なので、会議アプリの音量が低い・
相手のマイクレベルが低い・VPIOがシステム出力をダッキングしている(自分が話している間)
と、相手の発話が丸ごと無音扱いになる=「そもそも相手の内容が文字起こしされない」の主因。
また発話開始判定より前の語頭サンプルが失われる(プリロールなし)。
無音警告(SilentInputDetector)は自分ch専用で、相手chが死んでいても警告が出ない。

## 実装内容

### 1. `src/shared/vad.ts`(新設・純関数。テストの主対象)

```ts
export interface VadConfig {
  preRollMs: number        // 400
  hangoverMs: number       // 700 (現行endpointSilenceMsを移管)
  enterFloorRatio: number  // 3.0  ノイズフロア×この比で発話開始
  exitFloorRatio: number   // 1.5  発話中はこの比まで下がるまで継続(ヒステリシス)
  absMinRms: number        // 250  フロアが低すぎるときの下限クランプ
  absMaxRms: number        // 500  フロアが高すぎるときの上限クランプ(現行閾値を上限に)
  noiseFloorAlpha: number  // 0.05 非発話フレームのみEMA更新
}
export interface VadState { inSpeech: boolean; noiseFloor: number; silenceMs: number }
export function initialVadState(cfg: VadConfig): VadState
/** 1フレーム進める。edge='start'|'end'|null で発話境界を通知 */
export function updateVad(s: VadState, frameRms: number, frameMs: number, cfg: VadConfig):
  { state: VadState; edge: 'start' | 'end' | null }
```

- 発話開始: `rms > clamp(noiseFloor * enterFloorRatio, absMinRms, absMaxRms)`
- 発話終了: `rms < clamp(noiseFloor * exitFloorRatio, …)` が `hangoverMs` 継続
- `noiseFloor` は**非発話フレームのみ**EMA更新(発話で閾値が吊り上がらない)

### 2. `LocalWhisperSession` への組込み(`localWhisper.ts`)

- 固定閾値判定を `updateVad` に置換。`config.vad` セクションを新設し
  `speechRmsThreshold` は削除(SilenceGate等の他利用箇所は触らない)
- **プリロールリング**: 直近 `preRollMs` 分のフレームを常に保持し、
  `edge==='start'` で発話バッファの先頭へ遡り追加する。`utteranceStartMs` は
  プリロール先頭の時刻にする(S10-3の時刻窓整合)
- `endpointSilenceMs` は `vad.hangoverMs` へ移管(configから旧キー削除、参照元を更新)

### 3. 相手ch無音検知(S7-17)

- `src/shared/micRouting.ts` の `SilentInputDetector` を相手chにも使えるようにし
  (通知メッセージを引数化)、`listen.ts` の `pushAudio`(相手ch)に配線:
  RMS<120が15秒継続で「会議音声が届いていません(タップ経路を確認)」を一度だけ通知。
  Listen開始でリセット

## 受け入れ条件

- **新規** `tests/vad.test.ts`(describe: S1-11): ①固定小音量(RMS 300)が続く入力でも
  フロア追従後に発話開始できる ②発話中の短い無音(hangover未満)で切れない
  ③プリロール分が発話バッファ先頭に含まれる(updateVadのedgeとセッション組込み双方)
  ④ノイズフロアが発話フレームで更新されない
- `tests/micRouting.test.ts` に S7-17 ケース追加(相手ch検知の発火・1回限り・リセット)
- `npm test` / `npm run typecheck` / `npm run test:listen` 緑
- `npm run test:e2e:mic`(V9。-26dB低gain)緑 — 適応化の退行検知

## 制約

- パラメータは `config.vad` に集約。ハードコード禁止
- プリロール遡りは「遅延ゼロ」であること(将来フレームを待たない)
- 録音保存(recorder)へは原音のまま(VAD・ゲインの影響を与えない)
