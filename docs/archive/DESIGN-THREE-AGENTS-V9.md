# v9設計: 3エージェント分離アーキテクチャ

2026-08-08 ユーザー指示。目的: 音声(通訳)経路を**EpiAgentの優れた設計に完全準拠**させ、
文字起こし系統を分離して相互干渉を根絶する。「余計な機能」を音声経路から一掃する。

## 1. 全体像 — 独立した3つのエージェント(パス)

```
┌─────────────────────────────────────────────────────────┐
│ L: Listenエージェント(相手側の書き言葉担当)                          │
│   システム出力タップ → whisper(相手ch) → テキスト翻訳(LLM)            │
│   → 発言ログ/議事録                                  [現行のまま]     │
├─────────────────────────────────────────────────────────┤
│ S-V: Speak音声エージェント(同時翻訳の音声変換担当)                     │
│   実マイク(ネイティブ48k raw) → 24k → translations WS → 仮想マイク再生      │
│   = EpiAgent TranslationRouterの忠実な移植。 [新設。旧機構は全削除]     │
├─────────────────────────────────────────────────────────┤
│ S-T: Speak書き言葉エージェント(自分側の会話ログ担当)                    │
│   S-Vの出力(input/output transcript)を購読し、少し遅れて              │
│   me発言(原文+実際に話された訳)としてログ/議事録へ         [新設]      │
└─────────────────────────────────────────────────────────┘
```

設計原則:
- **S-Vは一本道**。フェーズ機構・起動時バッファ・ゲート開閉・Chromium取込・IPC迂回を持たない。
  トグルON=プロセス起動+WS接続、OFF=停止。それ以外の状態を持たない
- **S-TはS-Vの観測者**。音声経路に一切介入しない(読むだけ)。会話ログは
  「実際にAPIが聞き取り・発話した内容」になるため、ログと実発話の乖離が構造的に消える
- **Lは現行のまま**(タップ・whisper・翻訳。今回は触らない)

## 2. S-V: EpiAgentクローンの構成

### 2.1 ネイティブ取込ヘルパー `scripts/audio-feed.swift` → `vendor/bin/audio-feed`

EpiAgent feeder の入力半分の移植(参照: macos_audio.cpp TranslationRouter):
- CoreAudio(AudioQueue/HAL)で**指定入力デバイス**を48k float monoで取込(OS音声処理なし)
- inputGain(既定1.0)適用 → 48k→24k StreamingResampler(EpiAgentと同アルゴリズム)
- Int16化し**480サンプル(20ms)単位**でstdoutへバイナリ出力(ヘッダなし生PCM)
- オプション: inputGate(RMS閾値+peak×4開放、hold 700ms、閉時ゼロ出力。既定0=無効)
- 引数: `audio-feed "<device name substring>" [gain] [gateRms]`
- 既定出力・他デバイスへは一切触らない。SIGTERM/stdin EOFで即終了
- 実績パターン(audio-tap/audio-monitor)と同様にmtimeで自動リビルド

### 2.2 main側 `src/main/speak/voiceAgent.ts`(新設)

```
start(deviceName, targetLang):
  1. RealtimeTranslateSession生成(現行実装のまま: 言語のみupdate、480チャンク送信※)
  2. audio-feedをspawn → stdoutの480サンプルをそのままsendAudio24へ
     ※ヘルパーが既に480単位なので再チャンクは素通し
  3. 受信audioデルタ → 既存のrenderer再生経路(SPEAK_AUDIO_CHUNK→仮想マイクワークレット)
     [受信・再生側は現行維持。独立系として検証済みのため]
stop(): ヘルパーkill + session.close()
```

- **削除するもの**: S8-17(起動時バッファ+追い付き投入)一式 / live中のフレーム
  フェーズ開閉(routeMicFrame/pushAudioのlive分岐) / InputGate(main側。ゲートは
  ヘルパー内オプションへ移動) / rendererの取込→IPC→mainのlive音声流路 /
  liveのFlowMonitor送信側ルール(受信/再生カウンタは残す)
- デバイス名の解決: 既定入力の実機名(現行のsystemMic/realMic解決を流用)。
  BT切断等のデバイス消失はヘルパーの終了→自動再起動で追従(S6-9改2と同機構)
- 逐次通訳(Fnタップ)も同じS-V部品を使う: 録音中=ヘルパー起動+受信音声をバッファ
  (現行S8-9)、確定=ドレイン→再生。取込だけネイティブへ差し替え

### 2.3 なぜこれで「揃った」と言い切れるか

取込(CoreAudioネイティブraw)→変換(48→24)→チャンク(480)→WS(言語のみ設定)まで、
EpiAgentとコード対コードで対応関係が1:1になる。Chromium音声スタック・IPC・
フェーズ状態という「EpiAgentに存在しない変数」が経路から消える。

## 3. S-T: 書き言葉エージェント(自分側)

- `src/main/speak/transcriptAgent.ts`(新設):
  S-Vのセッションイベントを購読し、inputTranscript(原文)/outputTranscript(訳)の
  デルタを**リアルタイムに投機的表示**する(2026-08-08修正: デバウンス撤回。
  見た目最優先=デルタ到着即、partialとしてUIへ流し、文末記号(。.?!)または
  発話終端で`me`セグメント(source+spoken)を確定してContextStore/議事録へ記録)。
  S-Vとは購読のみの関係で、タイマー・遅延機構を持たず完全独立に動作する
- **live中のマイクwhisper(me書き起こし)は停止する**: 同一発話の二重書き起こし・
  取込競合・ログ乖離の根源だったため。live外(生声のみ区間)は現行どおり
  レンダラー取込→whisperのme書き起こしを使う(この系統はS-Vと完全独立)
- 逐次通訳のログは現行(rtSource/rtSpoken→addSpeakSegment)と同じ情報源であり、
  transcriptAgentへ整形ロジックを寄せて一本化する

## 4. 文字起こし系統(既存)の位置づけ

- L(相手ch): 現行のまま
- me(live外): 現行のレンダラー取込→whisper。**この経路のゲイン・VAD調整は
  文字起こし都合で自由に変更してよい**(S-Vと共有しなくなるため副作用がない)
- レンダラー取込はlive中も止めない(将来用途)が、S-Vへは接続しない

## 5. 実装ステップ(Codex分業)

| W | 内容 | 受け入れ |
|---|---|---|
| W1 | audio-feed.swift+ビルド配線(単体: デバイス名→stdout 24k/480サンプル、gate単体試験) | 手元スモーク(RMS確認) |
| W2 | voiceAgent.ts+live配線替え+旧機構削除(S8-17/フェーズ開閉/InputGate main側/renderer live流路) | unit+typecheck+V8書き換え+V3 |
| W3 | transcriptAgent.ts+live中のme-whisper停止+逐次ログ一本化 | unit+V3(ログ検証追加) |
| W4 | E2E更新: V12(S-Vネイティブ経路=audio-playで仮想マイク→…ではなく実機スモーク手順)、V9は文字起こし系統専用として存続。SPECS/REQUIREMENTS/ARCHITECTURE同期 | 全E2E緑+実地 |

## 6. 未決事項(ユーザー判断待ち)

1. (解決済み 2026-08-08: S-Tはリアルタイム投機書き取り。デバウンスなし)
2. E2EでのS-V検証: ネイティブ取込はデバイス実在が前提のため、仮想マイクループバックを
   audio-feedの入力デバイスに指定する方式(V12)で自動化する予定。可否
3. 旧v8のInputGate/sendside系ユニットテストは経路移動に伴い改廃する
