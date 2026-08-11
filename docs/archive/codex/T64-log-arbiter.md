# T64: 発言ログ調停者 LogArbiter(S19-1〜S19-4)

設計は docs/DESIGN-LOG-ARBITER-S19.md、仕様は docs/SPECS.md §S19 が正。TDD必須
(純ロジックのテストを先に書いて失敗を確認してから実装)。

## 対象ファイル

- 新規 `src/shared/logArbiter.ts` / 新規 `tests/logArbiter.test.ts`
- `src/main/speak.ts`(AI送出タイムライン記録)
- `src/main/speak/consecutive.ts` / `src/main/speak/live.ts`(送出時刻の記録点は
  `sendRealtimeAudio`呼び出し側=speak.tsに集約できるならそちらを優先)
- `src/main/listen.ts`(書き込み一元化)
- `src/main/config.ts`(閾値・マージンの集約。ハードコード禁止)
- `docs/SPECS.md`(実装とズレたら更新)

## W1: 純ロジック(S19-1)

`src/shared/logArbiter.ts`:

```ts
export interface AiOutInterval { startMs: number; endMs: number }  // 壁時計

export interface ArbiterHistory {
  /** S-Tが送出した訳文(直近windowMs)。{text, atMs} */
  spoken: Array<{ text: string; atMs: number }>
  /** 採択済み相手発話(原文+訳文フラット、直近windowMs)。{text, atMs} */
  remote: Array<{ text: string; atMs: number }>
}

export interface ArbiterConfig {
  windowMs: number            // 履歴保持窓(既定30_000、旧echoGuardと同値)
  containmentThreshold: number // 既定0.55
  aiOutTailMs: number         // AI送出区間の末尾マージン(既定8_000)
  remoteActiveMs: number      // 相手発話アクティブ窓(相手final受理からのms、既定10_000)
}

export type ArbiterVerdict = 'accept' | 'drop-echo' | 'drop-reverse'

export function judgeRemoteCandidate(
  text: string, atMs: number,
  aiOut: AiOutInterval[], history: ArbiterHistory, cfg: ArbiterConfig
): ArbiterVerdict
export function judgeMeCandidate(
  text: string, atMs: number,
  history: ArbiterHistory, cfg: ArbiterConfig
): ArbiterVerdict

/** n-gram集合: ラテン=空白区切り単語(小文字)、CJK=文字バイグラム。混在文は両方の和集合 */
export function textNgrams(text: string): Set<string>
/** containment = |candidate∩reference| / |candidate|。candidateが空なら0 */
export function containment(candidate: Set<string>, reference: Set<string>): number
```

- 正規化: NFKC→小文字化→句読点/記号除去(既存`segmentMerge.ts`の`normalizeForComparison`
  と同等。ただし単語境界が要るので空白は保持してからトークン化)
- `judgeRemoteCandidate`: atMsがaiOut区間(endMs+tailは記録側で加算済みでも可、どちらかに統一)
  に入っていて、historyの各spokenに対するcontainment最大値≥閾値 → 'drop-echo'。
  時間窓外なら常に'accept'(相手が本当に同じ文を言う場合を守る)
- `judgeMeCandidate`: 直近remoteのatMsから`remoteActiveMs`以内の候補で、
  remoteテキストへのcontainment最大値≥閾値 → 'drop-reverse'
- 状態(履歴のprune等)は呼び出し側が持つ薄いクラス`LogArbiter`をまとめてよいが、
  判定自体は上記純関数で単体テスト可能にする

### テスト(先に書く)

1. 実地再現: spoken履歴 "Um, my name is Taku Tsudzuki, and I have a lovely little daughter
   and a lovely little wife, and I'm a thirty-three-year-old man living the best days of my life."
   に対し候補 "My name is Taku Suzuki."(時間窓内)→ 'drop-echo'。
   ※"Suzuki"≠"Tsudzuki"でも他の単語のcontainmentで超えることを確認する
