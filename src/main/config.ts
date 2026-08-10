import { join } from 'node:path'
import { PCM_SAMPLE_RATE } from '@shared/pcm'
import { VIRTUAL_MIC_CANDIDATES } from '@shared/virtualMic'
import { appRoot } from './paths'

const projectRoot = appRoot
const virtualMicOverride = process.env.JIDO_VIRTUAL_MIC?.trim()
const localModelsDir = join(projectRoot, 'data/models')
const qwenGgufDest = 'qwen3-4b-instruct-2507-q4_k_m.gguf'
const kokoroModelDest = 'kokoro/model.onnx'
const kokoroVocabDest = 'kokoro/tokenizer.json'
const kokoroVoice = { ja: 'jf_alpha', en: 'af_heart', zh: 'zf_xiaoxiao' } as Record<
  import('@shared/types').Lang,
  string
>
const kokoroComparisonVoices = ['jm_kumo', 'zm_yunjian'] as const
const kokoroDownloadVoices = [...new Set([...Object.values(kokoroVoice), ...kokoroComparisonVoices])]

/**
 * モデル/プロバイダ選択・閾値の単一の集約点(不変条件「ハードコード禁止」)。
 * 根拠は docs/ARCHITECTURE.md §5(2026-08時点の選定)。
 *
 * この端末(Apple M5 Max / 128GB)ではSTTをローカルwhisper.cpp(Metal)で完結させる。
 * ネットワーク往復ゼロ・キー不要・無料で、精度はlarge-v3-turboでクラウド同等(§5a)。
 */
