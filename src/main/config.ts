import { join } from 'node:path'
import {
  SPEAK_MIX_AEC,
  SPEAK_MIX_ORIGINAL_VOICE_GAIN,
  SPEAK_REALTIME_PREROLL_MS
} from '@shared/micRouting'
import { appRoot } from './paths'

const projectRoot = appRoot

/**
 * モデル/プロバイダ選択の単一の集約点。
 * 根拠は docs/ARCHITECTURE.md §5(2026-08時点の選定)。
 *
 * この端末(Apple M5 Max / 128GB)ではSTTをローカルwhisper.cpp(Metal)で完結させる。
 * ネットワーク往復ゼロ・キー不要・無料で、精度はlarge-v3-turboでクラウド同等(§5a)。
 */
export const config = {
  /** ローカルwhisper.cpp実行環境(arm64+Metalビルド。README「ローカルSTT」参照) */
  localWhisper: {
    serverBin: join(projectRoot, 'vendor/whisper.cpp/build/bin/whisper-server'),
    modelPath: join(projectRoot, 'data/models/ggml-large-v3-turbo.bin'),
    threads: 8
  },
  diarize: {
    enabled: true,
    modelPath: join(projectRoot, 'data/models/speaker/eres2netv2_zh.onnx'),
    helper: join(projectRoot, 'scripts/speaker-embed-helper.cjs'),
    ringSec: 15,
    marginMs: 120,
    minVoicedMs: 500,
    // T21実測(scripts/experiments/diarize-real-check.ts): 実会議録音の同一話者窓間類似度は
    // mean 0.469(重心比較の実効≈0.68)で、合成音声校正の旧値0.75では実データがほぼ全てS?化した。
    // 別話者対照はmean 0.161で分離幅は十分。0.55/0.10へ再校正(実2話者会議での再検証はT21続き)。
    similarThreshold: 0.55,
    margin: 0.1,
    emaAlpha: 0.2,
    embedTimeoutMs: 800
    // 既知制約: 音色が酷似した話者(同一TTSエンジンの同性voice等)は同一ラベルになり得る。
    // 実人間の声では同一/異話者の分離幅がより大きい。
  },
  /** S6-10/R18: 会議音声の録音保存(userData/recordings。回帰テスト素材) */
  recording: {
    enabled: true,
    maxTotalBytes: 1024 * 1024 * 1024, // 1GB
    chunkMs: 10 * 60_000,
    sampleRate: 16000
  },
  listen: {
    stt: {
      provider: 'local-whisper' as 'local-whisper' | 'deepgram',
      /** deepgram選択時のモデル(fluxはEN専用。日中会議はlocal-whisperを使うこと) */
      model: 'flux-general-en',
      sampleRate: 16000,
      /** S1-7: これ未満の発話窓は効果音・衝撃音として推論前に破棄する */
      minUtteranceSec: 0.4
      // 会議言語/自分の言語はUIの言語選択(ListenOptions)で指定する
    },
    translator: {
      provider: 'openai' as 'openai' | 'anthropic',
      model: 'gpt-5.6-terra',
      /** 訳質を優先したいときの上位モデル */
      qualityModel: 'gpt-5.6-sol'
    }
  },
  speak: {
    /** S8-11: 同時通訳の短い無音をスプライスし、発話単位をまとめる。 */
    live: {
      releaseSilenceMs: 1200,
      minEnergyThreshold: 0.005,
      peakRatio: 0.3,
      bypassAfterMs: 8000
    },
    /** S8-7/R19: 同時通訳の原声ミックス。AI音声はgain 1.0。 */
    mix: {
      originalVoiceGain: SPEAK_MIX_ORIGINAL_VOICE_GAIN,
      aec: SPEAK_MIX_AEC
    },
    /** S8: 音声→音声のリアルタイム通訳(OpenAIキー設定時の既定レーン。EpiAgent参照) */
    realtime: {
      url: 'wss://api.openai.com/v1/realtime/translations',
      model: 'gpt-realtime-translate',
      /** R14: Realtime通訳へ注入する圧縮文脈の推定トークン上限 */
      contextMaxTokens: 600,
      /** 出力リングバッファの初回プリロール(ms)。開始後のアンダーランでは再適用しない */
      prerollMs: SPEAK_REALTIME_PREROLL_MS,
      /** 終了タップ後の残出力ドレイン: イベント途絶判定と上限 */
      drainSilenceMs: 800,
      drainMaxMs: 5000,
      /** R12/R14: live中の文脈再注入の周期(変化があった時だけsession.updateを送る) */
      contextRefreshMs: 15_000
    }
  },
  copilot: {
    provider: 'openai' as 'openai' | 'anthropic',
    model: 'gpt-5.6-sol',
    debounceMs: 3000
  },
  hotkeys: {
    pushToTalk: 'Alt+Space'
  },
  /** OpenAIキー未設定時のローカルLLMフォールバック(S2-3) */
  ollama: {
    baseUrl: 'http://127.0.0.1:11434',
    /** 品質レーン(Copilot/議事録): 接頭辞の優先順でインストール済みモデルから選ぶ */
    preferred: ['qwen3.6', 'qwen3', 'gemma3', 'llama'],
    /** 高速レーン(字幕翻訳/LiveMinutes): 小型モデル優先。無ければ品質レーンと同じ */
    preferredFast: ['qwen3.6:4b', 'qwen3.6:8b', 'qwen3:4b', 'qwen3:8b', 'hermes3', 'gemma3:4b']
  }
}

export type AppConfig = typeof config
