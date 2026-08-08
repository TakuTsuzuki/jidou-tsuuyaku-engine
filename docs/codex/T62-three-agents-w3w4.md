# T62: 3エージェント分離 W3+W4(S-T書き言葉エージェント+E2E/文書同期)

設計書 docs/DESIGN-THREE-AGENTS-V9.md(必読)のW3とW4。前提: W1/W2は完了済み
(S-V=VoiceAgent+audio-feedがlive稼働、transcriptはS17-4でセッション配信が保証済み)。

## W3: transcriptAgent(S-T)

### 新設 src/main/speak/transcriptAgent.ts

- LiveInterpreterのinputTranscript/outputTranscriptデルタを受け、**リアルタイム投機書き取り**:
  - デルタ到着即、進行中のmeセグメント(partial)としてUIへ流す(既存のsetState/partial
    表示機構ではなく、Listen側のTRANSCRIPTチャンネルと同じセグメント配信でpartial更新)
  - 文末記号(。.?!)または3秒のデルタ途絶で確定し、`me`セグメント
    { text: source文, translations: {targetLang: spoken文} } をContextStore/議事録へ記録
  - source(原文)とspoken(訳)は独立したストリームなので、**時間近接でペアリング**
    (確定時点で対応するspokenバッファを添える。厳密な文アラインは不要=見た目最優先)
  - タイマー・デバウンスによる遅延表示は禁止(ユーザー指示: リアルタイム投機)
- 純ロジック(デルタ→partial/確定の状態機械)は shared か transcriptAgent 内の
  純関数へ切り出し、ユニットテスト必須(文末確定・途絶確定・ペアリング)

### live配線(speak.ts / live.ts)

- live.tsの onDebugText/spokenTail 周りは維持しつつ、デルタを transcriptAgent へも配線
- **live中のme-whisper書き起こしを停止**: routeMicFrame(live)のtoMeをfalseへ戻し、
  該当テスト(micRouting.test.ts)を更新。live中のmeセグメントはS-Tが唯一の情報源
  (二重書き起こし・ログ乖離の根絶=設計書§3)
- live外(idle+listening)のme-whisperは現行のまま
- 逐次通訳(consecutive.ts)のrtSource/rtSpoken→addSpeakSegment記録は、
  transcriptAgentの確定ロジック(同じ純関数)を使う形へ寄せる(挙動は現行同等でよい)

## W4: E2E・文書同期

- scripts/e2e/run.ts の V8: liveがVoiceAgent取込になったため /inject/mic では
  live音声が流れない。V8を**V12方式**へ書き換える:
  1. JIDO_E2E時のみ、VoiceAgentのデバイス名を環境変数 JIDO_E2E_FEED_DEVICE で
     上書きできるようにする(speak.tsの解決部で参照。製品動作では無効)
  2. run.tsのV8節: JIDO_E2E_FEED_DEVICE="BlackHole 16ch" で起動し、
     audio-play(vendor/bin/audio-play)でjaフィクスチャをBH16へ再生
     → VoiceAgent(ネイティブ取込)→ rtAudioBytes>0 と、meセグメント
     (S-T由来。fixturePattern一致)を判定。既存のflow判定は
     micFramesIn/gateFramesOut=VoiceAgentチャンク数で継続
  3. 環境変数はrun.ts側でdev起動envに付与
- SPECS: S17-5(transcriptAgent)、S17-6(V12=E2Eのfeedデバイス上書き)、S7-4改3
  (live中me-whisper停止)を採番。REQUIREMENTSのV8記述をV12内容へ更新。
  docs/ARCHITECTURE.mdの音声経路図をv9三エージェント構成へ更新(§1または§12へ追記)

## 受け入れ条件

1. npm test / typecheck 緑(transcriptAgent純ロジックのテスト新設込み)
2. `npx tsx scripts/e2e/run.ts` V1/V2/V5/V8(V12方式)/V11 全緑
   (サンドボックスで実行不能な場合はその旨をT62-notes.mdへ記録しPMへ委譲)
3. `npx tsx scripts/e2e/consecutive.ts`(dev)緑
4. コミットはしない(PM受け入れ後)

## 注意

- 音声経路(audio-feed/VoiceAgent/sendAudio24/セッション設定)には触らない
  (S-Tは購読のみ。設計原則: S-Vへの介入禁止)
- 実行中のアプリ・8299は `pkill -f electron-vite; pkill -f "Applications/自動通訳くん"` で整理可