export const config = {
  /** S6: 通訳AI音声注入口。JIDO_VIRTUAL_MICはE2E/実験用の最優先候補。 */
  virtualMic: {
    candidates: virtualMicOverride
      ? ([virtualMicOverride, ...VIRTUAL_MIC_CANDIDATES] as readonly string[])
      : VIRTUAL_MIC_CANDIDATES
  },
  /**
   * S21: Apple SpeechAnalyzer STT(macOS 26+、オンデバイス・費用ゼロ)。
   * Kanary.app解析(2026-08-11)で判明した競合同等エンジン。whisperは縮退用に保持。
   */
  appleStt: {
    helperSrc: join(projectRoot, 'scripts/stt-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/stt-apple'),
    label: 'Apple SpeechAnalyzer (on-device)',
    /** R23: 言語追加はここだけで済ませる(コード側に言語分岐を書かない) */
    locales: { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN' } as Record<string, string>,
    readyTimeoutMs: 30_000,
    /** モデル資産の初回DL許容(回線次第。超過はwhisper縮退でセッション継続) */
    assetTimeoutMs: 600_000
  },
  /** S21-7: Apple Translation.framework(macOS 26+)。localモード字幕翻訳のApple優先+LLM縮退 */
  appleMt: {
    helperSrc: join(projectRoot, 'scripts/translate-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/translate-apple'),
    label: 'Apple Translation (on-device)',
    /** R23: 言語コード→Locale.Language識別子。言語追加はここだけで済ませる */
    languages: { ja: 'ja', en: 'en', zh: 'zh-Hans' } as Record<string, string>,
    requestTimeoutMs: 10_000
  },
  /** S21-9: Apple AVSpeechSynthesizer TTS。enhanced以上の声がある言語のみ採用(未満はKokoro/say縮退) */
  appleTts: {
    helperSrc: join(projectRoot, 'scripts/tts-apple.swift'),
    helperBin: join(projectRoot, 'vendor/bin/tts-apple'),
    label: 'Apple AVSpeech (on-device)',
    /** R23: 言語コード→BCP47。言語追加はここだけで済ませる */
    locales: { ja: 'ja-JP', en: 'en-US', zh: 'zh-CN' } as Record<string, string>,
    /** compact(ロボ声)は採用しない。enhanced/premium声はOS設定から手動DLが必要 */
    minQuality: 'enhanced' as 'default' | 'enhanced' | 'premium',
    requestTimeoutMs: 15_000
  },
  /** ローカルwhisper.cpp実行環境(arm64+Metalビルド。README「ローカルSTT」参照) */
  localWhisper: {
    serverBin: join(projectRoot, 'vendor/whisper.cpp/build/bin/whisper-server'),
    modelPath: join(projectRoot, 'data/models/ggml-large-v3-turbo.bin'),
    /** UI表示用のエンジン名(modelPath変更時はここも合わせる) */
    label: 'local whisper.cpp (large-v3-turbo, Metal)',
    threads: 8,
    /**
     * S1-9: チャンネル別whisper-serverプロセスのポート。
     * whisper-serverは推論を単一mutexで直列化するため、相手ch専用プロセスを分離し
     * 自分ch/Speakのpartial推論が相手の書き起こしをブロックしないようにする。
     */
    ports: { remote: 8178, my: 8179 },
    /** partial推論の間隔ms */
    partialIntervalMs: 400,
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
      noiseFloorAlpha: 0.05
    }
  },
  /** S20: ローカル完結モードのLLM(llama.cpp llama-server, OpenAI互換API) */
  localLlm: {
    serverBin: join(projectRoot, 'vendor/llama.cpp/build/bin/llama-server'),
    modelPath: join(localModelsDir, qwenGgufDest),
    /** OpenAI互換APIのmodel名(llama-serverは任意文字列を受けるがUI表示にも使う) */
    model: 'qwen3-4b-instruct-2507',
    label: 'ローカル Qwen3-4B (llama.cpp, Metal)',
    port: 8180,
    ctxSize: 8192,
    parallel: 4,
    threads: 8,
    startupTimeoutMs: 90_000
  },
  /** S20-6: ローカルTTS(Kokoro-82M ONNX)。 */
  kokoro: {
    modelPath: join(localModelsDir, kokoroModelDest),
    vocabPath: join(localModelsDir, kokoroVocabDest),
    voicesDir: join(localModelsDir, 'kokoro/voices'),
    /** R23: 言語→voiceはconfigで差し替え可能(ハードコード禁止) */
    voice: kokoroVoice,
    speed: 1.0,
    sampleRate: 24000,
    maxTokens: 510,
    label: 'Kokoro-82M (ONNX)'
  },
  /** S20-12: localモードの取得対象資産。整合性はサイズ一致で確認(チェックサムは商用時に導入検討)。 */
  localAssets: {
    dir: localModelsDir,
    items: [
      {
        id: 'qwen3-gguf',
        label: 'Qwen3-4B (翻訳・議事録)',
        dest: qwenGgufDest,
        url: 'https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf',
        bytes: 2_497_281_120
      },
      {
        id: 'kokoro-model',
        label: 'Kokoro TTS本体',
        dest: kokoroModelDest,
        url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx',
        bytes: 325_532_232
      },
      {
        id: 'kokoro-vocab',
        label: 'Kokoro語彙',
        dest: kokoroVocabDest,
        url: 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/tokenizer.json',
        bytes: 3_497
      },
      ...kokoroDownloadVoices.map((voice) => ({
        id: `kokoro-voice-${voice}`,
        label: `Kokoro音声 (${voice})`,
        dest: `kokoro/voices/${voice}.bin`,
        url: `https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/${voice}.bin`,
        bytes: 522_240
      }))
    ]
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
    embedTimeoutMs: 800,
    /** centroid更新可否の音質判定(int16スケールRMS/clipping率) */
    voicedFrameRms: 500,
    minWindowRms: 250,
    maxClippingRatio: 0.02
    // 既知制約: 音色が酷似した話者(同一TTSエンジンの同性voice等)は同一ラベルになり得る。
    // 実人間の声では同一/異話者の分離幅がより大きい。
  },
  /** S6-10/R18: 会議音声の録音保存(userData/recordings。回帰テスト素材) */
  recording: {
    enabled: true,
    maxTotalBytes: 1024 * 1024 * 1024, // 1GB
    chunkMs: 10 * 60_000,
    sampleRate: PCM_SAMPLE_RATE
  },
  /** S1-12: キャプチャ〜STT間のロスレスリング(50msフレーム換算で容量を決める) */
  journal: {
    capacityMs: 120_000,
    frameMs: 50
  },
  listen: {
    /** S19: 発言ログ調停の履歴窓・類似閾値・時間マージン */
    logArbiter: {
      windowMs: 30_000,
      containmentThreshold: 0.55,
      aiOutTailMs: 8_000,
      remoteActiveMs: 10_000,
      /** SPEAK_AUDIO_CHUNKの同一区間とみなす最大間隔 */
      aiOutMergeGapMs: 2_000
    },
    stt: {
      sampleRate: PCM_SAMPLE_RATE,
      /**
       * S21-3: STTエンジン選択。'auto'=Apple SpeechAnalyzer利用可(OS26+かつ対象ロケール)なら
       * Apple、不可・言語autoはローカルwhisperへ縮退。JIDO_STT_ENGINEで強制上書き可(E2E再現用)。
       * (旧deepgramレーンは未配線のまま陳腐化したため削除。復元はgit履歴のdeepgram.ts参照)
       */
      engine: (process.env.JIDO_STT_ENGINE === 'appleSpeech' ||
      process.env.JIDO_STT_ENGINE === 'localWhisper'
        ? process.env.JIDO_STT_ENGINE
        : 'auto') as 'auto' | 'appleSpeech' | 'localWhisper'
      // 会議言語/自分の言語はUIの言語選択(ListenOptions)で指定する
    },
    translator: {
      model: 'gpt-5.6-terra'
    }
  },
  /** R13: 過去会議プロファイルの注入上限(Listen翻訳文脈・Realtime通訳文脈で共用) */
  profile: {
    promptMaxTokens: 300
  },
  /** 議事録・過去会議プロファイル蒸留に使う品質優先モデル */
  llm: {
    qualityModel: 'gpt-5.6-sol'
  },
  /** TTS(逐次通訳ローカルレーンとSpeakバー直接発話) */
  tts: {
    openai: {
      model: 'gpt-4o-mini-tts',
      voice: 'alloy'
    }
  },
  speak: {
    /** R10: フェーズごとの最大滞留時間(ウォッチドッグ)。speakingは既知TTS尺+余裕が優先 */
    phaseTimeoutMs: {
      recording: 120_000,
      translating: 30_000,
      speaking: 30_000
    },
    /** speakingで既知のTTS尺に加える再生余裕 */
    speakingGraceMs: 5_000,
    /**
     * S17-9(v2): spoken-onlyバックログが直前final訳の焼き直し(n-gram containmentが
     * この値以上)なら「訳の続き」ではないため追記せず破棄する(エコー由来の連結増殖対策)
     */
    spokenBacklogDupThreshold: 0.7,
    /**
     * S8-16(v8): EpiAgent方式の入力ゲート(閉時はゼロ送出=時間軸維持)。
     * 旧SilenceGate(無音スプライス=時間軸切り詰め)は全廃。
     * thresholdRms=0はゲート無効(EpiAgent既定と同じ。サーバVADに委ねる)
     */
    live: {
      inputGate: { thresholdRms: 0, holdMs: 700 },
      /**
       * S22-1: 同時通訳マイクの音響AEC(Apple VoiceProcessingIO)。
       * S7-19(v2)のraw取込決定を上書きするopt-in。実機A/B(エコー環境での
       * S19-1 drop-echo発生数比較)で有効性を確認してから既定ONを判断する。
       * JIDO_VOICE_PROCESSING=1/0 で強制上書き可
       */
      voiceProcessing: process.env.JIDO_VOICE_PROCESSING === '1'
    },
    /** S8: 音声→音声のリアルタイム通訳(OpenAIキー設定時の既定レーン。EpiAgent参照) */
    realtime: {
      url: 'wss://api.openai.com/v1/realtime/translations',
      model: 'gpt-realtime-translate',
      /** R14: Realtime通訳へ注入する圧縮文脈の推定トークン上限 */
      contextMaxTokens: 600,
      /** 終了タップ後の残出力ドレイン: イベント途絶判定と上限 */
      drainSilenceMs: 800,
      drainMaxMs: 5000,
      /** R12/R14: live中の文脈再注入の周期(変化があった時だけsession.updateを送る) */
      contextRefreshMs: 15_000
    },
    /**
     * S16: liveエンジン選択。'auto'=キー・モデルの有無で解決(既定はrealtime優先)。
     * JIDO_LIVE_ENGINE はA/B実地比較用の逃がし弁(2026-08-08: realtime APIの文中
     * 5〜9秒ストールを実測し、simulとの比較テストを可能にするため)
     */
    liveEngine: (['auto', 'simul', 'realtime'].includes(process.env.JIDO_LIVE_ENGINE ?? '')
      ? process.env.JIDO_LIVE_ENGINE
      : 'auto') as 'auto' | 'simul' | 'realtime',
    /** S16: 自前同時通訳エンジン(whisper→逐次LLM→ストリーミングTTS)。DESIGN-AUDIO-ENGINE-V4 §5.3 */
    simul: {
      /** live用STTはpartialを詰める(config.localWhisperへスプレッドで被せる) */
      stt: { partialIntervalMs: 300 },
      /** S16-1: コミットポリシー(agreement-2+末尾ガード+滞留上限) */
      commit: { agreementN: 2, guardTailChars: 6, maxHoldMs: 2500, minCommitChars: 6 },
      translate: { debounceMs: 250 },
      tts: {
        provider: 'auto' as 'auto' | 'cartesia' | 'openai',
        voice: 'alloy',
        minChunkChars: 12,
        maxChunkWaitMs: 800,
        /** Cartesia Sonic WebSocket(contexts=continuation合成)。voiceIdはCartesia既定音声 */
        cartesia: {
          url: 'wss://api.cartesia.ai/tts/websocket',
          model: 'sonic-2',
          version: '2025-04-16',
          voiceId: 'a0e99841-438c-4a64-b679-ae501e7d6091'
        }
      }
    }
  },
  hotkeys: {
    pushToTalk: 'Alt+Space'
  },
  /** OpenAIキー未設定時のローカルLLMフォールバック(S2-3) */
  ollama: {
    baseUrl: 'http://127.0.0.1:11434',
    /** 品質レーン(議事録・プロファイル蒸留): 接頭辞の優先順でインストール済みモデルから選ぶ */
    preferred: ['qwen3.6', 'qwen3', 'gemma3', 'llama'],
    /** 高速レーン(字幕翻訳/LiveMinutes): 小型モデル優先。無ければ品質レーンと同じ */
    preferredFast: ['qwen3.6:4b', 'qwen3.6:8b', 'qwen3:4b', 'qwen3:8b', 'hermes3', 'gemma3:4b']
  }
}

export type AppConfig = typeof config
