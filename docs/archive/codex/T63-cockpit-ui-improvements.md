# T63: コクピットUI改善3件(S18-1/S18-2/S18-3)

実地テストのユーザーフィードバックに基づくUI改善。仕様は docs/SPECS.md §S18 が正。
挙動の判定ロジックは`@shared`の純関数に置き、vitestを**先に**書くこと(TDD)。

## 対象ファイル

- `src/shared/playbackPosition.ts` / `tests/playbackPosition.test.ts`(なければ新設)
- `src/shared/transcriptView.ts` / `tests/transcriptView.test.ts`
- `src/main/speak/live.ts`
- `src/renderer/src/App.tsx`
- `src/renderer/src/components/SpeakBar.tsx`
- `src/renderer/src/components/TranscriptPane.tsx`
- `src/renderer/src/style.css`
- `docs/SPECS.md`(S18は記載済み。実装とズレたら更新)

## W1: S18-1 liveカラオケ進捗

### main側(src/main/speak/live.ts)

- liveレーンの**realtime分岐とsimul分岐の両方**で、`outputTranscript`デルタ受信ごとに
  既存チャンネル `IPC.M2R.SPEAK_AUDIO_MARKER` へマーカーを送る:
  `{ id: 連番, text: ev.delta, endByteOffset: そのセッションで累計の送出音声バイト数 }`
  - 累計送出バイト数はliveレーン内で `case 'audio'` の `ev.pcm.byteLength` を自前で加算して追跡
    (`deps.addRtAudioBytes`の内部値には依存しない。再接続後も**加算を継続**し単調増加を保つ)
  - 連番idはlive開始で0リセット
- 既存の`spokenTail`/`setState({phase:'live', text})`は互換のため残す(フォールバック表示用)

### 純関数(src/shared/playbackPosition.ts)

```ts
export interface LiveKaraokeView {
  /** 表示するマーカー列(現在文の先頭〜最新) */
  markers: SpeakMarker[]
  /** markersのうち送出済み(色付け)の個数 */
  playedCount: number
}
export function liveKaraokeWindow(markers: SpeakMarker[], playedBytes: number, maxChars?: number): LiveKaraokeView
```

- 送出済み判定: `marker.endByteOffset <= playedBytes`
- 表示窓: 「最初の未送出マーカー」を含む文の先頭から末尾まで。
  文境界は`takeCompleteSentences`と同じ規則(CJK句点`。!?`即区切り、ラテン`.` `!` `?`は直後空白のみ)。
  マーカーtextを連結した文字列上で境界を判定し、**送出済みかつ完結した文**は窓から落とす
- 全マーカー送出済みなら最後の文だけ残す(空にしない)
- 連結文字数が`maxChars`(既定300)を超える場合は古い側から丸める(マーカー単位でよい)
- エッジ: markers空→`{markers:[], playedCount:0}`

### renderer側

- `App.tsx`: `SPEAK_AUDIO_MARKER`受信は既存のまま蓄積するが、live中は直近100個へトリム
  (`setSpeakMarkers(prev => [...prev, m].slice(-100))`はlive時のみ。speaking時は従来どおり全保持)。
  live突入時(`phase`遷移で`live`になった時)もマーカーをリセットする(現在はidle/recordingのみ)
- 既存の250ms再生位置ポーリング(S15-1のeffect)を`phase==='speaking'`に加えて`'live'`でも動かし、
  liveでは`playedInputBytes(stats.playedSamples, stats.outputRate)`をstateへ保持
  (`playingMarkerIndex`はspeaking専用のまま触らない)
- `SpeakBar.tsx` live分岐を2段構成へ:
  - 上段: 既存のphase-labelバッジ(文言そのまま)
  - 下段: `liveKaraokeWindow(speakMarkers, playedBytes)`の結果を描画。
    送出済みマーカー=`class="karaoke-done"`、未送出=`class="karaoke-pending"`。
    折り返し可(`white-space: normal`)、`max-height`約3行+`overflow:hidden`で頭から詰める
    (最新が見えるよう`display:flex; flex-direction:column; justify-content:flex-end`等は不要。
    窓関数が古い文を落とすので通常3行に収まる)
  - マーカーが空の間は従来どおり`speakState.text`を1行表示
- 色: `karaoke-done`=アクセント色(送出済み=相手に届いた部分)、`karaoke-pending`=muted。
  style.cssの既存変数(`--accent`/`--muted`)を使う

## W2: S18-2 発言ログ stick-to-bottom

### 純関数(src/shared/transcriptView.ts へ追加)

```ts
/** 最下部付近(自動追従を継続してよい)か。threshold既定40px */
export function isNearBottom(scrollTop: number, scrollHeight: number, clientHeight: number, threshold?: number): boolean
```

- `scrollHeight - scrollTop - clientHeight <= threshold`
- エッジ: scrollHeight <= clientHeight(スクロール不要)は常にtrue

### TranscriptPane.tsx

- `.segments`(スクロールコンテナ化、W3参照)の`onScroll`で`isNearBottom`を評価し
  `followBottom` stateを更新
- segments変化時の自動スクロールは`followBottom`のときだけ実行
  (既存の`scrollIntoView({behavior:'smooth'})`は連続新着で追いつかないことがあるため、
  追従時はコンテナの`scrollTop = scrollHeight`直接代入でよい)
- `followBottom === false`の間、ログ右下に`↓`ボタン(`class="jump-latest"`)をオーバーレイ表示。
  押下で最下部へスクロールし追従再開
- プログラム起因のスクロールで`onScroll`が発火して誤判定しないよう注意
  (直接代入なら結果的に最下部=nearBottom=trueなので自然に整合する)

## W3: S18-3 表示切替の常時表示

- `.pane.listen`を`display:flex; flex-direction:column; overflow:hidden`にし、
  `.pane-head`は固定(縮まない)、`.segments`を`flex:1; overflow-y:auto; position:relative`へ
- `↓`ボタンは`.pane.listen`基準の絶対配置(右下、`.segments`の可視領域内)
- LiveMinutesPane等、他ペインのレイアウトを壊さないこと(`.pane`共通ルールを変える場合は
  影響範囲を確認して個別クラスに限定する)

## 受け入れ条件

1. `npm test` 全緑(新規: liveKaraokeWindow・isNearBottom のテスト。
   liveKaraokeWindowは①全未送出②途中まで送出③完結文の窓落ち④全送出済み⑤maxChars丸め⑥空、
   isNearBottomは境界値とスクロール不要ケースを含む)
2. `npm run typecheck` 通過
3. `npm run dev`目視: live中に下段カラオケが出て色が進む/ログを上へスクロールしても
   新着で飛ばない/↓ボタンで復帰/切替ボタンが常時見える
4. SPECS.md §S18 と実装がズレたらSPECS.mdを直す
5. 特定言語ペアのハードコード禁止(R23)。文境界規則はCJK/ラテン両対応の既存規則を再利用

## 禁止事項

- 音声経路(キャプチャ〜STT/WS送信、worklet再生)には一切触れない
- IPCチャンネル追加は不要(SPEAK_AUDIO_MARKER既存を使う)。文字列直書き禁止
- `speakState.text`の既存セマンティクス変更禁止(他フェーズ表示が壊れる)
