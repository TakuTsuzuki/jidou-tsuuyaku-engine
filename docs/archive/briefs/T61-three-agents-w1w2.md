# T61: 3エージェント分離 W1+W2(S-V=EpiAgentクローンの音声エージェント)

設計書 docs/DESIGN-THREE-AGENTS-V9.md(必読)のW1とW2を実装する。
参照実装: ~/projects/EpiAgent/feeder/src/macos_audio.cpp(TranslationRouter、585行〜)と
同 audio.cpp(StreamingResampler、365行〜)。**忠実な移植**がゴール。独自の工夫を足さないこと。

## W1: scripts/audio-feed.swift → vendor/bin/audio-feed

- CoreAudio HALで「名前部分一致で指定した入力デバイス」を48kHz float32 monoで取込
  (音声処理なし。実装パターンは scripts/audio-monitor.swift のHAL入力AudioUnitを流用してよい。
  デバイスレートが48k以外の場合はデバイスのネイティブレートで取込→後段のリサンプラへ入力レートとして渡す)
- inputGain(引数2、既定1.0)を乗算
- EpiAgentのStreamingResampler(audio.cpp 365行〜: 線形補間・sourcePosition_とcarry_を
  持つステートフル実装)をSwiftへ移植し、取込レート→24kへ変換
- オプションinputGate(引数3、既定0=無効): RMS>=閾値 or peak>=閾値*4 で700ms開放、
  閉時は同尺ゼロ(EpiAgent TranslationRouter 645行付近と同じ)。閾値はfloatサンプル基準(0〜1)
- Int16化し**480サンプルごと**にstdoutへ生バイナリ(リトルエンディアンPCM16)を書く。
  50ms周期ではなく、たまった分を即時флush(EpiAgentの10msループ相当の低遅延)
- stderrへ起動時に1行JSON: {"ok":true,"device":"...","rate":48000} / 失敗時 {"ok":false,"error":"..."}
- SIGTERM/stdin closeで即終了。既定デバイス・出力側には一切触れない
- コンパイル: swiftc -O scripts/audio-feed.swift -o vendor/bin/audio-feed
  (アプリ起動時のmtime自動リビルドが既にあるならそこへ登録、なければ不要)

## W2: src/main/speak/voiceAgent.ts+live配線替え+旧機構削除

### 新設 voiceAgent.ts

```ts
export class VoiceAgent {
  // start: audio-feedをspawnし、stdoutを480サンプル境界で読み(Buffer結合で境界保証)、
  //        rt.sendAudio24へ素通し。rtセッションはコンストラクタ注入 or startで生成
  // stop:  ヘルパーSIGTERM+セッションclose。二重stop安全
  // ヘルパー異常終了(exit≠0)は onError通知+1秒後自動再起動(最大6回/分。systemTap.tsと同機構)
  //   → デバイス消失(BT切断)への追従もこれで実現
}
```

### live配線替え(src/main/speak/live.ts / speak.ts)

- startLive: 実マイク名を解決(現行のsystemMic/realMicと同じ情報源。audioStatus()の
  defaultInputの実機名)→ VoiceAgent.start。BH16への既定入力切替(enterInterpreterRoute)は
  現行のまま(会議アプリがBH16を読む構造は不変)。
  注意: 既定入力をBH16へ切り替えた「後」もaudio-feedは**切替前の実マイク名**で取り込む
  (デバイス直指定なので既定入力切替の影響を受けない)
- 受信(audioデルタ→renderer再生)・再接続(3連続失敗でidle)・S11-3言語切替・
  simulエンジン分岐は現行のまま維持
- **削除**(ラディカルに。ユーザー方針):
  - S8-17一式(preLiveBuf/liveStarting/追い付き投入。specはS8-17を撤廃と記す)
  - speak.pushAudioのlive分岐とlive.sendFrame(recording=逐次のstt/rt分岐は残す。
    逐次のrt送信は当面レンダラー由来frame24のままでよい=スコープ外)
  - main側InputGate配線(shared/inputGate.tsとconfig.speak.live.inputGateは
    ヘルパー実装の参照元として残すが、liveレーンから外す)
  - renderer→mainのマイクフレームがliveで消費される経路(idle listen/recordingの
    STT用途は現行のまま)
- FlowMonitorのlive送信側ルール(mic-stalled/gate-blocked)はlive中無効化し、
  受信・再生側(playback-stalled)と流量カウンタ表示は維持。
  micFramesIn/gateFramesOutはVoiceAgentの送出チャンク数を計上する(/state互換のため)

### テスト

- voiceAgent: stdout断片化(480境界跨ぎ)の再結合をユニットテスト(child_processモック)
- 既存テストの緑を維持(S8-17関連テストがあれば削除)
- E2E: `npx tsx scripts/e2e/consecutive.ts`(dev)緑を確認(逐次はスコープ外変更なしのため)
- V8(live)はレンダラー注入前提のため**このタスクでは期待失敗を許容**し、
  変更点をdocs/codex/T61-notes.mdへ記録(V12化はW4)

## 仕様書

- docs/SPECS.md: S17章として「S17-1 audio-feed」「S17-2 VoiceAgent」「S17-3 旧機構の撤廃
  (S8-17廃止・live送信のフェーズ開閉廃止)」を採番して追記。DESIGN-THREE-AGENTS-V9.md参照を明記

## 受け入れ条件

1. npm test / typecheck 緑(新規テスト込み)
2. audio-feed単体スモーク: `vendor/bin/audio-feed "BlackHole 16ch" | head -c 9600 | wc -c`
   が9600(=10チャンク)を返す(無音でも時間軸連続で出力されること)
3. dev V3 緑
4. コミットはしない(PM受け入れ後)
