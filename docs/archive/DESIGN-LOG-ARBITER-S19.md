# 発言ログ調停者(LogArbiter)設計 — S19(2026-08-08)

## 背景(実地で確認した混同)

19:12セッションの実例:

- `[00:30] me` 「私は鈴木拓というもので…」(正)の直後、
  `[00:33] S?` "My name is Taku Suzuki." — **自分のAI訳音声が相手側から回り込み、相手の発言として記録された**
- さらに `[00:38] S?` では回り込みと相手の本物の返答がR17結合で1セグメントに混ざった
- 逆方向(相手の声がマイクへ混入→S-Tがme扱い)にはガードが存在しない

旧ガードが破られた根本原因:

1. 回り込み音声のwhisper再書き起こしは原文と微妙に違う("Tsudzuki"→"Suzuki")うえ
   **細切れ**で届く。全文包含/全文類似(レーベンシュタイン0.8)では部分エコーを検出できない
2. 「AIがいつ喋っていたか」という確定情報を判定に使っていない
3. 書き込みエージェント3者(L-相手 / L-自分whisper / S-T)が各自バラバラのガードで直接ログへ書く

## 方針

**書き込み権限の一元化**: 3者はログへ直接書かず「候補」を提出し、単一の調停者
(LogArbiter, **ルールベース純関数・LLM不使用・トークンコスト0**)が採否・話者・時刻を決める。

```
L-相手(tap→whisper) ─┐
L-自分(whisper)      ─┼→ LogArbiter(純関数) → store/IPC(唯一の書き込み点)
S-T(liveのtranscript)─┘        ↑
                        AI送出タイムライン(speak)
                        採択済みセグメント履歴
```

## 判定材料(すべて確定情報・ローカル計算)

- **AI送出タイムライン**: mainが`SPEAK_AUDIO_CHUNK`を送った壁時計区間の列。
  区間は`[firstChunkAt, lastChunkAt + tailMs]`で近似(tail=再生バッファ+エコー往復の
  マージン。既定8秒、config化)。live/逐次speaking双方で記録
- **S-T送出訳文**(spoken)と**採択済み相手final**の直近履歴(30秒窓、config流用)
- **部分一致度**: NFKC正規化+小文字化+句読点/空白除去→
  ラテン文字は単語トークン、CJKは文字バイグラムでn-gram集合を作り、
  **containment = |候補∩履歴| / |候補|** を使う(候補が短い断片でも検出できる)

## 調停ルール(S19-1)

候補 = `{channel: 'remote' | 'me-whisper' | 'st', text, atMs, isFinal}`

- **R-echo(相手ch候補)**: 候補時刻がAI送出タイムライン(+マージン)内で、かつ
  直近spokenへのcontainment ≥ 0.55 → **drop**(=AI訳の回り込み)。
  時間窓外ならテキストが似ていてもdropしない(相手が同じ文を本当に言った場合を守る)
- **R-reverse(me候補)**: 候補時刻が「相手発話アクティブ窓」(直近の相手final受理時刻±)
  内で、かつ直近の採択済み相手テキスト(原文・訳の両方)へのcontainment ≥ 0.55 → **drop**
  (=相手の声のマイク混入。S-T・me-whisper両方に適用)
- **R-self-echo(me候補、v3 2026-08-10)**: 候補時刻がAI送出タイムライン(+マージン)内で、
  かつ直近spokenへのcontainment ≥ 0.55 → **drop**(=自送出訳のセルフエコー。
  仮想マイク誤解決・スピーカー漏れ等でAI音声がmeマイク経路へ回り込むケース。
  実地: "Test, test, mic check." のmeセグメント7連発)。窓外は従来どおり採択し、
  本当に自分が同じ内容を話した場合を守る
- **R-clock(全候補)**: 表示時刻はListen開始からの**壁時計経過**へ統一する。
  相手whisperの音声クロックは「セッション開始時に壁時計へアンカー」して換算し、
  me(S-T)は現行S17-9の壁時計をそのまま使う → ログの表示順逆転([00:33]が[00:30]の
  前に出る)を解消
- 採択された候補のみ store.addSegment / IPC TRANSCRIPT へ進む。dropはpartial表示中
  だった場合TRANSCRIPT_REMOVEを送る(既存パターン)

## 実装配置

- `src/shared/logArbiter.ts` — 純ロジック(状態を引数で受ける判定関数群+履歴構造)。
  n-gram/containmentもここ(R23: 言語ペア非依存。CJK/ラテン混在文に両方式を併用)
- `src/main/speak.ts` — AI送出タイムラインの記録(チャンク送出時刻)。取得APIをlistenへ提供
- `src/main/listen.ts` — 3つの書き込み経路(onSttEvent final / addSpeakTranscript)を
  アービタ経由に変更。旧`TtsEchoGuard`・`isEchoOfRemote`直呼びはアービタ内部実装へ置換
- 音声経路(キャプチャ〜STT/WS/worklet)には一切触れない

## 非目標(今回やらない)

- LLMによる意味的調停(エコーは音響再生なのでn-gramで十分。実地でグレーケースが
  出た場合のみ格安モデルへのエスカレーション枠を検討)
- 話者の「付け替え」(誤爆時に相手→me等へ振り直す機能)。まずdrop一択で単純に保つ
- 議事録・訳バックフィル側の再設計

## テスト(TDD)

- 実地再現ケースを必ず含める: spoken="Um, my name is Taku Tsudzuki, and I have a lovely
  little daughter…" に対し、残響断片 "My name is Taku Suzuki." が時間窓内→drop、
  時間窓外→採択
- 逆方向: 相手final "Do you have any pet?" 直後にme候補 "Do you have any pet" → drop
- 正常系を壊さない: 時間窓内でも無関係な相手発話(containment低)は採択
- 非既定ペア(zh)ケースを含める(R23)
- クロック統一: 音声クロック→壁時計換算で表示順が単調になる
