import { join } from 'node:path'
import { appRoot as projectRoot } from '../../src/main/paths'

/** Future Whisper diagnostics only; excluded from current product and source export. */
export const whisperConfig = {
    serverBin: join(projectRoot, 'vendor/whisper.cpp/build/bin/whisper-server'),
    modelPath: join(projectRoot, 'data/models/ggml-large-v3-turbo.bin'),
    /** UI表示用のエンジン名(modelPath変更時はここも合わせる) */
    label: 'local whisper.cpp (large-v3-turbo, Metal)',
    /** Filled by the runtime; unused Apple sessions never prepare Whisper. */
    prepareModel: undefined as (() => boolean) | undefined,
    threads: 8,
    /**
     * S1-9: チャンネル別whisper-serverプロセスのポート。
     * whisper-serverは推論を単一mutexで直列化するため、相手ch専用プロセスを分離し
     * 自分ch/Speakのpartial推論が相手の書き起こしをブロックしないようにする。
     */
    ports: { remote: 8178, my: 8179 },
    /** serverがexitせず推論だけhangする場合も字幕レーンを永久停止させない。 */
    inferenceTimeoutMs: 30_000,
    /** 初回は最小有声長で即投入し、その後は受信音声時計でこの間隔を空ける。 */
    partialIntervalMs: 800,
    /** 1発話バッファの上限秒(超えたら強制final) */
    maxUtteranceSec: 25,
    /** S1-7: これ未満の有声長の発話窓は効果音・衝撃音として推論前に破棄する */
    minUtteranceSec: 0.4,
    /** S1-11: partial推論の入力は末尾この秒数に限定(全量再送のO(n²)禁止) */
    partialWindowSec: 10,
    /** S1-11: この秒数を超えた長発話は短い無音の谷でソフト分割finalする */
    softSplitMinSec: 12,
    softSplitSilenceMs: 200,
    /**
     * S1-11: 適応VAD。旧固定閾値(RMS 500)は小音量の会議音声・VPIOダッキング下で
     * 相手の発話を丸ごと落とした。absMaxRms=旧閾値を上限に、フロア追従で下へ適応する
     */
    vad: {
      /** 発話開始時に遡って含める長さ(語頭欠け防止) */
      preRollMs: 400,
      /** この長さの無音で発話確定(旧endpointSilenceMs) */
      hangoverMs: 700,
      enterFloorRatio: 3.0,
      exitFloorRatio: 1.5,
      absMinRms: 250,
      absMaxRms: 500,
      noiseFloorAlpha: 0.05,
      /**
       * S34-1(AP-21): inSpeech滞留がこれを超えたら滞留中の最小有声RMSでフロア再推定。
       * 前提(CORE-0b): maxUtteranceSec=25sより十分短く(強制分割前に効かせる)、かつ
       * 実発話のRMS谷(子音・息継ぎ、数百ms間隔)を複数含む長さ。E2E localの実測ロック
       * (起動フレームからの床ノイズ)を8sで解消できることを確認済み
       */
      floorHoldMaxMs: 8000
    }
  }