2. 同じ候補でも時間窓外 → 'accept'
3. 時間窓内でも無関係な相手発話("Do you have any pet?"等、containment低)→ 'accept'
4. 逆方向: 相手final "Do you have any pets? What's her name?" の直後のme候補
   "Do you have any pets"(混入)→ 'drop-reverse'、無関係なme発話→ 'accept'
5. 非既定ペア(R23): 中文spoken "我叫铃木拓" の断片候補 "我叫铃木"(時間窓内)→ 'drop-echo'
6. containment/textNgramsの境界: 空文字、1単語、CJK1文字

## W2: main配線(S19-2〜S19-4)

- **AI送出タイムライン(S19-2)**: speak.tsの`sendRealtimeAudio`(SPEAK_AUDIO_CHUNK送出点)で
  壁時計を記録。連続チャンクは1区間へ結合し(間隔>2s で新区間)、区間end+`aiOutTailMs`まで
  有効。TTS_AUDIO(一括WAV)再生も`speaking`区間として記録(開始=送出時、end=尺+tail)。
  listenへ`aiOutIntervals(): AiOutInterval[]`を提供(indexの結線は既存のspeak⇔listen連携に倣う)
- **listen.ts(S19-4)**:
  - `onSttEvent`のfinal処理: 旧`this.echoGuard.isEcho(...)`と`isEchoOfRemote(...)`の直呼びを
    アービタ(`judgeRemoteCandidate`/`judgeMeCandidate`)へ置換。drop時は既存どおり
    TRANSCRIPT_REMOVE。採択されたremote finalは`history.remote`へ記録
    (`rememberRemoteFinal`を置換または内包。**訳文が付いたら`translations`のテキストも
    historyに追加**=S-T混入は訳文と一致するため)
  - `addSpeakTranscript`のfinal: `judgeMeCandidate`を通し、dropなら書き込まずTRANSCRIPT_REMOVE。
    採択されたspokenは`history.spoken`へ記録(旧`echoGuard.recordSpoken`置換)。
    partial段階の判定はしない(finalのみ)
  - 旧`TtsEchoGuard`(src/shared/echoGuard.ts)は削除し、`echoGuard.test.ts`はlogArbiterの
    テストへ吸収(ファイルごと置換してよい)。`isEchoOfRemote`はS3-8(me-whisper重複破棄)
    でも使われているため、そちらの呼び出しがあれば同様にアービタへ寄せる
- **時刻統一(S19-3)**: 相手whisper由来セグメントの表示`startMs`を
  「音声クロック→壁時計アンカー換算」へ変更。アンカーは相手STTセッション開始時に
  `wallAtSessionStart - audioClockAtSessionStart(=最初のイベントのstartMs)`で確立し、
  以後 `displayMs = e.startMs + anchor - listenStartedWallMs` 相当でListen開始起点へ揃える。
  既存のR17結合(2秒判定)は従来のクロックのままでよい(表示時刻だけ統一する)。
  実装が複雑になりすぎる場合は「finalの表示時刻=受理時の壁時計経過」への単純化も可
  (その場合SPECS.mdのS19-3を実装に合わせて更新すること)

## 受け入れ条件

1. `npm test` 全緑(新規logArbiter.test.ts含む)+`npm run typecheck`
2. 音声経路(キャプチャ〜STT投入、worklet)に変更がないこと(R21)
3. `npm run test:e2e` のV1/V2/V5/V8/V11が緑(実行はPMが行うので、ユニットまでで可)
4. config.tsに閾値(containmentThreshold/aiOutTailMs/remoteActiveMs/windowMs)を集約
5. SPECS.md §S19が実装と一致

## 禁止事項

- LLM呼び出しの追加(アービタは純ロジックのみ)
- 特定言語ペアのハードコード(R23)
- IPCチャンネルの文字列直書き
