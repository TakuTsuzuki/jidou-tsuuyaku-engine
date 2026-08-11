# v8: 送信側のEpiAgent完全準拠(ブランチ: v8-epiagent-sendside)

ユーザー指示(2026-08-08): 「真似る場合は完全に真似る。過去の遺産はラディカルに消去。
UI含め全体として整合したプロダクトにする」。

参照実装: ~/projects/EpiAgent/feeder/src/macos_audio.cpp(TranslationRouter)+
macos_openai_translation.mm。品質実績あり。受信側(再生・Listen・逐次確定)は独立のため無改修。

## EpiAgentと旧実装の本質差(実測済み)

| | EpiAgent(採用) | 旧実装(廃止) |
|---|---|---|
| 取込 | 実マイク48kネイティブ、**音声処理なし(raw)** | Chromium VPIO(AGC/EC/NS)加工の16k |
| 24k化 | 48k→24k 整数比2:1(情報を落とすだけ) | 16k→24k 線形補間**アップ**サンプル(帯域8k上限+歪み) |
| 無音 | ゲート時も**ゼロを送る**(時間軸連続、hold 700ms、既定ゲートOFF) | SilenceGateが無音を切り詰め(時間軸不連続) |
| 送出 | AI訳のみ | 原声(ブースト+コンプ)+AI訳ミックス → クリップ実測3388サンプル |

## 新アーキテクチャ(送信側)

```
getUserMedia(raw, EC/NS/AGC全OFF)
  → AudioContext({sampleRate:48000})     ← ChromiumのSRCで48k固定
  → pcm16-captureワークレット(50ms=2400サンプル@48k)
  → IPC AUDIO_MIC_FRAME(48k PCM16)
  → main MicIngest.split():
       pcm16k = downsample48to16(frame)   … Listen(me)/simul(whisper)/逐次のローカルSTT
       pcm24k = downsample48to24(frame)   … realtimeレーンへ**直送**(再サンプルなし)
```

- `RealtimeTranslateSession.sendAudio24(frame24k)`: 24kをそのまま送る。16→24変換は全廃
- ゼロフィルゲート(`shared/inputGate.ts`): RMS≥thr or peak≥4×thr で700ms開放、
  閉時は**同尺のゼロフレーム**を送る。既定 threshold=0(無効)=EpiAgent既定
- 原声ミックス全廃: attachMicMix/boost/compressor/SPEAK_MIX_*・mixOriginal/TranslatedGain・
  liveHoldSec を実装/設定/UI/仕様から削除。live送出=AI訳のみ(R19v4)
- 逐次(録音中ストリーム)も同じ24k直送。simulエンジンは16k側を消費(無改修)
- E2E注入(/inject/mic, 16k固定資産)はmain側で16k→24k互換変換して両レーンへ供給(テスト専用経路)

## 廃止するもの(ラディカル消去)

- SilenceGate(shared/silenceGate.ts+テスト+live.tsの配線+8s自動バイパス機構)
- 原声ミックス一式(speakStream.tsのMicMixチェーン、micRouting.tsのSPEAK_MIX_*)
- VPIO常時有効の前提(S7-6/S7-10系)→ raw取込へ。エコー対策は意味層echoGuard(S4-2v3)が担う
- 設定: liveHoldSec / mixOriginalGain / mixTranslatedGain(SettingsModalのスライダー含む)
- 16k→24kアップサンプル経路(resample16to24はE2E注入互換のみに残置)

## リスクと担保

- raw化でレベルが下がる → S1-11適応VAD(v7)が吸収。V9(低gainループバック)で回帰検証
- エコキャン喪失 → echoGuard(意味層)+S3-8類似ガード。実地で再評価
- 受け入れ: unit全緑+V3(3言語)+V8+V9+実地。dbg録音でクリップ0を確認
